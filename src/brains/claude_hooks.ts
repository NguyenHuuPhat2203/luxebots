/** What Claude Code runs around a tool call: the budget and crew hooks, the fence, the approval gate, the git and shell guards, and the web filter. */

import { homedir } from "node:os";
import path from "node:path";
import type {
  CanUseTool,
  HookCallback,
  HookCallbackMatcher,
  HookJSONOutput,
  Options,
  SDKMessage,
} from "@anthropic-ai/claude-agent-sdk";
import type { BrainRequest, ShellWatch, WebWatch } from "../core/domain.ts";
import { EXEC_TOOLS, FILE_WRITERS } from "../core/domain.ts";
import { homeDir } from "../core/home.ts";
import { gitGuard } from "../repo/git_guard.ts";
import { errorText, relativeTo, resolveReal, textOf } from "../std/compat.ts";
import { inputOf, MCP_PREFIX, unprefixed } from "./claude_values.ts";

const wrapUpNotice = (n: number) =>
  `You have used your budget of ${n} model calls. Wrap up now: start nothing new, finish` +
  " the step you are on and give your final answer, saying what is left undone.";

/**
 * The soft request budget for one run: once the main agent has made `soft` model
 * calls, its next tool result carries a wrap-up notice, once. The SDK's `maxTurns` at 1.5x stays
 * the hard stop.
 */
export class Budget {
  private readonly calls = new Set<string>(); // top-level message ids, one per model call
  private readonly soft: number;
  private told = false;

  constructor(soft: number) {
    this.soft = soft;
  }

  count(message: SDKMessage): void {
    if (message.type === "assistant" && (message.parent_tool_use_id ?? null) === null) {
      this.calls.add(message.message.id || message.uuid || "");
    }
  }

  /** PostToolUse. `agent_id` marks a subagent's call; StructuredOutput is the end. */
  readonly hook: HookCallback = async (input) => {
    if (
      input.hook_event_name !== "PostToolUse" ||
      this.told ||
      this.calls.size < this.soft ||
      input.agent_id !== undefined ||
      input.tool_name === "StructuredOutput"
    ) {
      return {};
    }
    this.told = true;
    const notice = wrapUpNotice(this.soft);
    return { hookSpecificOutput: { hookEventName: "PostToolUse", additionalContext: notice } };
  };
}

const crewReminder = (names: string) =>
  `You changed files but did not spawn ${names}. Spawn them now, all in one message so they` +
  " work at the same time, act on what they report, then give your final answer.";

/**
 * `BrainRequest.after_edits`: once the main agent has changed a file, it may stop only
 * after spawning each of them; the Stop hook sends it back once naming the missing ones.
 * PostToolUse sees its calls in order (a subagent's own calls carry `agent_id`).
 */
export class Crew {
  private readonly names: readonly string[];
  private readonly spawned = new Set<string>(); // subagents spawned since the first change
  private changed = false;
  private told = false;

  constructor(names: readonly string[]) {
    this.names = names;
  }

  /** The main agent changed a file with one of Claude Code's file tools or an editor's stand-in. */
  get edited(): boolean {
    return this.changed;
  }

  readonly tool: HookCallback = async (input) => {
    if (input.hook_event_name === "PostToolUse" && input.agent_id === undefined) {
      const name = unprefixed(input.tool_name);
      const args = inputOf(input.tool_input);
      const file = String((args.file_path || args.filePath) ?? "");
      // The `.gitignore` it writes into a new `.venv/` is setup, not a change.
      if (FILE_WRITERS.has(name) && !file.split(/[\\/]/).includes(".venv")) {
        this.changed = true;
      } else if ((name === "Agent" || name === "Task") && this.changed) {
        this.spawned.add(textOf(args.subagent_type)); // a call without one is recorded as "None"
      }
    }
    return {};
  };

  readonly stop = async (): Promise<HookJSONOutput> => {
    const missing = this.names.filter((n) => !this.spawned.has(n));
    if (!(this.changed && missing.length > 0) || this.told) return {};
    this.told = true;
    return { decision: "block", reason: crewReminder(missing.join(", ")) };
  };
}

/** A PreToolUse answer that denies the call; `why` is what the model reads. */
function deny(why: string): HookJSONOutput {
  return {
    hookSpecificOutput: {
      hookEventName: "PreToolUse",
      permissionDecision: "deny",
      permissionDecisionReason: why,
    },
  };
}

/** `hooks` in order: the first that answers (a denial) is the answer, and the rest do not run. */
function firstAnswer(...hooks: HookCallback[]): HookCallback {
  return async (input, id, options) => {
    for (const hook of hooks) {
      const out = await hook(input, id, options);
      if (Object.keys(out).length > 0) return out;
    }
    return {};
  };
}

