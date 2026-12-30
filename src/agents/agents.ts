/**
 * Agents = behaviour kinds over a Brain (Template Method), roles = data.
 *
 * `Agent.run` fixes the algorithm (resume session → ask brain → persist session → parse); the
 * coder wraps it to put the files it wrote into its output. Kinds declare tool set, output
 * schema, and `parse`; the role picks the persona prompt from `personas/<role>/` (SOUL.md +
 * BEHAVIOR.md; copy a folder to ~/.luxebots/agents/ to customise). Kinds: BA, Coder (ai/se/ui),
 * Review (qa, and devops for security), Lead (plans inside a feature). The lobby's kinds
 * (Developer, Department, Router, Desk, Watchdog, Aside) are in `lobby_agents.ts`.
 *
 * Three words, three things: a department is where the router sends a lobby message (IT, the
 * inbox's desk, a custom one); a consultant is a subagent the tech-lead may spawn while it
 * plans (`CONSULTANTS`, `Roster.consultants`); the crew are the developer's subagents (`CREW` of `lobby_agents.ts`).
 */
import { existsSync, readdirSync } from "node:fs";
import path from "node:path";
import type { Brain } from "../brains/brain.ts";
import type { SessionStore } from "../brains/sessions.ts";
import type {
  AgentAssignment,
  BrainRequest,
  BrainResult,
  Changeset,
  FeatureSpec,
  HarnessTool,
  Plan,
  ReviewReport,
  SessionFork,
  Subagent,
  Toolkit,
  TraceEvent,
  TraceListener,
  Usage,
} from "../core/domain.ts";
import {
  ALIASES,
  asBugKind,
  asRole,
  asVerify,
  BugKind,
  CODER_ROLES,
  canWriteOrRun,
  DEFAULT_TASK_MODEL,
  FILE_WRITERS,
  newBrainRequest,
  newChangeset,
  newSandboxPolicy,
  newSubagent,
  planFromDict,
  Role,
  type SandboxPolicy,
  type Ttl,
  Verifier,
} from "../core/domain.ts";
import { sleep, untilAborted } from "../std/aio.ts";
import {
  compareCodePoints,
  InvalidValueError,
  type Json,
  MissingKeyError,
  pyG,
  readText,
  relativeTo,
  resolveReal,
  toInteger,
} from "../std/compat.ts";

export const READ_TOOLS: readonly string[] = ["Read", "Glob", "Grep"];
export const WRITE_TOOLS: readonly string[] = [...READ_TOOLS, "Edit", "Write"];
/** Claude Code's web tools: a search (run by the model's provider) and reading one page. */
export const WEB_TOOLS: readonly string[] = ["WebSearch", "WebFetch"];

/** Built-in templates: <role>/SOUL.md, BEHAVIOR.md. */
export const PERSONAS = path.join(import.meta.dirname, "personas");

/**
 * Rules every role follows, custom departments included (language, grounding, AI disclosure,
 * no decisions about individuals): appended after the persona so a copied one cannot drop it.
 */
export const COMMON = readText(path.join(PERSONAS, "COMMON.md")).trim();

/** System prompt from a persona folder: SOUL.md first, then every other *.md by name. */
export function loadPersona(folder: string): string {
  if (!existsSync(folder)) return "";
  const names = readdirSync(folder)
    .filter((n) => n.endsWith(".md"))
    .sort((a, b) => {
      const ka = a !== "SOUL.md";
      const kb = b !== "SOUL.md";
      if (ka !== kb) return ka ? 1 : -1;
      return compareCodePoints(a, b);
    });
  return names.map((n) => readText(path.join(folder, n)).trim()).join("\n\n");
}

/** The persona of the built-in folder `name` (a role's, or `review`, `inbox-desk`...). */
export function promptFor(name: string): string {
  return loadPersona(path.join(PERSONAS, name));
}

/** The system prompt of a one-shot call with a persona of the built-in folder: it, then `COMMON`. */
export function personaPrompt(name: string): string {
  return `${promptFor(name)}\n\n${COMMON}`;
}

export class AgentError extends Error {
  override name = "AgentError";
  /** What the failed run cost in USD, when the provider said: it is paid for all the same. */
  cost = 0;

  /** `who`: the agent's name, how its errors are labelled. */
  constructor(who: string, message: string) {
    super(`${who}: ${message}`);
  }
}

