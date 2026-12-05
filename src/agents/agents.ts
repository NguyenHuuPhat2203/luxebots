/**
 * Agents = behaviour kinds over a Brain (Template Method), roles = data.
 *
 * `Agent.run` fixes the algorithm (resume session → ask brain → persist session → parse); the
 * coder wraps it to put the files it wrote into its output. Kinds declare tool set, output
 * schema, and `parse`; the role picks the persona prompt from `personas/<role>/` (SOUL.md +
 * BEHAVIOR.md; copy a folder to ~/.luxebots/agents/ to customise). Kinds: BA, Coder (ai/se/ui),
 * Review (qa, and devops for security), Lead (plans inside a feature), Developer (the lobby's
 * one writer: the IT department), Department (a custom persona the router sends a chat's
 * message to), Router (front desk: picks the department), Desk (only the tools it is handed:
 * the inbox's agent), Watchdog (reads a stretch of the developer's turn and says whether to speak).
 *
 * Three words, three things: a department is where the router sends a lobby message (IT, the
 * inbox's desk, a custom one); a consultant is a subagent the tech-lead may spawn while it
 * plans (`CONSULTANTS`, `Roster.consultants`); the crew are the developer's subagents (`CREW`).
 */
import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Brain } from "../brains/brain.ts";
import type { SessionStore } from "../brains/sessions.ts";
import type {
  AgentTask,
  BrainRequest,
  BrainResult,
  Changeset,
  Copy,
  HarnessTool,
  Plan,
  Report,
  Spec,
  Subagent,
  Toolkit,
  Trace,
  TraceEvent,
  Usage,
} from "../core/domain.ts";
import {
  ALIASES,
  asBugKind,
  asEffort,
  asRole,
  asVerify,
  BugKind,
  CODER_ROLES,
  DEFAULT_EFFORT,
  EFFORTS,
  type Effort,
  FILE_WRITERS,
  mayWrite,
  modelOf,
  newBrainRequest,
  newChangeset,
  newHarnessTool,
  newSandboxPolicy,
  newSubagent,
  planFromDict,
  Role,
  type SandboxPolicy,
  type Ttl,
  Verify,
} from "../core/domain.ts";
import type { WatchSeverity } from "../core/wire.ts";
import { abortable, sleep } from "../std/aio.ts";
import {
  byCodePoint,
  type Json,
  KeyError,
  pyG,
  pyInt,
  pyStr,
  readText,
  relativeTo,
  resolveReal,
  ValueError,
} from "../std/compat.ts";

export const READ_TOOLS: readonly string[] = ["Read", "Glob", "Grep"];
const WRITE_TOOLS: readonly string[] = [...READ_TOOLS, "Edit", "Write"];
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
      return byCodePoint(a, b);
    });
  return names.map((n) => readText(path.join(folder, n)).trim()).join("\n\n");
}

export function promptFor(role: Role): string {
  return loadPersona(path.join(PERSONAS, role));
}

/** The system prompt of a one-shot call with a persona of the built-in folder: it, then `COMMON`. */
export function personaPrompt(name: string): string {
  return `${loadPersona(path.join(PERSONAS, name))}\n\n${COMMON}`;
}