/**
 * `hook`, a guard: when it throws, the call is denied. The SDK lets a call go ahead when a hook
 * of it fails, which a guard must never do.
 */
function denyOnThrow(hook: HookCallback): HookCallback {
  return async (input, id, options) => {
    try {
      return await hook(input, id, options);
    } catch (e) {
      return deny(`luxebots could not check this call (${errorText(e)}): it does not run.`);
    }
  };
}

// A hook that may wait for a human gets a time limit no run reaches (`Agent.runS`): the SDK lets
// a call go ahead when its hook runs out of time. `answered` refuses on its own a minute earlier.
const HUMAN_HOOK_TIMEOUT_S = 24 * 60 * 60;
const NO_ANSWER_REFUSAL = "nobody answered in time: it does not run.";

/** What `ask` answers, or a refusal once it has waited almost `ASK_S` (its wait is then stopped). */
async function answered(
  ask: (signal: AbortSignal) => Promise<string | null>,
  signal: AbortSignal,
): Promise<string | null> {
  const late = new AbortController();
  const timer = setTimeout(() => late.abort(), (HUMAN_HOOK_TIMEOUT_S - 60) * 1000);
  const gaveUp = Promise.withResolvers<string>();
  late.signal.addEventListener("abort", () => gaveUp.resolve(NO_ANSWER_REFUSAL), { once: true });
  try {
    return await Promise.race([ask(AbortSignal.any([signal, late.signal])), gaveUp.promise]);
  } finally {
    clearTimeout(timer);
  }
}

const BUILTIN_WRITER_MATCHER = "Edit|Write|MultiEdit|NotebookEdit"; // Claude Code's own file tools

/**
 * PreToolUse on Claude Code's file tools: the file a call is about to write goes to
 * `beforeWrite` first, and a text it gives back denies the call (the model reads it). An
 * editor's file tools are harness tools: `sdkServer` does the same for them (`HarnessTool.writes`).
 */
function beforeWriteHook(beforeWrite: (path: string) => string | null): HookCallback {
  return async (input) => {
    if (input.hook_event_name !== "PreToolUse") return {};
    const args = inputOf(input.tool_input);
    const file = args.file_path || args.notebook_path;
    if (!BUILTIN_WRITER_MATCHER.split("|").includes(input.tool_name) || !file) return {};
    const refused = beforeWrite(String(file));
    return refused === null ? {} : deny(refused);
  };
}

const BUILTIN_READER_MATCHER = "Read|Grep|Glob"; // Claude Code's own tools that read files

/** A `..` that climbs a folder, anywhere in a glob (`../x`, `a/..`, `{src,..}`). */
const CLIMB = /(^|[\\/{,])\.\.($|[\\/},])/;

/** The folders a glob starts from before its first wildcard: `src/**\/*.ts` -> `src`. */
function globBase(pattern: string): string {
  const parts = pattern.split(/[\\/]/);
  const wild = parts.findIndex((p) => /[*?[\]{}]/.test(p));
  return (wild < 0 ? parts.slice(0, -1) : parts.slice(0, wild)).join("/");
}

/**
 * PreToolUse on Claude Code's file tools (a subagent's too): where a run's files may be. A
 * denial says why, for the model.
 * - luxebots's own state (`home()`: tokens, logins, every chat) is closed to all of them, but
 *   for `notes`, the run's own auto memory.
 * - A write lands inside the repo (`cwd`) or in `notes`: what the change of a turn does not
 *   hold, no human would see.
 * - With `readRoot` (someone other than the owner asked) a read stays inside it: a path that is
 *   absolute, starts with `~`, climbs out with `..` or follows a link out is refused.
 */