/**
 * Without this, structured-output agents emit no text at all (tools -> JSON), so a human
 * watching the transcript sees nothing stream until the final result.
 */
const NARRATE =
  " Think out loud for the humans watching: before each tool call and before your final " +
  "answer, write one or two plain sentences on what you found and what you will do next.";

function durationWords(seconds: number): string {
  if (seconds >= 3600) return `${pyG(seconds / 3600)} h`;
  return seconds >= 60 ? `${pyG(seconds / 60)} min` : `${pyG(seconds)} s`;
}

/** What every agent kind takes beyond brain, sessions and role. */
export interface AgentOptions {
  /** custom persona folder name, else the role */
  name?: string;
  /** persona; `rules` (facts per kind) appended */
  prompt?: string;
  maxCalls?: number;
  maxBudgetUsd?: number;
  /** consultants it may spawn */
  subagents?: readonly Subagent[];
  /** its own tools beyond the built-ins (memory, browser, skills) */
  functions?: readonly HarnessTool[];
  /**
   * The editor's tools for this agent: each file built-in is swapped for the editor's
   * stand-ins (same read/write scope), the rest kept; so are the subagents'. Lent tools are
   * served over MCP, so they come before `functions`.
   */
  kit?: Toolkit | null;
  /** what it is told of the place it works in, after its persona and the kit's note */
  note?: string;
  /**
   * Who it works for when not the owner (a chat app's `member` or `guest`): its conversation in
   * the channel is that seat's own, never the one another seat wrote. A feature's task that runs
   * beside another of its role is given the number of its conversation (`Feature.lanes`).
   */
  seat?: string | null;
  /** its reads stay inside the task's cwd (`BrainRequest.read_root`); default: the kit's `confined`. A feature's git worktree sets it. */
  confined?: boolean;
  /**
   * the repo's own settings (CLAUDE.md, `.claude/`, skills) are not loaded, whether its human
   * trusts the repo or not. A feature's git worktree sets it: its files come from the host, not
   * from what the human read.
   */
  isolated?: boolean;
  /** shell commands refused on top of the sandbox's own and the kit's (Claude Code deny rules) */
  denied?: readonly string[];
  /** see `BrainRequest.web` */
  web?: BrainRequest["web"];
  /** how long its conversation stays cached (`BrainRequest`) */
  cacheTtl?: Ttl | null;
  /** what the caller hears and decides while the run goes on (see `RunHooks`) */
  hooks?: RunHooks;
  /**
   * Continue this conversation as a copy while the agent has no session of its own (`BrainRequest.fork`):
   * a forked chat's first run, a side question. A stateless agent has no session of its own.
   */
  copy?: SessionFork | null;
  /** called with the session and its last message (`BrainResult.tail`) when a run ended well: where a chat can be forked */
  onSession?: ((session: string, tail: string | null) => void) | null;
  /** seconds of no sign of work before a run is stopped (see `idleS`) */
  idleS?: number;
  /** seconds a run may take in all */
  runS?: number;
  /** the clock `idleS` and `runS` are read against, in seconds (default: the real one) */
  now?: () => number;
}

/**
 * What a caller lends an agent to hear and steer its run, each a `BrainRequest` callback handed
 * to the request as given: `steers` (what the human types meanwhile), `on_delivered`, `on_control`,
 * `before_write`, `watch_shell`, `before_stop`, `approval` and `can_use_tool` (see `BrainRequest`).
 */
export type RunHooks = Partial<
  Pick<
    BrainRequest,
    | "steers"
    | "onDelivered"
    | "onControl"
    | "beforeWrite"
    | "watchShell"
    | "beforeStop"
    | "approval"
    | "canUseTool"
  >
>;

/**
 * What a kind decides for itself, which its callers do not: built-in tools, the crew due after
 * an edit, and the name its conversation is kept under in a channel (default: its role).
 */
interface KindDefaults {
  tools?: readonly string[];
  afterEdits?: readonly string[];
  session?: string;
}