export class AgentError extends Error {
  override name = "AgentError";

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

function span(seconds: number): string {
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
  /**
   * Who it works for when not the owner (a chat app's `member` or `guest`): its conversation in
   * the channel is that seat's own, never the one another seat wrote.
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
  /** what the human types meanwhile */
  steers?: BrainRequest["steers"];
  /** see `BrainRequest.on_delivered` */
  onDelivered?: BrainRequest["on_delivered"];
  /** see `BrainRequest.on_control` */
  onControl?: BrainRequest["on_control"];
  /** see `BrainRequest.before_write` */
  beforeWrite?: BrainRequest["before_write"];
  /** see `BrainRequest.watch_shell` */
  watchShell?: BrainRequest["watch_shell"];
  /** see `BrainRequest.before_stop` */
  beforeStop?: BrainRequest["before_stop"];
  /** see `BrainRequest.approval` */
  approval?: BrainRequest["approval"];
  /** see `BrainRequest.can_use_tool` */
  canUseTool?: BrainRequest["can_use_tool"];
  /**
   * Continue this conversation as a copy while the agent has no session of its own (`BrainRequest.fork`):
   * a forked chat's first run, a side question. A stateless agent has no session of its own.
   */
  copy?: Copy | null;
  /** called with the session and its last message (`BrainResult.tail`) when a run ended well: where a chat can be forked */
  onSession?: ((session: string, tail: string | null) => void) | null;
  /** seconds of no sign of work before a run is stopped (see `idleS`) */
  idleS?: number;
  /** seconds a run may take in all */
  runS?: number;
}

/**
 * What a kind decides for itself, which its callers do not: built-in tools, the crew due after
 * an edit, and the name its conversation is kept under in a channel (default: its role).
 */
interface Kind {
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
  return { ...policy, denied_commands: [...policy.denied_commands, ...denied] };
}

/** What a run returns: the parsed output, its cost in USD (the orchestrator enforces budgets), the tokens it used. */
export interface Done<T> {
  readonly output: T;
  readonly cost: number;
  readonly usage: Partial<Usage>;
}

/** What a conversation is called in the `SessionStore`: `base` (a role or `department:<name>`), and `.<seat>` when someone but the owner speaks. */
export function sessionName(base: string, seat?: string | null): string {
  return seat ? `${base}.${seat}` : base;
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
  /** `Toolkit.note` of the kit it was lent */
  private readonly note: string;
  /** `Toolkit.denied` of the kit it was lent */
  private readonly denied: readonly string[];
  /** a turn the repo's own settings do not shape: a stranger's (`Toolkit.confined` of the kit it was lent), or one in files from the host (`isolated`) */
  private readonly stranger: boolean;
  /** reads stay inside the task's repo */
  private readonly confined: boolean;
  private readonly web: BrainRequest["web"];
  private readonly cacheTtl: Ttl | null;
  private readonly steers: BrainRequest["steers"];
  private readonly onDelivered: BrainRequest["on_delivered"];
  private readonly onControl: BrainRequest["on_control"];
  private readonly beforeWrite: BrainRequest["before_write"];
  private readonly watchShell: BrainRequest["watch_shell"];
  private readonly beforeStop: BrainRequest["before_stop"];
  private readonly approval: BrainRequest["approval"];
  private readonly canUseTool: BrainRequest["can_use_tool"];
  private readonly copy: Copy | null;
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
    opts: AgentOptions & Kind = {},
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
    this.note = gear.note;
    this.denied = [...(opts.kit?.denied ?? []), ...(opts.denied ?? [])];
    this.stranger = (opts.kit?.confined ?? false) || (opts.isolated ?? false);
    this.confined = opts.confined ?? this.stranger;
    this.web = opts.web ?? null;
    this.afterEdits = opts.afterEdits ?? [];
    this.cacheTtl = opts.cacheTtl ?? null;
    this.steers = opts.steers ?? null;
    this.onDelivered = opts.onDelivered ?? null;
    this.onControl = opts.onControl ?? null;
    this.beforeWrite = opts.beforeWrite ?? null;
    this.watchShell = opts.watchShell ?? null;
    this.beforeStop = opts.beforeStop ?? null;
    this.approval = opts.approval ?? "yolo";
    this.canUseTool = opts.canUseTool ?? null;
    this.copy = opts.copy ?? null;
    this.onSession = opts.onSession ?? null;
    this.guest = opts.seat === "guest";
    this.idleS = opts.idleS ?? 20 * 60;
    this.runS = opts.runS ?? 3 * 60 * 60;
  }

  /**
   * The parsed output, with its cost and tokens. `trace` sees every visible step (text,
   * tool calls) while the agent works; `signal` stops the run (the brain is aborted and
   * this rejects with an abort error).
   */
  async run(task: AgentTask, trace?: Trace, signal?: AbortSignal): Promise<Done<T>> {
    const result = await this.runOnce(task, trace, signal);
    return { output: this.parse(result), cost: result.cost_usd, usage: result.usage };
  }