function fence(cwd: string, readRoot: string | null, notes: string | null): HookCallback {
  const repo = resolveReal(cwd);
  const root = readRoot === null ? null : resolveReal(readRoot);
  const state = resolveReal(homeDir());
  const kept = notes === null ? null : resolveReal(notes);
  const within = (dir: string | null, p: string): boolean =>
    dir !== null && relativeTo(dir, p) !== null;
  const stateHoldsRepo = within(state, repo); // a company server's workspace folder
  /** Why a call may not touch `p` (as the tool got it, from `from`), or null. */
  const refusal = (p: string, write: boolean, from = repo): string | null => {
    const full = /^~([\\/]|$)/.test(p) ? path.join(homedir(), p.slice(1)) : path.resolve(from, p);
    const real = resolveReal(full);
    if (within(kept, real)) return null;
    if (within(state, real) && !(stateHoldsRepo && within(repo, real))) {
      return `${p} is luxebots's own state (tokens, logins, other chats): no agent's file tool opens it.`;
    }
    if (write && !within(repo, real)) {
      return `${p} is outside the repo: a file tool writes only inside it. Say what should change there, for its human to do.`;
    }
    if (!write && root !== null && !within(root, real)) {
      return `${p} is outside the repo: in this chat only the repo's own files are read.`;
    }
    return null;
  };
  return async (input) => {
    if (input.hook_event_name !== "PreToolUse") return {};
    const args = inputOf(input.tool_input);
    const text = (key: string): string => {
      const v = args[key];
      return typeof v === "string" ? v : "";
    };
    let why: string | null = null;
    if (BUILTIN_WRITER_MATCHER.split("|").includes(input.tool_name)) {
      const file = text("file_path") || text("notebook_path");
      if (file !== "") why = refusal(file, true);
    } else if (input.tool_name === "Read") {
      if (text("file_path") !== "") why = refusal(text("file_path"), false);
    } else if (input.tool_name === "Grep" || input.tool_name === "Glob") {
      const where = text("path") || ".";
      why = refusal(where, false);
      if (why === null && input.tool_name === "Glob") {
        const pattern = text("pattern");
        why =
          root !== null && CLIMB.test(pattern)
            ? `${pattern} is outside the repo: in this chat only the repo's own files are read.`
            : refusal(globBase(pattern), false, path.resolve(repo, where));
      }
    }
    return why === null ? {} : deny(why);
  };
}

/**
 * Claude Code deny rules that keep luxebots's own state out of what a search of `cwd` walks,
 * when the home lies inside it (the luxebots repo itself): Grep and Glob leave out what a Read
 * rule denies, and they do walk ignored folders. Only for a run that keeps no notes there: a
 * rule has no exception, and the notes are in the home.
 */
export function sealed(cwd: string): string[] {
  const rel = relativeTo(resolveReal(cwd), resolveReal(homeDir()));
  return rel === null || rel === "." ? [] : [`Read(${rel}/**)`];
}

/**
 * PreToolUse on what executes, under `yolo`: `ask` hears of the call (see `BrainRequest.approval`),
 * and a text it answers denies it. A subagent's call passes: its spawn was heard.
 */
function approvalHook(ask: NonNullable<BrainRequest["canUseTool"]>): HookCallback {
  return async (input, _id, { signal }) => {
    if (input.hook_event_name !== "PreToolUse" || input.agent_id !== undefined) return {};
    const why = await answered((s) => ask(input.tool_name, inputOf(input.tool_input), s), signal);
    return why === null ? {} : deny(why);
  };
}

const WEB = "WebSearch|WebFetch"; // Claude Code's web tools

/**
 * The host of `url` when it is this machine or its own network, else null: a name with no dot,
 * `localhost`, `.local` and `.internal` names, and addresses in the loopback, private,
 * link-local and carrier ranges. "" for what is no address at all.
 * ponytail: by name and literal address only; a public name that resolves to a private address
 * passes (Claude Code opens pages over https, which a plain local server does not answer).
 */
export function localHost(url: string): string | null {
  let host: string;
  try {
    host = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(url) ? url : `https://${url}`).hostname;
  } catch {
    return "";
  }
  host = host.toLowerCase().replace(/\.$/, "");
  if (host === "") return "";
  const v6 = host.startsWith("[") ? host.slice(1, -1) : null;
  if (v6 !== null) {
    const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(v6);
    if (mapped !== null) {
      const [hi, lo] = [Number.parseInt(mapped[1], 16), Number.parseInt(mapped[2], 16)];
      return localHost(`http://${hi >> 8}.${hi & 255}.${lo >> 8}.${lo & 255}/`) === null
        ? null
        : host;
    }
    return v6 === "::" || v6 === "::1" || /^f[cd]/.test(v6) || /^fe[89ab]/.test(v6) ? host : null;
  }
  const v4 = /^(\d+)\.(\d+)\.(\d+)\.(\d+)$/.exec(host);
  if (v4 !== null) {
    const [a, b] = [Number(v4[1]), Number(v4[2])];
    const inside =
      a === 0 ||
      a === 10 ||
      a === 127 ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 100 && b >= 64 && b <= 127);
    return inside ? host : null;
  }
  const named =
    !host.includes(".") || /(^|\.)localhost$/.test(host) || /\.(local|internal)$/.test(host);
  return named ? host : null;
}