/** `tools`, `functions` and `subagents` as the agent runs with them, and the kit's note. */
function equipped(
  tools: readonly string[],
  functions: readonly HarnessTool[],
  subagents: readonly Subagent[],
  kit: Toolkit | null,
): {
  tools: readonly string[];
  functions: readonly HarnessTool[];
  subagents: readonly Subagent[];
  note: string;
} {
  if (kit === null) return { tools, functions, subagents, note: "" };
  const stand = new Map(kit.functions.map((f) => [f.name, f]));
  const lent = kit.lend(tools);
  return {
    tools: lent.filter((t) => !stand.has(t)),
    functions: [...lent.flatMap((t) => stand.get(t) ?? []), ...functions],
    subagents: subagents.map((s) => ({ ...s, tools: kit.lend(s.tools) })),
    note: kit.note,
  };
}

/** `policy` with `denied` (a lent kit's deny rules) on top of its own. */
function withDenied(policy: SandboxPolicy, denied: readonly string[]): SandboxPolicy {
  if (denied.length === 0) return policy;
  return { ...policy, deniedCommands: [...policy.deniedCommands, ...denied] };
}

/** What a run returns: the parsed output, its cost in USD (the orchestrator enforces budgets), the tokens it used. */
export interface AgentOutcome<T> {
  readonly output: T;
  readonly cost: number;
  readonly usage: Partial<Usage>;
}

/** What a conversation is called in the `SessionStore`: `base` (a role or `department:<name>`), and `.<seat>` when someone but the owner speaks. */
export function sessionName(base: string, seat?: string | null): string {
  return seat ? `${base}.${seat}` : base;
}

/**
 * The watch on one run: no sign of work for `idleS` (no text, no tool call, no result), or `runS`
 * in all, and `why` says it is over. The clock waits while `before_stop` runs (checks print
 * nothing to it) and while a call waits for a human to approve it (`held`): that may take hours,
 * and `runS` still caps it. Seconds.
 */
class IdleClock {
  private readonly idleS: number;
  private readonly runS: number;
  private readonly now: () => number;
  private readonly start: number;
  private last: number;
  private busy = false;
  private waiting = 0; // calls waiting for a human (`can_use_tool`, a page `web` asks about)

  constructor(idleS: number, runS: number, now: () => number) {
    this.idleS = idleS;
    this.runS = runS;
    this.now = now;
    this.start = now();
    this.last = this.start;
  }

  /** `trace`, which also marks a sign of work. */
  watching(trace: TraceListener | undefined): TraceListener {
    return (ev) => {
      this.last = this.now();
      if (trace) trace(ev);
    };
  }

  /** `request` with the callbacks that make the run wait on someone wrapped, so the clock knows. */
  lend(request: BrainRequest): BrainRequest {
    let out = request;
    const stop = request.beforeStop;
    if (stop !== null) {
      const checking = async (edited: boolean, said?: string): Promise<string | null> => {
        this.busy = true;
        try {
          return await stop(edited, said);
        } finally {
          this.busy = false;
          this.last = this.now();
        }
      };
      out = { ...out, beforeStop: checking };
    }
    if (request.canUseTool !== null) out = { ...out, canUseTool: this.held(request.canUseTool) };
    const web = request.web;
    if (web !== null) out = { ...out, web: { ...web, before: this.held(web.before) } };
    return out;
  }

  /** Why the run should stop now, or null. */
  why(): string | null {
    const t = this.now();
    if (t - this.start > this.runS) return `still running after ${durationWords(this.runS)}`;
    if (!this.busy && this.waiting === 0 && t - this.last > this.idleS) {
      return `no sign of work for ${durationWords(this.idleS)}`;
    }
    return null;
  }

  /** `f`, during which the run is not idle. */
  private held<A extends unknown[], R>(f: (...args: A) => Promise<R>) {
    return async (...args: A): Promise<R> => {
      this.waiting += 1;
      try {
        return await f(...args);
      } finally {
        this.waiting -= 1;
        this.last = this.now();
      }
    };
  }
}

/** One run's view of its trace and its result (`Agent.tracked`). */
interface Tracked<T> {
  readonly trace: TraceListener | undefined;
  readonly finish: (result: BrainResult) => AgentOutcome<T>;
}