  protected async runOnce(
    task: AgentTask,
    trace?: Trace,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    const note = this.note ? `\n\n${this.note}` : "";
    const own = this.stateless ? null : this.sessions.get(task.channel, this.session);
    const copy = own === null ? this.copy : null;
    const request = newBrainRequest({
      system_prompt: `${this.prompt}\n\n${COMMON}${this.rules}${NARRATE}${note}`,
      instruction: task.instruction,
      cwd: task.cwd,
      session_id: own ?? copy?.session ?? null,
      fork: copy === null ? null : { at: copy.at },
      tools: this.tools,
      output_schema: this.outputSchema,
      max_calls: this.maxCalls,
      max_budget_usd: this.maxBudgetUsd,
      sandbox: withDenied(newSandboxPolicy(), this.denied),
      subagents: this.subagents.map((s) => ({ ...s, prompt: `${s.prompt}\n\n${COMMON}${note}` })),
      after_edits: this.afterEdits,
      functions: this.functions,
      model: task.model,
      effort: task.effort,
      images: task.images,
      claude_code: this.claudeCode,
      trusted: !this.stranger,
      cache_ttl: this.cacheTtl,
      steers: this.steers,
      on_delivered: this.onDelivered,
      on_control: this.onControl,
      before_write: this.beforeWrite,
      read_root: this.confined ? task.cwd : null,
      web: this.web,
      watch_shell: this.watchShell,
      before_stop: this.beforeStop,
      approval: this.approval,
      can_use_tool: this.canUseTool,
      mcp:
        this.claudeCode && !this.guest
          ? {
              role: this.role ?? this.name,
              read_only: !mayWrite(this.tools, this.functions),
            }
          : null,
    });
    const result = await this.watched(request, trace, signal);
    if (!this.stateless) this.sessions.set(task.channel, this.session, result.session_id);
    if (result.is_error) throw this.failure(result.error || result.text);
    this.onSession?.(result.session_id, result.tail);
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
    trace: Trace | undefined,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    const now = () => performance.now() / 1000;
    const start = now();
    let last = start;
    let busy = false;
    let waiting = 0; // calls waiting for a human (`can_use_tool`, a page `web` asks about)

    const seen = (ev: TraceEvent): void => {
      last = now();
      if (trace) trace(ev);
    };

    const stop = request.before_stop;
    if (stop !== null) {
      const checking = async (edited: boolean): Promise<string | null> => {
        busy = true;
        try {
          return await stop(edited);
        } finally {
          busy = false;
          last = now();
        }
      };
      request = { ...request, before_stop: checking };
    }
    /** `f`, during which the run is not idle: a human may take hours (`runS` still caps it). */
    const held =
      <A extends unknown[], R>(f: (...args: A) => Promise<R>) =>
      async (...args: A): Promise<R> => {
        waiting += 1;
        try {
          return await f(...args);
        } finally {
          waiting -= 1;
          last = now();
        }
      };
    const ask = request.can_use_tool;
    if (ask !== null) request = { ...request, can_use_tool: held(ask) };
    const web = request.web;
    if (web !== null) request = { ...request, web: { ...web, before: held(web.before) } };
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
          await abortable(
            Promise.race([settled, sleep(ms, tick.signal).catch(() => undefined)]),
            sig,
          );
        } finally {
          tick.abort();
        }
        const t = now();
        if (finished) break;
        let why: string;
        if (t - start > this.runS) why = `still running after ${span(this.runS)}`;
        else if (!busy && waiting === 0 && t - last > this.idleS) {
          why = `no sign of work for ${span(this.idleS)}`;
        } else continue;
        throw this.failure(`${why}: stopped`);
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

function schema(properties: Record<string, unknown>): Record<string, unknown> {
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
  user_stories: string[];
  acceptance_criteria: { text: string; verify: string }[];
  questions: { question: string; options: string[]; recommended: number }[];
}

class BusinessAnalystAgent extends Agent<Spec> {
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
    user_stories: STRINGS,
    acceptance_criteria: {
      type: "array",
      items: schema({
        text: { type: "string" },
        verify: { type: "string", enum: Object.values(Verify) },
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

  parse(result: BrainResult): Spec {
    const d = result.structured as SpecOut;
    return {
      title: d.title,
      user_stories: [...d.user_stories],
      acceptance_criteria: d.acceptance_criteria.map((c) => ({
        text: c.text,
        verify: asVerify(c.verify),
      })),
      questions: d.questions.map((q) => ({
        question: q.question,
        options: [...q.options],
        recommended: Math.min(Math.max(pyInt(q.recommended), 0), q.options.length - 1),
      })),
    };
  }
}

const PATCHED = /^\*\*\* (?:Add|Update|Delete) File: (.+?)\s*$/gm;

/**
 * Paths a write call names: `file_path` / `filePath` / `notebook_path`, each
 * replacement's `filePath`, or the file headers of an apply_patch.
 */
function written(tool: string, args: Record<string, unknown>): string[] {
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
  branch: string;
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
    branch: { type: "string" },
  });

  /**
   * The files are the writes the agent was seen making (failed calls dropped),
   * never what it reports.
   */
  override async run(
    task: AgentTask,
    trace?: Trace,
    signal?: AbortSignal,
  ): Promise<Done<Changeset>> {
    const writes = new Map<string, string[]>();
    const failed = new Set<string>();

    const tap = (ev: TraceEvent): void => {
      if (ev.kind === "tool_use" && ev.call && ev.input !== null) {
        writes.set(ev.call, written(ev.tool ?? "", ev.input));
      } else if (ev.kind === "tool_result" && ev.call && ev.input?.is_error) {
        failed.add(ev.call);
      }
      if (trace) trace(ev);
    };

    const result = await this.runOnce(task, tap, signal);
    const files = [...writes]
      .filter(([c]) => !failed.has(c))
      .flatMap(([, ps]) =>
        ps.map(
          (p) => relativeTo(resolveReal(task.cwd), resolveReal(path.resolve(task.cwd, p))) ?? p,
        ),
      );
    const output = { ...this.parse(result), files: [...new Set(files)] };
    return { output, cost: result.cost_usd, usage: result.usage };
  }

  parse(result: BrainResult): Changeset {
    const d = result.structured as ChangeOut;
    return newChangeset({ status: d.status, summary: d.summary, branch: d.branch });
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
export class ReviewAgent extends Agent<Report> {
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

  parse(result: BrainResult): Report {
    const d = result.structured as ReportOut;
    const findings = d.findings.map((x) => ({
      title: x.title,
      body: x.body,
      priority: pyInt(x.priority),
      confidence: Number(x.confidence),
      location: x.location,
      kind: asBugKind(x.kind),
      owner: asRole(x.owner),
    }));
    const seen = d.verified.map((v) => ({
      criterion: pyInt(v.criterion),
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
    ". Tasks run at the same time only when their roles differ and their files lists" +
    " do not overlap; a task with no files listed runs alone." +
    RECORDS;
  protected override readonly outputSchema = schema({
    tasks: {
      type: "array",
      items: schema({
        id: { type: "string" },
        role: { type: "string", enum: SORTED_CODERS },
        instruction: { type: "string" },
        depends_on: STRINGS,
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
      if (e instanceof ValueError) throw this.failure(`invalid plan: ${e.message}`);
      throw e;
    }
  }
}

/** What the agent of a flow role returns: a spec, a change, a review, or a plan. */
export type FlowOutput = Spec | Changeset | Report | Plan;

type AgentCtor = new (
  brain: Brain,
  sessions: SessionStore,
  role: Role,
  opts?: AgentOptions,
) => Agent<FlowOutput>;

/** Role → behaviour kind (the tech-lead, the feature's planner, is built apart: it takes no role). */
const KIND: Partial<Record<Role, AgentCtor>> = {
  [Role.BUSINESS_ANALYST]: BusinessAnalystAgent,
  [Role.AI_ENGINEER]: CoderAgent,
  [Role.SOFTWARE_ENGINEER]: CoderAgent,
  [Role.UI_ENGINEER]: CoderAgent,
  [Role.QUALITY_ASSURANCE]: ReviewAgent,
  [Role.DEVOPS_ENGINEER]: ReviewAgent,
};

/**
 * The developer's crew: they contribute judgment, the developer alone writes source (Devin's
 * coder/reviewer loop). The SDK starts each subagent on a clean context.
 */
export const CREW: readonly Subagent[] = [
  newSubagent({
    name: "review",
    description:
      "Reviewer with a clean context. Use proactively after every change, together with" +
      " test: give it the changed files and what the change must do. Reads only; returns" +
      " the bugs the change introduced.",
    prompt: loadPersona(path.join(PERSONAS, "review")),
  }),
  newSubagent({
    name: "test",
    description:
      "Test writer. Use proactively after every change, together with review: give it the" +
      " changed files and the behaviour to cover. Edits test files only.",
    prompt: loadPersona(path.join(PERSONAS, "test")),
    tools: WRITE_TOOLS,
  }),
];

const SKILL_NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** `str(args.get(key, ""))` for what a model sends. */
const argStr = (args: Record<string, unknown>, key: string): string =>
  args[key] === undefined ? "" : pyStr(args[key]);

/**
 * `save_skill`: writes `<repo>/.claude/skills/<name>/SKILL.md`. Claude Code asks before
 * any write under `.claude/` and a run has nobody to ask, so its own file tools are
 * refused there; this is the one write into that folder an agent can make. It is a write like
 * a file tool's (`writes`: the chat's change holds the file, and a Reject takes it back) of
 * something every later session reads (`keeps`). `saved(name, description)` is told after each
 * save, so the memory can keep a fact about it.
 */
export function skillWriter(
  repo: string,
  saved?: ((name: string, about: string) => void) | null,
): HarnessTool {
  /** The file a call would write; null when its name is not one. */
  const fileOf = (args: Record<string, unknown>): string | null => {
    const name = argStr(args, "name");
    return SKILL_NAME.test(name) ? path.join(repo, ".claude", "skills", name, "SKILL.md") : null;
  };

  async function save(args: Record<string, unknown>): Promise<string> {
    const name = argStr(args, "name");
    const about = argStr(args, "description").split(/\s+/).filter(Boolean).join(" ");
    const body = argStr(args, "body").trim();
    const file = fileOf(args);
    if (file === null || !about || !body) {
      return "error: name is lowercase-kebab-case; description and body are not empty";
    }
    mkdirSync(path.dirname(file), { recursive: true });
    const head = `---\nname: ${name}\ndescription: ${JSON.stringify(about)}\n---`;
    writeFileSync(file, `${head}\n\n${body}\n`, "utf-8");
    if (saved) saved(name, about);
    return `saved .claude/skills/${name}/SKILL.md`;
  }

  return newHarnessTool({
    name: "save_skill",
    description:
      "Save a skill of this repo (.claude/skills/<name>/SKILL.md), replacing it if it" +
      " exists. Call it only after the human confirmed the draft you showed them.",
    schema: schema({
      name: { type: "string", description: "lowercase-kebab-case folder name" },
      description: { type: "string", description: "one sentence: when to use it" },
      body: { type: "string", description: "the procedure, markdown, no frontmatter" },
    }),
    handler: save,
    writes: fileOf,
    keeps: true,
  });
}

/** An agent whose answer is its text: the developer, a department, the inbox's desk. */
abstract class TextAgent extends Agent<string> {
  parse(result: BrainResult): string {
    return result.text;
  }
}

/** The developer's options beyond `AgentOptions`. */
interface DeveloperOptions extends AgentOptions {
  /** the repo it may save skills to (`skillWriter`) */
  skillsIn?: string | null;
  /** told after each skill is saved */
  saved?: ((name: string, about: string) => void) | null;
}

/**
 * The one writer behind the lobby (Cursor / Claude Code / Devin shape): answers or edits
 * the repo itself, review and test as its subagents. Free text out, no feature. It is the
 * team's software engineer in a chat: that role's `/settings` entry, trace label and session
 * are its own, with the `developer` persona.
 */
export class DeveloperAgent extends TextAgent {
  constructor(brain: Brain, sessions: SessionStore, opts: DeveloperOptions = {}) {
    const { skillsIn, saved, ...wiring } = opts;
    super(brain, sessions, Role.SOFTWARE_ENGINEER, {
      ...wiring,
      name: "developer",
      prompt: loadPersona(path.join(PERSONAS, "developer")),
      maxCalls: opts.maxCalls ?? 60,
      // the web through Claude Code's own tools, never the shell; the flow's coders have neither
      tools: [...WRITE_TOOLS, "Bash", ...WEB_TOOLS, "Agent", "SendMessage"],
      subagents: opts.subagents ?? CREW,
      // each of its subagents, once it changed a file (Stop hook)
      afterEdits: (opts.subagents ?? CREW).map((s) => s.name),
      functions: [...(skillsIn ? [skillWriter(skillsIn, saved)] : []), ...(opts.functions ?? [])],
    });
  }
}

/**
 * Answers a side question about a chat (`/btw`): it reads the repo and writes, runs and keeps
 * nothing. It is stateless: given a `copy` of the developer's session it asks a copy of it, and the
 * conversation it leaves is thrown away, so the developer never sees the question or the answer.
 */
export class AsideAgent extends TextAgent {
  protected override readonly stateless = true;

  constructor(brain: Brain, sessions: SessionStore, opts: AgentOptions = {}) {
    super(brain, sessions, null, {
      ...opts,
      name: "aside",
      prompt: loadPersona(path.join(PERSONAS, "aside")),
      tools: READ_TOOLS,
      subagents: [],
      functions: [],
    });
  }
}

/**
 * Answers in a chat with only the tools it is handed: no file, no shell, no repo
 * settings, so what it reads can do no harm through it. The inbox's agent: its reading is
 * mail, text from outside the team.
 */
export class DeskAgent extends TextAgent {
  protected override readonly claudeCode = false;

  constructor(
    brain: Brain,
    sessions: SessionStore,
    opts: AgentOptions & { name: string; prompt: string },
  ) {
    super(brain, sessions, null, {
      ...opts,
      session: `department:${opts.name}`,
      maxCalls: 20,
      maxBudgetUsd: 1.0,
      tools: [],
    });
  }
}

/**
 * A custom department (a roster folder: persona and nothing else): free text out, the read
 * tools and the Agent tool, in its own session per chat. It has no team of its own.
 */
export class DepartmentAgent extends TextAgent {
  constructor(
    brain: Brain,
    sessions: SessionStore,
    opts: AgentOptions & { name: string; prompt: string },
  ) {
    super(brain, sessions, null, {
      ...opts,
      session: `department:${opts.name}`,
      tools: [...READ_TOOLS, "Agent"],
      maxCalls: opts.maxCalls ?? 40,
      maxBudgetUsd: opts.maxBudgetUsd ?? 2.0,
      subagents: [],
    });
  }
}

/**
 * The router's verdict on one message: which department, how much model/effort, and
 * whether it starts the gated flow (`flow="start"`) or answers a waiting gate
 * (`flow="decide"`: `feature_id`, `approved`, `reason` = what the human wants changed).
 */
export interface Route {
  readonly department: string;
  readonly model: string;
  readonly effort: Effort;
  readonly flow: string;
  readonly feature_id: string;
  readonly approved: boolean;
  readonly reason: string;
}

export function newRoute(
  init: Pick<Route, "department" | "model" | "effort"> & Partial<Route>,
): Route {
  return { flow: "none", feature_id: "", approved: false, reason: "", ...init };
}

/** What the router's schema below makes the model send. */
interface RouteOut {
  department: string;
  model: string;
  effort: string;
  flow: string;
  feature_id: string;
  approved: boolean;
  reason: string;
}

/**
 * Input router, not a team member: a cheap stateless classification call that picks
 * the department and how much model/effort the message deserves, and spots a big
 * feature or an answer to a gate. Says nothing itself.
 */
export class RouterAgent extends Agent<Route> {
  // a classifier: no Claude Code prompt, no repo settings
  protected override readonly rules: string; // set from the live lists in the constructor
  protected override readonly claudeCode = false;
  protected override readonly stateless = true;
  protected override readonly outputSchema = schema({
    department: { type: "string" },
    model: { type: "string", enum: Object.keys(ALIASES).sort() },
    effort: { type: "string", enum: [...EFFORTS] },
    flow: { type: "string", enum: ["none", "start", "decide"] },
    feature_id: { type: "string" },
    approved: { type: "boolean" },
    reason: { type: "string" },
  });
  private readonly departments: ReadonlyMap<string, string>;
  private readonly waiting: ReadonlyMap<string, string>;

  /**
   * `waiting` = this chat's features waiting on a human, latest gate first:
   * id -> 'gate <g>: <request>'; `open` = its unfinished ones: id -> '<state>: ...'.
   * Maps, not objects: a feature id can be all digits, and an object would reorder it.
   * `name` and `prompt`: its persona in the roster (a copied `router`), else the built-in one.
   */
  constructor(
    brain: Brain,
    sessions: SessionStore,
    opts: Pick<AgentOptions, "name" | "prompt"> & {
      departments: ReadonlyMap<string, string>;
      waiting?: ReadonlyMap<string, string>;
      open?: ReadonlyMap<string, string>;
    },
  ) {
    const { name, prompt } = opts;
    super(brain, sessions, Role.ROUTER, {
      name,
      prompt,
      maxCalls: 1,
      maxBudgetUsd: 0.1,
      tools: [],
    });
    this.departments = opts.departments;
    this.waiting = opts.waiting ?? new Map();
    const list = (m: ReadonlyMap<string, string>) =>
      [...m].map(([k, v]) => `${k} (${v})`).join("; ") || "none";
    const depts = [...opts.departments].map(([k, v]) => `${k}: ${v}`).join("; ");
    this.rules =
      ` Departments: ${depts}.` +
      ` Features waiting at a gate, latest first: ${list(this.waiting)}.` +
      ` Features still open in this chat: ${list(opts.open ?? new Map())}.`;
  }

  parse(result: BrainResult): Route {
    const d = result.structured as RouteOut;
    let department: string = d.department;
    if (!this.departments.has(department)) {
      // unknown name: the first (IT)
      const first = this.departments.keys().next();
      if (first.done) throw new Error("no departments");
      department = first.value;
    }
    let flow = d.flow;
    const fid = d.feature_id;
    if (flow === "decide" && this.waiting.size === 0) flow = "none"; // nothing waits: an ordinary message
    const model = modelOf(d.model);
    if (model === undefined) throw new KeyError(`'${d.model}'`);
    // A misread id stays empty: the lobby asks which gate instead of guessing one.
    return newRoute({
      department,
      model,
      effort: asEffort(d.effort) ?? DEFAULT_EFFORT,
      flow,
      feature_id: flow === "decide" && this.waiting.has(fid) ? fid : "",
      approved: d.approved,
      reason: d.reason,
    });
  }
}

/** What the watchdog says of a stretch of the developer's turn: `none` (the usual answer) or a `note` of some severity. */
export interface Verdict {
  readonly severity: "none" | WatchSeverity;
  readonly note: string;
}

const SEVERITIES = ["none", "nit", "concern", "blocker"] as const;

/**
 * Reads what the chat's developer did since its last look and judges it: no tools, no repo
 * settings (it works on an untrusted repo's turn too), one call, in a session of its own per
 * chat. Its words are the watchdog's; the lobby decides who hears them.
 */
export class WatchdogAgent extends Agent<Verdict> {
  protected override readonly claudeCode = false;
  protected override readonly outputSchema = schema({
    severity: { type: "string", enum: [...SEVERITIES] },
    note: { type: "string" },
  });

  /** `seat`: whose turn it watches when not the owner's (its conversation is that seat's own). */
  constructor(brain: Brain, sessions: SessionStore, opts: Pick<AgentOptions, "seat"> = {}) {
    super(brain, sessions, null, {
      ...opts,
      name: "watchdog",
      prompt: loadPersona(path.join(PERSONAS, "watchdog")),
      maxCalls: 1,
      maxBudgetUsd: 0.05,
      tools: [],
    });
  }

  parse(result: BrainResult): Verdict {
    const d = result.structured as Partial<Record<keyof Verdict, unknown>> | null;
    const severity = SEVERITIES.find((s) => s === d?.severity) ?? "none";
    return { severity, note: typeof d?.note === "string" ? d.note.trim() : "" };
  }
}

/** Factory: role → configured agent. `name`/`prompt` = a custom persona (Roster). */
export function agent(
  role: Role,
  brain: Brain,
  sessions: SessionStore,
  opts: AgentOptions = {},
): Agent<FlowOutput> {
  if (role === Role.TECH_LEAD) return new TechLeadAgent(brain, sessions, opts);
  const kind = KIND[role];
  if (kind === undefined) throw new KeyError(`'${role}'`);
  return new kind(brain, sessions, role, opts);
}