/**
 * PreToolUse on Claude Code's web tools (a subagent's too). A page on this machine or its own
 * network is never opened: the page is fetched from here, where the owner's own services
 * answer. Then `watch.before`, whose text denies the call.
 */
function webBefore(watch: WebWatch | null): HookCallback {
  return async (input, _id, { signal }) => {
    if (input.hook_event_name !== "PreToolUse") return {};
    const args = inputOf(input.tool_input);
    if (input.tool_name === "WebFetch") {
      const host = localHost(typeof args.url === "string" ? args.url : "");
      if (host !== null) {
        return deny(
          `${host || "that"} is this machine or its own network: no page is opened there.`,
        );
      }
    }
    if (watch === null) return {};
    const why = await answered((s) => watch.before(input.tool_name, args, s), signal);
    return why === null ? {} : deny(why);
  };
}

/** Every string in `x`, one per line: what a tool's result says, whatever its shape. */
function allStringsOf(x: unknown): string {
  if (typeof x === "string") return x;
  if (x === null || typeof x !== "object") return "";
  return Object.values(x).map(allStringsOf).filter(Boolean).join("\n");
}

/** PostToolUse on Claude Code's web tools: `watch.after` gets what the call returned. */
function webAfter(watch: WebWatch): HookCallback {
  return async (input) => {
    if (input.hook_event_name === "PostToolUse") {
      watch.after(input.tool_name, allStringsOf(input.tool_response));
    }
    return {};
  };
}

const SHELL = "Bash"; // Claude Code's own shell tool
const SPAWNS = [...EXEC_TOOLS].filter((t) => t !== SHELL).join("|"); // what else executes (`tierOf`)
const COMMANDS = "Bash|PowerShell|Monitor"; // Claude Code's tools that run a shell command line

/**
 * PreToolUse on every tool that runs a command line: a line that would write to the repo's git
 * (`gitGuard`) is denied, whichever role or subagent runs it. The `disallowedTools` prefix rules
 * stay as a second layer.
 */
const gitBefore: HookCallback = async (input) => {
  if (input.hook_event_name !== "PreToolUse") return {};
  const { command } = inputOf(input.tool_input);
  if (typeof command !== "string") return {}; // a Monitor on a socket has none
  const why = gitGuard(command, input.tool_name === "PowerShell" ? "powershell" : "bash");
  return why === null ? {} : deny(why);
};

/**
 * Hooks around Claude Code's Bash: `start` (PreToolUse) opens the watch of the call, `done` (a
 * result, a failure, or a denial) ends it. A command run in the background (`run_in_background`)
 * returns at once: the watch keeps it until the turn ends. A subagent's commands are watched too.
 * An editor's terminal is a harness tool: `sdkServer` does the same for it (`HarnessTool.shell`).
 */
function shellHooks(watch: ShellWatch): { start: HookCallback; done: HookCallback } {
  return {
    start: async (input) => {
      if (input.hook_event_name === "PreToolUse") {
        await watch.before(input.tool_use_id, inputOf(input.tool_input).run_in_background === true);
      }
      return {};
    },
    done: async (input) => {
      // a result keeps a command run in the background watched; a failure or a denial means
      // nothing is running
      if (input.hook_event_name === "PostToolUse") await watch.after(input.tool_use_id);
      else if (
        input.hook_event_name === "PostToolUseFailure" ||
        input.hook_event_name === "PermissionDenied"
      ) {
        await watch.after(input.tool_use_id, true);
      }
      return {};
    },
  };
}

/**
 * The SDK's `canUseTool` over a request's `can_use_tool`. A call of a subagent passes (its
 * spawn was asked, as in omp) and so does a tool of the harness, but one of `lentWriters` (asked
 * about under its own name, as a write); any other waits for the handler's answer: null runs
 * it, a text denies it and is what the model reads. A shell command that is denied will not
 * run: its watch ends.
 */
export function permit(
  ask: NonNullable<BrainRequest["canUseTool"]>,
  watch: ShellWatch | null,
  lentWriters: ReadonlySet<string>,
): CanUseTool {
  return async (tool, input, { signal, agentID, toolUseID }) => {
    const lent = tool.startsWith(MCP_PREFIX);
    let why: string | null = null;
    if (agentID === undefined && lentWriters.has(tool)) {
      why = await ask(tool.slice(MCP_PREFIX.length), input, signal, "write");
    } else if (agentID === undefined && !lent) {
      why = await ask(tool, input, signal);
    }
    if (why !== null && tool === SHELL) await watch?.after(toolUseID, true);
    return why === null
      ? { behavior: "allow", updatedInput: input }
      : { behavior: "deny", message: why };
  };
}