export abstract class Agent<T> {
  /** built-in tools, the editor's stand-ins swapped in when it lent a kit */
  readonly tools: readonly string[];
  /** appended to the role's persona prompt */
  protected readonly rules: string = "";
  protected readonly outputSchema: Record<string, unknown> | null = null;
  /** true: every call is fresh, no session kept */
  protected readonly stateless: boolean = false;
  /** false: our prompt alone, no repo settings (router) */
  protected readonly claudeCode: boolean = true;
  /** its own tools beyond the built-ins, the editor's stand-ins first */
  private readonly functions: readonly HarnessTool[];
  private readonly subagents: readonly Subagent[];
  /** subagents due once it changed a file */
  private readonly afterEdits: readonly string[];
  /** `Toolkit.note` of the kit it was lent, and its options' own */
  private readonly note: string;
  /** `Toolkit.denied` of the kit it was lent */
  private readonly denied: readonly string[];
  /** a turn the repo's own settings do not shape: a stranger's (`Toolkit.confined` of the kit it was lent), or one in files from the host (`isolated`) */
  private readonly stranger: boolean;
  /** reads stay inside the task's repo */
  private readonly confined: boolean;
  private readonly web: BrainRequest["web"];
  private readonly cacheTtl: Ttl | null;
  private readonly hooks: RunHooks;
  private readonly copy: SessionFork | null;
  private readonly onSession: AgentOptions["onSession"];
  /** who asks is a guest: a stranger, who gets none of the owner's MCP servers */
  private readonly guest: boolean;
  /**
   * A run with no sign of work this long (no text, no tool call, no result), or running
   * this long in all, is stopped: a stuck tool or a dropped connection would otherwise
   * hold its feature, or its chat, for good. Seconds.
   */
  private readonly idleS: number;
  private readonly runS: number;
  private readonly now: () => number;

  /** the flow role it plays; null: none (a department, the inbox's desk) */
  readonly role: Role | null;
  /** custom persona folder name, else the role: what its errors are labelled with */
  private readonly name: string;
  /** who it is to the session store: its conversation in a channel is kept under this */
  private readonly session: string;
  /** persona; `rules` (facts per kind) appended */
  private readonly prompt: string;
  private readonly brain: Brain;
  private readonly sessions: SessionStore;
  private readonly maxCalls: number;
  private readonly maxBudgetUsd: number;

  constructor(
    brain: Brain,
    sessions: SessionStore,
    role: Role | null,
    opts: AgentOptions & KindDefaults = {},
  ) {
    const name = opts.name || role;
    if (!name) throw new Error("an agent with no role needs a name");
    this.brain = brain;
    this.sessions = sessions;
    this.role = role;
    this.name = name;
    this.session = sessionName(opts.session ?? role ?? name, opts.seat);
    this.prompt = opts.prompt || (role ? promptFor(role) : "");
    this.maxCalls = opts.maxCalls ?? 30;
    this.maxBudgetUsd = opts.maxBudgetUsd ?? 5.0;
    const gear = equipped(
      opts.tools ?? READ_TOOLS,
      opts.functions ?? [],
      opts.subagents ?? [],
      opts.kit ?? null,
    );
    this.tools = gear.tools;
    this.functions = gear.functions;
    this.subagents = gear.subagents;
    this.note = [gear.note, opts.note ?? ""].filter(Boolean).join("\n\n");
    this.denied = [...(opts.kit?.denied ?? []), ...(opts.denied ?? [])];
    this.stranger = (opts.kit?.confined ?? false) || (opts.isolated ?? false);
    this.confined = opts.confined ?? this.stranger;
    this.web = opts.web ?? null;
    this.afterEdits = opts.afterEdits ?? [];
    this.cacheTtl = opts.cacheTtl ?? null;
    this.hooks = opts.hooks ?? {};
    this.copy = opts.copy ?? null;
    this.onSession = opts.onSession ?? null;
    this.guest = opts.seat === "guest";
    this.idleS = opts.idleS ?? 20 * 60;
    this.runS = opts.runS ?? 3 * 60 * 60;
    this.now = opts.now ?? (() => performance.now() / 1000);
  }

  /**
   * The parsed output, with its cost and tokens. `trace` sees every visible step (text,
   * tool calls) while the agent works; `signal` stops the run (the brain is aborted and
   * this rejects with an abort error).
   */
  async run(
    task: AgentAssignment,
    trace?: TraceListener,
    signal?: AbortSignal,
  ): Promise<AgentOutcome<T>> {
    const tracked = this.tracked(task, trace);
    const result = await this.runOnce(task, tracked.trace, signal);
    try {
      return tracked.finish(result);
    } catch (e) {
      if (e instanceof AgentError) e.cost = result.costUsd; // an output that cannot be read
      throw e;
    }
  }

  /** What a run does with its trace lines and its result: a kind may watch the lines to say more than the model reports. */
  protected tracked(_task: AgentAssignment, trace?: TraceListener): Tracked<T> {
    return { trace, finish: (result) => this.done(result) };
  }

  /** `result` as a `Done`: `output` is what `parse` makes of it unless the kind has more to say. */
  protected done(result: BrainResult, output: T = this.parse(result)): AgentOutcome<T> {
    return { output, cost: result.costUsd, usage: result.usage };
  }

  protected async runOnce(
    task: AgentAssignment,
    trace?: TraceListener,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    const note = this.note ? `\n\n${this.note}` : "";
    const own = this.stateless ? null : this.sessions.get(task.channel, this.session);
    const copy = own === null ? this.copy : null;
    const request = newBrainRequest({
      systemPrompt: `${this.prompt}\n\n${COMMON}${this.rules}${NARRATE}${note}`,
      instruction: task.instruction,
      cwd: task.cwd,
      sessionId: own ?? copy?.session ?? null,
      fork: copy === null ? null : { at: copy.at },
      tools: this.tools,
      outputSchema: this.outputSchema,
      maxCalls: this.maxCalls,
      maxBudgetUsd: this.maxBudgetUsd,
      sandbox: withDenied(newSandboxPolicy(), this.denied),
      subagents: this.subagents.map((s) => ({ ...s, prompt: `${s.prompt}\n\n${COMMON}${note}` })),
      afterEdits: this.afterEdits,
      functions: this.functions,
      model: task.model,
      effort: task.effort,
      images: task.images,
      claudeCode: this.claudeCode,
      trusted: !this.stranger,
      cacheTtl: this.cacheTtl,
      readRoot: this.confined ? task.cwd : null,
      web: this.web,
      ...this.hooks,
      mcp:
        this.claudeCode && !this.guest
          ? {
              role: this.role ?? this.name,
              readOnly: !canWriteOrRun(this.tools, this.functions),
            }
          : null,
    });
    const result = await this.watched(request, trace, signal);
    if (!this.stateless) this.sessions.set(task.channel, this.session, result.sessionId);
    if (result.isError) {
      const failed = this.failure(result.error || result.text);
      failed.cost = result.costUsd;
      throw failed;
    }
    this.onSession?.(result.sessionId, result.tail);
    return result;
  }

  /**
   * `brain.run`, stopped with an AgentError once it shows no sign of work for `idleS`
   * (the clock waits while `before_stop` runs: checks print nothing to it, and while a tool
   * call waits for a human to approve it), or has run
   * for `runS`. The brain is stopped through the signal it is given; `signal` (the
   * caller's) stops it too.
   */
  private async watched(
    request: BrainRequest,
    trace: TraceListener | undefined,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    const clock = new IdleClock(this.idleS, this.runS, this.now);
    request = clock.lend(request);
    const seen = clock.watching(trace);
    const controller = new AbortController();
    const sig = signal ? AbortSignal.any([signal, controller.signal]) : controller.signal;
    let finished = false as boolean;
    const run = this.brain.run(request, seen, sig);
    // Settles when the run does, whichever way: its error is read from `run` below.
    const settled = run.then(
      () => {
        finished = true;
      },
      () => {
        finished = true;
      },
    );
    try {
      while (!finished) {
        const tick = new AbortController();
        const ms = Math.min(30.0, this.idleS / 2) * 1000;
        try {
          await untilAborted(
            Promise.race([settled, sleep(ms, tick.signal).catch(() => undefined)]),
            sig,
          );
        } finally {
          tick.abort();
        }
        if (finished) break;
        const why = clock.why();
        if (why !== null) throw this.failure(`${why}: stopped`);
      }
      return await run;
    } finally {
      if (!finished) {
        controller.abort();
        await settled;
      }
    }
  }

  /** An error labelled with this agent's name. */
  protected failure(message: string): AgentError {
    return new AgentError(this.name, message);
  }

  /** Map the brain's structured output to this role's domain object. */
  abstract parse(result: BrainResult): T;
}

export function schema(properties: Record<string, unknown>): Record<string, unknown> {
  return {
    type: "object",
    properties,
    required: Object.keys(properties),
    additionalProperties: false,
  };
}

const STRINGS = { type: "array", items: { type: "string" } };