/**
 * Stop: the crew first (spawn review and test once a file changed), then
 * `beforeStop` (a lobby developer's checks, an analysis's self-check): its text sends the agent back to work.
 */
function stopHook(crew: Crew, beforeStop: BrainRequest["beforeStop"]): HookCallback {
  return async (input) => {
    const said = await crew.stop();
    if ("decision" in said) return said;
    if (beforeStop) {
      const answer = input.hook_event_name === "Stop" ? input.last_assistant_message : undefined;
      const reason = await beforeStop(crew.edited, answer);
      if (reason) return { decision: "block", reason };
    }
    return {};
  };
}

type Hooks = NonNullable<Options["hooks"]>;

/** What `claudeHooks` needs of its run besides the request: its counters, the notes folder, the owner's MCP servers. */
interface HookContext {
  readonly budget: Budget;
  readonly crew: Crew;
  readonly notes: string | null;
  readonly servers: readonly string[];
}

/**
 * The hooks of one run, by event. Where the file tools may go comes first: a write the fence
 * refuses is never kept for an undo. A hook that waits for a human gets `ASK_S` as its limit.
 */
export function claudeHooks(
  request: BrainRequest,
  { budget, crew, notes, servers }: HookContext,
): Hooks {
  const hooks: Hooks = {
    PostToolUse: [{ hooks: [budget.hook, crew.tool] }],
    // Checks a `before_stop` runs take their time: the default is 60 s.
    Stop: [{ hooks: [stopHook(crew, request.beforeStop)], timeout: 3600 }],
  };
  const fenced = denyOnThrow(fence(request.cwd, request.readRoot, notes));
  const writes = request.beforeWrite !== null ? beforeWriteHook(request.beforeWrite) : null;
  const pre: HookCallbackMatcher[] = [
    { matcher: BUILTIN_READER_MATCHER, hooks: [fenced] },
    {
      matcher: BUILTIN_WRITER_MATCHER,
      hooks: [writes !== null ? firstAnswer(fenced, writes) : fenced],
    },
    { matcher: COMMANDS, hooks: [denyOnThrow(gitBefore)] },
  ];
  // Under `yolo` nothing is asked ahead of time, yet the handler hears of each call that
  // executes: it may have a reason of its own to ask (its chat has read the web).
  const heard =
    request.approval === "yolo" && request.canUseTool !== null
      ? denyOnThrow(approvalHook(request.canUseTool))
      : null;
  if (request.watchShell !== null) {
    const shell = shellHooks(request.watchShell);
    const done = { matcher: SHELL, hooks: [shell.done] };
    // a command the handler refuses is never watched
    const start = heard !== null ? firstAnswer(heard, shell.start) : shell.start;
    pre.push({ matcher: SHELL, hooks: [start], timeout: HUMAN_HOOK_TIMEOUT_S });
    hooks.PostToolUse = [...(hooks.PostToolUse ?? []), done];
    hooks.PostToolUseFailure = [done];
    hooks.PermissionDenied = [done]; // a call that will not run is over too
  } else if (heard !== null) {
    pre.push({ matcher: SHELL, hooks: [heard], timeout: HUMAN_HOOK_TIMEOUT_S });
  }
  if (heard !== null) pre.push({ matcher: SPAWNS, hooks: [heard], timeout: HUMAN_HOOK_TIMEOUT_S });
  if (heard !== null && servers.length > 0) {
    pre.push({
      matcher: `^mcp__(${servers.join("|")})__`,
      hooks: [heard],
      timeout: HUMAN_HOOK_TIMEOUT_S,
    });
  }
  pre.push({
    matcher: WEB,
    hooks: [denyOnThrow(webBefore(request.web))],
    timeout: HUMAN_HOOK_TIMEOUT_S,
  });
  if (request.web !== null) {
    hooks.PostToolUse = [
      ...(hooks.PostToolUse ?? []),
      { matcher: WEB, hooks: [webAfter(request.web)] },
    ];
  }
  hooks.PreToolUse = pre;
  return hooks;
}

/**
 * The lent tools that write a file (an editor's edit tools) and so are asked about as Edit is:
 * only when `ask` is there and the mode is `always-ask`.
 */
export function lentWriters(request: BrainRequest, ask: BrainRequest["canUseTool"]): Set<string> {
  return new Set(
    ask !== null && request.approval === "always-ask"
      ? request.functions.filter((f) => f.writes !== null).map((f) => `${MCP_PREFIX}${f.name}`)
      : [],
  );
}