/** A fact the spec and plan writers cannot know (see orchestrator/record.ts). */
const RECORDS =
  " Earlier features each left a record in docs/features/*.md: the request, the spec, the" +
  " plan, and what the human approved or rejected at each gate and why. When that folder" +
  " exists, read the records that touch the same area first, and do not propose again" +
  " what a human rejected there.";

/** What the spec schema below makes the model send. */
interface SpecOut {
  title: string;
  userStories: string[];
  acceptanceCriteria: { text: string; verify: string }[];
  questions: { question: string; options: string[]; recommended: number }[];
}

class BusinessAnalystAgent extends Agent<FeatureSpec> {
  // Facts the BA cannot know (behaviour is personas/business-analyst/BEHAVIOR.md).
  protected override readonly rules =
    " Who can check what in this team: reviewers read the code and the tests; nobody" +
    " can run a command of their own, but the harness runs the checks the repo declares" +
    " (its tests, its linter) on every change and shows reviewers the results." +
    " verify=read when reading the code, a test or those results settles a" +
    " criterion, run when only running the app does, human when a person must" +
    " look (staging, UX). Run and human criteria go to the human at the done gate." +
    RECORDS;
  protected override readonly outputSchema = schema({
    title: { type: "string" },
    userStories: STRINGS,
    acceptanceCriteria: {
      type: "array",
      items: schema({
        text: { type: "string" },
        verify: { type: "string", enum: Object.values(Verifier) },
      }),
    },
    questions: {
      type: "array",
      maxItems: 3,
      items: schema({
        question: { type: "string" },
        options: { ...STRINGS, minItems: 2, maxItems: 4 },
        recommended: { type: "integer", minimum: 0 },
      }),
    },
  });

  parse(result: BrainResult): FeatureSpec {
    const d = result.structured as SpecOut;
    return {
      title: d.title,
      userStories: [...d.userStories],
      acceptanceCriteria: d.acceptanceCriteria.map((c) => ({
        text: c.text,
        verify: asVerify(c.verify),
      })),
      questions: d.questions.map((q) => ({
        question: q.question,
        options: [...q.options],
        recommended: Math.min(Math.max(toInteger(q.recommended), 0), q.options.length - 1),
      })),
    };
  }
}

const PATCHED = /^\*\*\* (?:Add|Update|Delete) File: (.+?)\s*$/gm;

/**
 * Paths a write call names: `file_path` / `filePath` / `notebook_path`, each
 * replacement's `filePath`, or the file headers of an apply_patch.
 */
function writtenPaths(tool: string, args: Record<string, unknown>): string[] {
  if (!FILE_WRITERS.has(tool)) return [];
  if (tool === "apply_patch") {
    const input = args.input;
    const text = input === undefined ? "" : String(input);
    return [...text.matchAll(PATCHED)].map((m) => m[1]);
  }
  const paths: unknown[] = ["file_path", "filePath", "notebook_path"].map((k) => args[k]);
  const replacements = args.replacements;
  if (Array.isArray(replacements)) {
    for (const r of replacements) {
      if (typeof r === "object" && r !== null && !Array.isArray(r)) {
        paths.push((r as Record<string, unknown>).filePath);
      }
    }
  }
  return paths.filter((p): p is string => typeof p === "string" && p !== "");
}

/** What the coder may use: Bash off for now (re-enable: add "Bash" to `WRITE_TOOLS`). */
const CODER_TOOLS = WRITE_TOOLS;

/** What the coder's schema below makes the model send. */
interface ChangeOut {
  status: Changeset["status"];
  summary: string;
}

/** AI / SE / UI differ only in prompt and repo; all return a Changeset. */
export class CoderAgent extends Agent<Changeset> {
  constructor(brain: Brain, sessions: SessionStore, role: Role, opts: AgentOptions = {}) {
    super(brain, sessions, role, { ...opts, tools: CODER_TOOLS });
  }

  // A fact the coder cannot know: it once stopped "at a gate" the planner had invented.
  protected override readonly rules =
    " The spec and this plan were already approved by a human at their gates. Do the" +
    " task now: no other approval or confirmation is coming. An open question in the" +
    " spec is yours to settle with the simplest reasonable choice; say which in summary." +
    " If the task needs no change (nothing matches, already done), change nothing:" +
    " return status no_change and say why in summary. Other coders may be working on" +
    " other files at the same time: change only the files your task names, and say in" +
    " summary when another file needs a change. You have no shell: when the repo" +
    " declares checks (its tests, its linter), the harness runs them on your change" +
    " as soon as you finish and sends it back to you if one fails, so do not report" +
    " them as not run.";
  protected override readonly outputSchema = schema({
    status: { type: "string", enum: ["changed", "no_change"] },
    summary: { type: "string" },
  });

  /**
   * The files are the writes the agent was seen making (failed calls dropped),
   * never what it reports.
   */
  protected override tracked(task: AgentAssignment, trace?: TraceListener): Tracked<Changeset> {
    const writes = new Map<string, string[]>();
    const failed = new Set<string>();
    return {
      trace: (ev: TraceEvent): void => {
        if (ev.kind === "tool_use" && ev.call && ev.input !== null) {
          writes.set(ev.call, writtenPaths(ev.tool ?? "", ev.input));
        } else if (ev.kind === "tool_result" && ev.call && ev.input?.isError) {
          failed.add(ev.call);
        }
        if (trace) trace(ev);
      },
      finish: (result) => {
        const files = [...writes]
          .filter(([c]) => !failed.has(c))
          .flatMap(([, ps]) =>
            ps.map(
              (p) => relativeTo(resolveReal(task.cwd), resolveReal(path.resolve(task.cwd, p))) ?? p,
            ),
          );
        return this.done(result, { ...this.parse(result), files: [...new Set(files)] });
      },
    };
  }

  parse(result: BrainResult): Changeset {
    const d = result.structured as ChangeOut;
    return newChangeset({ status: d.status, summary: d.summary });
  }
}

/** What the review schema below makes the model send. */
interface ReportOut {
  findings: {
    title: string;
    body: string;
    priority: number;
    confidence: number;
    location: string;
    kind: string;
    owner: string;
  }[];
  unverified: string[];
  summary: string;
  verified: { criterion: number; shot: string }[];
}

/**
 * QA and security review share one output: findings with priority and confidence,
 * plus what reading cannot settle. Which findings block is the harness's call. Reads only
 * (`READ_TOOLS`): Bash is off for now (re-enable: add "Bash" to the tools).
 */
export class ReviewAgent extends Agent<ReviewReport> {
  protected override readonly rules =
    " You have no shell. Unless this run's instruction lends you a browser on the" +
    " running app, you cannot run it either: what only a run or a person can settle" +
    " goes in unverified, never in findings, and verified stays empty. The harness ran" +
    " the checks the repo declares on each change: a change's `checks` lists the" +
    " results, and a passed check settles what it covers: do not list that in unverified.";
  protected override readonly outputSchema = schema({
    findings: {
      type: "array",
      items: schema({
        title: { type: "string" },
        body: { type: "string" },
        priority: { type: "integer", minimum: 0, maximum: 3 },
        confidence: { type: "number", minimum: 0, maximum: 1 },
        location: { type: "string" },
        kind: { type: "string", enum: Object.values(BugKind) },
        owner: { type: "string", enum: [...CODER_ROLES].sort() },
      }),
    },
    unverified: STRINGS,
    summary: { type: "string" },
    verified: {
      type: "array",
      items: schema({
        criterion: { type: "integer", minimum: 1 },
        shot: { type: "string" },
      }),
    },
  });

  parse(result: BrainResult): ReviewReport {
    const d = result.structured as ReportOut;
    const findings = d.findings.map((x) => ({
      title: x.title,
      body: x.body,
      priority: toInteger(x.priority),
      confidence: Number(x.confidence),
      location: x.location,
      kind: asBugKind(x.kind),
      owner: asRole(x.owner),
    }));
    const seen = d.verified.map((v) => ({
      criterion: toInteger(v.criterion),
      shot: String(v.shot),
    }));
    return { findings, unverified: [...d.unverified], summary: d.summary, verified: seen };
  }
}

/**
 * The flow roles that double as read-only consultants the tech-lead may spawn (the tech-lead
 * itself is not one). A custom consultant is a roster folder (`Roster.consultants`): data, not
 * a class.
 */
const CONSULTANT_ROLES: readonly Role[] = [
  Role.BUSINESS_ANALYST,
  Role.AI_ENGINEER,
  Role.SOFTWARE_ENGINEER,
  Role.UI_ENGINEER,
  Role.QUALITY_ASSURANCE,
  Role.DEVOPS_ENGINEER,
];

export const CONSULTANTS: readonly Subagent[] = CONSULTANT_ROLES.map((r) =>
  newSubagent({
    name: r,
    description:
      `${r} of the software team. Use proactively when planning work in its area: ask it` +
      " one concrete question (which files, what contract, what risk).",
    prompt: promptFor(r),
  }),
);

const SORTED_CODERS = [...CODER_ROLES].sort();

/**
 * Inside a feature: turns the approved spec into a validated task DAG, consulting the team
 * (Agent tool).
 */
export class TechLeadAgent extends Agent<Plan> {
  // facts the planner needs, not behaviour (that is personas/tech-lead/BEHAVIOR.md)
  protected override readonly rules =
    ` Coder roles: ${SORTED_CODERS.join(", ")}. Tools per role: ` +
    SORTED_CODERS.map((r) => `${r}=${CODER_TOOLS.join(",")}`).join("; ") +
    ". Tasks that do not depend on each other run at the same time when their files lists" +
    " do not overlap, two of one role as two agents that do not see each other's work;" +
    " a task with no files listed runs alone." +
    ` A task's model: ${DEFAULT_TASK_MODEL} is the one this feature runs on; haiku is the` +
    " cheapest and weakest, then sonnet, then opus." +
    RECORDS;
  protected override readonly outputSchema = schema({
    tasks: {
      type: "array",
      items: schema({
        id: { type: "string" },
        role: { type: "string", enum: SORTED_CODERS },
        model: { type: "string", enum: [DEFAULT_TASK_MODEL, ...ALIASES] },
        instruction: { type: "string" },
        dependsOn: STRINGS,
        files: STRINGS,
      }),
    },
  });

  constructor(brain: Brain, sessions: SessionStore, opts: AgentOptions = {}) {
    super(brain, sessions, Role.TECH_LEAD, {
      ...opts,
      tools: [...READ_TOOLS, "Agent"],
      maxCalls: 40,
      maxBudgetUsd: 2.0,
      subagents: opts.subagents ?? CONSULTANTS,
    });
  }

  parse(result: BrainResult): Plan {
    try {
      return planFromDict(result.structured as Json);
    } catch (e) {
      if (e instanceof InvalidValueError) throw this.failure(`invalid plan: ${e.message}`);
      throw e;
    }
  }
}

/** What the agent of a flow role returns: a spec, a change, a review, or a plan. */
export type FlowOutput = FeatureSpec | Changeset | ReviewReport | Plan;

type Make = (
  brain: Brain,
  sessions: SessionStore,
  role: Role,
  opts: AgentOptions,
) => Agent<FlowOutput>;

/** A role that has an agent of the flow: every one but the router, which a lobby builds apart. */
type FlowRole = Exclude<Role, typeof Role.ROUTER>;

const analyst: Make = (brain, sessions, role, opts) =>
  new BusinessAnalystAgent(brain, sessions, role, opts);
const coder: Make = (brain, sessions, role, opts) => new CoderAgent(brain, sessions, role, opts);
const reviewer: Make = (brain, sessions, role, opts) =>
  new ReviewAgent(brain, sessions, role, opts);
// the feature's planner takes no role
const planner: Make = (brain, sessions, _role, opts) => new TechLeadAgent(brain, sessions, opts);

/** Role → behaviour kind; a new role does not compile until it is given one. */
const KIND: Record<FlowRole, Make> = {
  [Role.BUSINESS_ANALYST]: analyst,
  [Role.AI_ENGINEER]: coder,
  [Role.SOFTWARE_ENGINEER]: coder,
  [Role.UI_ENGINEER]: coder,
  [Role.QUALITY_ASSURANCE]: reviewer,
  [Role.DEVOPS_ENGINEER]: reviewer,
  [Role.TECH_LEAD]: planner,
};

/** Factory: role → configured agent. `name`/`prompt` = a custom persona (Roster). */
export function agentFor(
  role: Role,
  brain: Brain,
  sessions: SessionStore,
  opts: AgentOptions = {},
): Agent<FlowOutput> {
  if (role === Role.ROUTER) throw new MissingKeyError(`'${role}'`);
  return KIND[role](brain, sessions, role, opts);
}
