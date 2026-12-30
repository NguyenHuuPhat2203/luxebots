/**
 * Domain objects shared by every layer. Plain data and the small functions that make or read
 * it; no I/O and no SDK imports. The one outside call is `fenced`, which takes its marker
 * from `node:crypto`.
 */
import { randomBytes } from "node:crypto";
import { InvalidValueError, pyRepr, pyReprJson } from "../std/compat.ts";
import type { RateLimit } from "./wire.ts";

/**
 * Python's `Enum(x)` for a value that may be no member: the member of `values` whose value is
 * `x`; else a ValueError worded as Python words it (`'x' is not a valid Gate`, `None ...`).
 */
export function enumMember<T extends string>(
  kind: string,
  values: Record<string, T>,
  x: unknown,
): T {
  const found = Object.values(values).find((v) => v === x);
  if (found === undefined) throw new InvalidValueError(`${pyReprJson(x)} is not a valid ${kind}`);
  return found;
}

/**
 * Agent roles from the proposal: one per team, the tech-lead (planner) and the
 * router (classifies lobby input; not a team member).
 */
export const Role = {
  BUSINESS_ANALYST: "business-analyst",
  AI_ENGINEER: "ai-engineer",
  /** a feature's coder, and in a lobby chat the developer (the IT department) */
  SOFTWARE_ENGINEER: "software-engineer",
  UI_ENGINEER: "ui-engineer",
  QUALITY_ASSURANCE: "quality-assurance",
  /** reviews a feature's change for security (the `security` step); it deploys nothing */
  DEVOPS_ENGINEER: "devops-engineer",
  /** the planner inside a feature */
  TECH_LEAD: "tech-lead",
  /** classifies each lobby message: department + model/effort */
  ROUTER: "router",
} as const;
export type Role = (typeof Role)[keyof typeof Role];

/** `x` as a Role; a ValueError for a string that is no role. */
export function asRole(x: unknown): Role {
  return enumMember("Role", Role, x);
}

/**
 * The names a request may carry instead of a model's id, and what the router and a plan pick from. Claude Code runs the
 * newest model it knows of each, so no version stands in this code. `fable`, the dearest, is a human's pick only.
 */
export const ALIASES = ["sonnet", "opus", "haiku"] as const;
export type Alias = (typeof ALIASES)[number];
export const DEFAULT_MODEL: Alias = "sonnet";

/** `x` as an Alias; undefined for a name that is none. */
export function asAlias(x: unknown): Alias | undefined {
  return ALIASES.find((a) => a === x);
}

/** The reasoning efforts, least first. Which of them a model takes: `ModelChoice.efforts`. */
export const EFFORTS = ["low", "medium", "high", "xhigh", "max"] as const;
export type Effort = (typeof EFFORTS)[number];
export const DEFAULT_EFFORT: Effort = "medium";

/** A pick that leaves the model or the effort of a message to the router. */
export const AUTO = "auto" as const;

/** `x` as an Effort; null for anything that is none. */
export function asEffort(x: unknown): Effort | null {
  return EFFORTS.find((e) => e === x) ?? null;
}

/** How long a conversation's prompt cache can live. */
export const TTLS = ["5m", "1h"] as const;
export type Ttl = (typeof TTLS)[number];

/** `x` as a Ttl; null for anything that is none. */
export function asTtl(x: unknown): Ttl | null {
  return TTLS.find((t) => t === x) ?? null;
}

/** The image types the model API takes. */
type ImageType = "image/jpeg" | "image/png" | "image/gif" | "image/webp";

/** `x` as an ImageType; null for any other media type. */
export function asImageType(x: unknown): ImageType | null {
  return x === "image/jpeg" || x === "image/png" || x === "image/gif" || x === "image/webp"
    ? x
    : null;
}

export const PDF = "application/pdf";

/** An image or a PDF the human attached to a message: base64 bytes and media type. `name`: what a PDF's file is called. */
export interface Attachment {
  readonly mediaType: ImageType | typeof PDF;
  readonly data: string;
  readonly name?: string;
}

/**
 * Words the human typed while a run works (a steer): `id` is the client's own, told back by
 * `BrainRequest.on_delivered` once the model has read them.
 */
export interface Steer {
  readonly id: string;
  readonly text: string;
  readonly images: readonly Attachment[];
}

/** What `BrainRequest.on_delivered` is called with when the run's instruction itself was read, not a steer. */
export const INSTRUCTION_READ: unique symbol = Symbol("instruction");

/**
 * Unit of work handed to one agent. `channel` = where it runs and what its session is kept
 * under: a feature's id (ties PRs across repos, FEAT-123) or a lobby chat's.
 */
export interface AgentAssignment {
  readonly channel: string;
  readonly instruction: string;
  readonly cwd: string;
  readonly model: string;
  readonly effort: Effort;
  readonly images: readonly Attachment[];
}

export function newAgentTask(
  init: Pick<AgentAssignment, "channel" | "instruction" | "cwd"> & Partial<AgentAssignment>,
): AgentAssignment {
  return { model: DEFAULT_MODEL, effort: DEFAULT_EFFORT, images: [], ...init };
}

/**
 * What a role's shell commands may reach. Default: no network, no escape hatches, and
 * nothing that rewrites the human's git history or working tree (the persona says why).
 */
export interface SandboxPolicy {
  readonly allowedDomains: readonly string[];
  readonly deniedCommands: readonly string[];
}

export function newSandboxPolicy(init: Partial<SandboxPolicy> = {}): SandboxPolicy {
  return {
    allowedDomains: [],
    deniedCommands: [
      ...[
        "push",
        "commit",
        "reset",
        "checkout",
        "switch",
        "restore",
        "stash",
        "rebase",
        "merge",
        "clean",
      ].map((c) => `Bash(git ${c}*)`),
      "Bash(rm -r*)",
      "Bash(rm -fr*)",
      "Bash(sudo *)",
      "Bash(curl *)",
      "Bash(wget *)",
    ],
    ...init,
  };
}

/** Claude Code's own tools that write files. */
const BUILTIN_WRITERS: ReadonlySet<string> = new Set([
  "Edit",
  "Write",
  "MultiEdit",
  "NotebookEdit",
]);

/** Tools that write files: Claude Code's, and the editor's stand-ins for them (VS Code Agent mode). */
export const FILE_WRITERS: ReadonlySet<string> = new Set([
  ...BUILTIN_WRITERS,
  "vscode_edit",
  "vscode_write",
  "replace_string_in_file",
  "multi_replace_string_in_file",
  "create_file",
  "insert_edit_into_file",
  "edit_notebook_file",
  "apply_patch",
]);

/**
 * Which tool calls a human is asked about before they run (`/settings approval`): `yolo`
 * none, `exec` the ones that execute (a command, a subagent), `always-ask` those and the ones
 * that write a file.
 */
export const APPROVALS = ["yolo", "exec", "always-ask"] as const;
export type Approval = (typeof APPROVALS)[number];

export function asApproval(value: unknown): Approval | null {
  return APPROVALS.find((a) => a === value) ?? null;
}

/**
 * What a tool may do: read, write files, `exec` (run a command, spawn a subagent), or `keep`
 * something that outlives the turn and no change holds (a fact of the memory, a skill).
 */
export type Tier = "read" | "write" | "exec" | "keep";

/** Tools that run commands or spawn subagents (KillBash is KillShell's older name). */
export const EXEC_TOOLS: ReadonlySet<string> = new Set([
  "Bash",
  "PowerShell",
  "KillShell",
  "KillBash",
  "Agent",
  "Task",
  "SendMessage", // resumes a subagent by its id: it runs one again
]);

/**
 * The tier of a built-in tool. Every other tool counts as reading by its name: the harness's
 * own tools are never put to a human. A lent tool that writes a file (`HarnessTool.writes`: an
 * editor's edit tools) is the one exception, and the brain says so itself (`can_use_tool`'s
 * `tier`), since its name tells nothing. An editor's terminal is left to the editor, which
 * asks before each command by its own rules.
 */
export function tierOf(tool: string): Tier {
  if (EXEC_TOOLS.has(tool) || isOwnerMcp(tool)) return "exec";
  return BUILTIN_WRITERS.has(tool) ? "write" : "read";
}

/**
 * A tool of an MCP server the owner added (`core/mcp.ts`), named `mcp__<server>__<tool>`: it
 * runs somebody else's code, so it counts as executing. The harness's own server, `luxebots`,
 * is not one (its name is never a server of the owner's).
 */
export function isOwnerMcp(tool: string): boolean {
  return tool.startsWith("mcp__") && !tool.startsWith("mcp__luxebots__");
}

/**
 * Whether `mode` asks a human before `tool` runs (`tier`: when its name does not tell). No mode
 * asks about what is kept: the handler has its own reason to (`BrainRequest.approval`).
 */
export function needsApproval(mode: Approval, tool: string, tier = tierOf(tool)): boolean {
  return tier === "exec" ? mode !== "yolo" : tier === "write" && mode === "always-ask";
}

/**
 * A conversation to continue as a copy: the provider session `session` as it stood at its
 * message `at` (null: all of it). The original is left as it was.
 */
export interface SessionFork {
  readonly session: string;
  readonly at: string | null;
}

/**
 * What an agent asks of a brain. Written for Claude Code's engine (`claude_code`, the hooks
 * around its tools); another provider honours what it can and names the rest to the model
 * (`codex.ts`). `tools` both restricts and auto-approves the tool set.
 */
export interface BrainRequest {
  readonly systemPrompt: string;
  readonly instruction: string;
  readonly cwd: string;
  readonly model: string;
  readonly effort: Effort;
  readonly sessionId: string | null;
  /**
   * Continue `session_id` as a copy (a new session id comes back, `session_id` is left as it was),
   * up to its message `at` (null: all of it). Ignored when there is no `session_id`, and by an
   * engine that cannot copy a session (only Claude Code can).
   */
  readonly fork: { readonly at: string | null } | null;
  readonly tools: readonly string[];
  readonly outputSchema: Record<string, unknown> | null;
  /** model calls; past them the agent is told to wrap up, stopped at 1.5x */
  readonly maxCalls: number;
  readonly maxBudgetUsd: number;
  readonly sandbox: SandboxPolicy;
  /** the model may spawn these (Agent tool) */
  readonly subagents: readonly Subagent[];
  /** of those, the ones it spawns once it changed a file */
  readonly afterEdits: readonly string[];
  /** harness-side tools the model may call */
  readonly functions: readonly HarnessTool[];
  /** sent with the instruction as one user message */
  readonly images: readonly Attachment[];
  /**
   * Run as Claude Code in the repo: its own system prompt with ours appended, plus the
   * repo's CLAUDE.md, .claude/ settings, hooks, agents and skills. False: our prompt
   * alone, no repo settings (the router, a classifier).
   */
  readonly claudeCode: boolean;
  /**
   * The repo's own files may decide what runs: its CLAUDE.md and `.claude/` (settings, hooks,
   * agents, skills) are loaded. False (a repo its human has not trusted): Claude Code's prompt
   * still, nothing of the repo's, and an engine that cannot keep to that refuses the run.
   */
  readonly trusted: boolean;
  /**
   * How long the conversation's prompt cache lives: "1h" or "5m"; null leaves it to
   * Claude Code (an hour on a subscription within its usage, five minutes otherwise).
   */
  readonly cacheTtl: Ttl | null;
  /**
   * Waits for the next message the human types while this run works (a chat's
   * developer); each reaches the model once its current step is done. null: the
   * instruction is the run's only message.
   */
  readonly steers: ((signal?: AbortSignal) => Promise<Steer>) | null;
  /**
   * Called with the `id` of a steer once the model has read it (the message came back as
   * consumed): a UI shows it delivered. `INSTRUCTION` instead of an id: the instruction itself
   * has been read (the model answered it once). Never called for a steer that was not
   * read, and never by an engine that takes no steers.
   */
  readonly onDelivered: ((id: string | typeof INSTRUCTION_READ) => void) | null;
  /**
   * Called with what the caller may do to the run's subagents once the run is live, and with
   * null when it is over: a chat's developer lends it so a human can stop one subagent. An
   * engine with no subagents to stop never calls it.
   */
  readonly onControl: ((control: RunControl | null) => void) | null;
  /**
   * Called with the path a file tool is about to write, before it writes (a coder's task keeps
   * the file as it was, for an undo) -> null lets the write go on; a text refuses it and is what
   * the model reads (another job holds that file).
   */
  readonly beforeWrite: ((path: string) => string | null) | null;
  /**
   * Reads stay inside this folder (absolute; a turn someone other than the owner asked for: its
   * repo): Claude Code's Read, Grep and Glob are denied a path outside it, and the run neither
   * reads nor writes the notes of Claude Code's auto memory. null: they read anywhere but
   * luxebots's own state.
   */
  readonly readRoot: string | null;
  /**
   * Around each web call of the run (Claude Code's WebSearch and WebFetch, a subagent's too):
   * see `WebWatch`. null: none is watched.
   */
  readonly web: WebWatch | null;
  /**
   * Around each shell command of the developer (Claude Code's Bash, an editor's terminal), so
   * the files it changes are kept like a file tool's writes. null: no command is watched.
   */
  readonly watchShell: ShellWatch | null;
  /**
   * Called when the agent is about to end its turn (true: it wrote a file with a file
   * tool in this run; `said`: its last words, the answer): a text sends it back to work with that text, null lets it stop.
   */
  readonly beforeStop: ((wroteFile: boolean, said?: string) => Promise<string | null>) | null;
  /**
   * Which tool calls wait for a human (`approval`, see `needsApproval`) and how they are
   * asked: `can_use_tool` gets the tool and its input and answers null to let it run, or why
   * it may not. `tier` comes with a tool whose name does not tell it (a lent tool that writes a
   * file). Only a chat's developer is given a handler. Calls of a subagent pass: the spawn was
   * asked. Under `yolo` the handler still hears of each call that executes, and in every mode
   * of each that keeps something (`HarnessTool.keeps`, tier `keep`): it lets them run at once
   * unless it has a reason of its own to ask (its chat has read the web).
   */
  readonly approval: Approval;
  readonly canUseTool:
    | ((
        tool: string,
        input: Record<string, unknown>,
        signal: AbortSignal,
        tier?: Tier,
      ) => Promise<string | null>)
    | null;
  /**
   * Which of the owner's MCP servers (`core/mcp.ts`) the run may use, by who runs it. null: none
   * (a guest's turn, a run with no repo settings of Claude Code). Only Claude's engine honours it.
   */
  readonly mcp: McpAccess | null;
}

/** Who asks for MCP servers: the role (or custom agent) name, and whether the run can change nothing (no file, no command). */
export interface McpAccess {
  readonly role: string;
  readonly readOnly: boolean;
}

/** Whether a tool writes a file or runs a command: the one rule for "this role is read-only". */
export function writesOrRuns(tool: string): boolean {
  return FILE_WRITERS.has(tool) || tool === "Bash" || tool === "PowerShell";
}

/** Whether a run with these tools and lent functions can write a file or run a command. */
export function canWriteOrRun(
  tools: readonly string[],
  functions: readonly HarnessTool[],
): boolean {
  return tools.some(writesOrRuns) || functions.some((f) => f.writes !== null || f.shell !== null);
}

/** What a live run lets its caller do to the subagents it started (`BrainRequest.on_control`). */
export interface RunControl {
  /** Stop the subagent task `id` (a `task` trace line's `task_id`): the run itself goes on. */
  stopTask(id: string): Promise<void>;
}

/**
 * Called around a shell command of the developer (Claude Code's Bash, an editor's terminal): `before` when it is about
 * to run, `after` once it ran or will not run. A command run in the background is watched until the turn ends, unless
 * `over`: it was denied or failed, so nothing is running.
 */
export interface ShellWatch {
  before(id: string, background: boolean): Promise<void>;
  after(id: string, over?: boolean): Promise<void>;
}

/**
 * Called around a web call of a run: `before` when it is about to run -> null lets it run, a
 * text refuses it and is what the model reads (it may wait for a human first); `after` with
 * the text it returned (a search's results, a page).
 */
export interface WebWatch {
  before(tool: string, input: Record<string, unknown>, signal: AbortSignal): Promise<string | null>;
  after(tool: string, result: string): void;
}

export function newBrainRequest(
  init: Pick<BrainRequest, "systemPrompt" | "instruction" | "cwd"> & Partial<BrainRequest>,
): BrainRequest {
  return {
    model: DEFAULT_MODEL,
    effort: DEFAULT_EFFORT,
    sessionId: null,
    fork: null,
    tools: [],
    outputSchema: null,
    maxCalls: 30,
    maxBudgetUsd: 5.0,
    sandbox: newSandboxPolicy(),
    subagents: [],
    afterEdits: [],
    functions: [],
    images: [],
    claudeCode: true,
    trusted: true,
    cacheTtl: null,
    steers: null,
    onDelivered: null,
    onControl: null,
    beforeWrite: null,
    readRoot: null,
    web: null,
    watchShell: null,
    beforeStop: null,
    approval: "yolo",
    canUseTool: null,
    mcp: null,
    // a field handed over as `undefined` (an optional callback not lent) keeps its default
    ...(Object.fromEntries(Object.entries(init).filter(([, v]) => v !== undefined)) as typeof init),
  };
}

/**
 * Someone an agent may spawn for a consult (the tech-lead's consultants, the developer's crew).
 * Data, not code: a new one is a new entry, not a new class.
 */
export interface Subagent {
  readonly name: string;
  /** when to use it - the spawning agent reads this to pick */
  readonly description: string;
  readonly prompt: string;
  readonly tools: readonly string[];
  /** null = inherit the spawning agent's model */
  readonly model: string | null;
  readonly effort: Effort | null;
}

export function newSubagent(
  init: Pick<Subagent, "name" | "description" | "prompt"> & Partial<Subagent>,
): Subagent {
  return { tools: ["Read", "Glob", "Grep"], model: null, effort: null, ...init };
}

/**
 * In-process tool exposed to the model; `handler` returns the text the model sees.
 * `read_only`: it changes nothing, so Claude Code may run it alongside the other calls of
 * the same model message (MCP `readOnlyHint`); any other tool runs alone, in order.
 * `writes`: the file a call is about to write (an editor's file tools), handed to the
 * request's `before_write` before the handler runs (a refusal is the call's error, and the
 * handler does not run); null: it writes no file.
 * `shell`: a call runs a shell command (true: in the background), watched by the request's
 * `watch_shell`; null: it runs none.
 * `keeps`: a call keeps something that outlives the turn (a fact, a skill): the request's
 * `can_use_tool` hears of it first, as tier `keep`, and its text is the call's error.
 * `schema` is a JSON Schema.
 */
export interface HarnessTool {
  readonly name: string;
  readonly description: string;
  readonly schema: Record<string, unknown>;
  readonly handler: (input: Record<string, unknown>) => Promise<string>;
  readonly readOnly: boolean;
  readonly writes: ((input: Record<string, unknown>) => string | null) | null;
  readonly shell: ((input: Record<string, unknown>) => boolean) | null;
  readonly keeps: boolean;
}

export function newHarnessTool(
  init: Pick<HarnessTool, "name" | "description" | "schema" | "handler"> & Partial<HarnessTool>,
): HarnessTool {
  return { readOnly: false, writes: null, shell: null, keeps: false, ...init };
}

/**
 * Text from outside the team (a web page, a mail) between two markers it cannot forge,
 * so the model reading it can tell where the data ends.
 */
export function fenceUntrusted(what: string, text: string): string {
  const mark = randomBytes(8).toString("hex");
  return `--- ${what} ${mark} ---\n${text}\n--- end ${mark} ---`;
}

/**
 * Tools the editor a request came from lends to every agent that request sets off:
 * `functions` = the editor's tools served over in-process MCP, `swap` = Claude Code
 * built-in -> the lent names standing in for it (empty = taken away). A built-in not in
 * `swap` stays (the Agent tool, Read in the fallback). `readonly`: the editor lends nothing
 * to write with (VS Code Ask mode). `note`: what the agents must know about where those
 * tools act (company server: the workspace is on the user's machine), added to the system
 * prompt of each agent and subagent. `denied`: Claude Code deny rules added to each run
 * (`Read(**\/.env)`), on top of the sandbox's. `confined`: every agent of the request reads only
 * inside the repo it works in (`BrainRequest.read_root`): a guest's turn.
 */
export class Toolkit {
  readonly functions: readonly HarnessTool[];
  readonly swap: Readonly<Record<string, readonly string[]>>;
  readonly readonly: boolean;
  readonly note: string;
  readonly denied: readonly string[];
  readonly confined: boolean;

  constructor(
    functions: readonly HarnessTool[],
    swap: Readonly<Record<string, readonly string[]>>,
    opts: {
      readonly readonly?: boolean;
      readonly note?: string;
      readonly denied?: readonly string[];
      readonly confined?: boolean;
    } = {},
  ) {
    this.functions = functions;
    this.swap = swap;
    this.readonly = opts.readonly ?? false;
    this.note = opts.note ?? "";
    this.denied = opts.denied ?? [];
    this.confined = opts.confined ?? false;
  }

  /** An agent's tool names with its file built-ins swapped: same scope, editor's tools. */
  lend(tools: readonly string[]): readonly string[] {
    const swap = this.swap;
    return [...new Set(tools.flatMap((t) => (Object.hasOwn(swap, t) ? swap[t] : [t])))];
  }
}

type TraceKind =
  | "delta"
  | "text"
  | "tool_use"
  | "tool_result"
  | "diff"
  | "result"
  | "rate_limit"
  | "task";

/**
 * One visible step of an agent run, for humans watching (UI/log), not for logic.
 * `call` = tool call id (tool_use/tool_result/task); `parent` = the Agent tool call this
 * step happened inside (subagent run), null at top level.
 */
export type TraceEvent = {
  readonly text: string;
  readonly tool: string | null;
  readonly call: string | null;
  readonly parent: string | null;
} & (
  | {
      readonly kind: Exclude<TraceKind, "rate_limit">;
      readonly input: Record<string, unknown> | null;
    }
  | { readonly kind: "rate_limit"; readonly input: RateLimit }
);

type TraceInit = Partial<Pick<TraceEvent, "tool" | "call" | "parent">> & {
  readonly text: string;
} & (
    | {
        readonly kind: Exclude<TraceKind, "rate_limit">;
        readonly input?: Record<string, unknown> | null;
      }
    | { readonly kind: "rate_limit"; readonly input: RateLimit }
  );

export function newTraceEvent(init: TraceInit): TraceEvent {
  return { tool: null, call: null, parent: null, input: null, ...init };
}

export type TraceListener = (event: TraceEvent) => void;

/** Provider-neutral result. `structured` is populated when `output_schema` was set. */
export interface BrainResult {
  readonly sessionId: string;
  readonly text: string;
  readonly structured: unknown;
  readonly costUsd: number;
  readonly isError: boolean;
  readonly error: string | null;
  /** `{}` when the provider reported no token counts */
  readonly usage: Partial<Usage>;
  /** the session's last message after this run, where a copy can be taken (`Copy.at`); null: the engine has none */
  readonly tail: string | null;
}

/**
 * Tokens of a run: input (uncached), cache_read, cache_write (of which cache_write_1h kept
 * for an hour), output, and context = the prompt of its last model call.
 */
export interface Usage {
  readonly input: number;
  readonly cacheRead: number;
  readonly cacheWrite: number;
  readonly cacheWrite1h: number;
  readonly output: number;
  readonly context: number;
}

/** What one run cost, as its `result` trace line carries it (and the chat's cost line reads it). */
export interface RunCost {
  readonly costUsd: number;
  /** every token the run counted, input and output */
  readonly tokens: number;
  readonly durationMs: number;
  /** the prompt of the run's last model call: what an editor shows as used */
  readonly contextTokens: number;
  readonly outputTokens: number;
  /** the context window of the model the run used (Claude only) */
  readonly contextWindow?: number;
  readonly isError: boolean;
}

export function newBrainResult(
  init: Pick<BrainResult, "sessionId" | "text"> & Partial<BrainResult>,
): BrainResult {
  return {
    structured: null,
    costUsd: 0.0,
    isError: false,
    error: null,
    usage: {},
    tail: null,
    ...init,
  };
}

// --- Role outputs -------------------------------------------------------------

/**
 * Who can settle an acceptance criterion: a reviewer reading the code and tests, a
 * run (tests, the app), or a person (staging, UX).
 */
export const Verifier = { READ: "read", RUN: "run", HUMAN: "human" } as const;
export type Verifier = (typeof Verifier)[keyof typeof Verifier];

export function asVerify(x: unknown): Verifier {
  return enumMember("Verify", Verifier, x);
}

export interface Criterion {
  /** Given <state>, when <action>, then <observable result> */
  readonly text: string;
  readonly verify: Verifier;
}

/**
 * An open choice the repo cannot settle. The spec assumes `options[recommended]`
 * until the human picks another at the spec gate (recorded as `answer`).
 */
export interface Question {
  readonly question: string;
  readonly options: readonly string[];
  readonly recommended: number;
  /** the option the human picked at the spec gate, when it is not the recommended one */
  readonly answer?: string;
}

/** BA output, waits at human gate 1. A type, not an interface: the gate holds it as a `Json`. */
export type FeatureSpec = {
  readonly title: string;
  readonly userStories: readonly string[];
  readonly acceptanceCriteria: readonly Criterion[];
  readonly questions: readonly Question[];
};

/**
 * Execution-team output. `no_change` is a valid result (nothing to do, `summary` says
 * why); `files` are what the harness saw the agent write, not what it reports.
 */
export interface Changeset {
  readonly status: "changed" | "no_change";
  readonly summary: string;
  readonly files: readonly string[];
}

export function newChangeset(
  init: Pick<Changeset, "status" | "summary"> & Partial<Changeset>,
): Changeset {
  return { files: [], ...init };
}

/** Proposal's two loops: service bug → owning team; integration bug → tech-lead replans. */
export const BugKind = { SERVICE: "service", INTEGRATION: "integration" } as const;
export type BugKind = (typeof BugKind)[keyof typeof BugKind];

export function asBugKind(x: unknown): BugKind {
  return enumMember("BugKind", BugKind, x);
}

/**
 * One review finding (Codex review rubric): introduced by the change and provable.
 * `priority` 0 = blocks release .. 3 = nice to have; `confidence` 0..1 that it is real.
 */
export interface Finding {
  readonly title: string;
  readonly body: string;
  readonly priority: number;
  readonly confidence: number;
  /** path:line */
  readonly location: string;
  readonly kind: BugKind;
  readonly owner: Role;
}

/** An acceptance criterion QA saw hold: its number in the spec from 1, and the screenshot showing it. */
interface Verified {
  readonly criterion: number;
  readonly shot: string;
}

/**
 * QA / security-review output. Which findings block is the harness's call (`Limits`),
 * not the reviewer's; `unverified` = what reading cannot settle, left to the human;
 * `verified` = acceptance criteria QA saw hold in the running app.
 */
export interface ReviewReport {
  readonly findings: readonly Finding[];
  readonly unverified: readonly string[];
  readonly summary: string;
  readonly verified: readonly Verified[];
}

export const CODER_ROLES: ReadonlySet<Role> = new Set([
  Role.AI_ENGINEER,
  Role.SOFTWARE_ENGINEER,
  Role.UI_ENGINEER,
]);

function normalizedPath(path: string): string {
  let p = path.replaceAll("\\", "/");
  if (p.startsWith("./")) p = p.slice(2);
  return p.replace(/\/+$/, "").toLowerCase();
}

export interface PlanTask {
  readonly id: string;
  readonly role: Role;
  readonly instruction: string;
  readonly dependsOn: readonly string[];
  /** what it will create or change; empty = not known */
  readonly files: readonly string[];
  /** the model the plan gives it; none: the feature's */
  readonly model?: Alias;
}

/** What a plan says of a task whose model is the feature's own. */
export const DEFAULT_TASK_MODEL = "default";

/** A task's model from a plan's `model`: undefined for the feature's own; a ValueError for a name that is no alias. */
function taskModel(x: unknown): Alias | undefined {
  if (x === undefined || x === null || x === "" || x === DEFAULT_TASK_MODEL) return undefined;
  const known = asAlias(x);
  if (known === undefined) {
    throw new InvalidValueError(
      `model must be one of ${[DEFAULT_TASK_MODEL, ...ALIASES].join(", ")}`,
    );
  }
  return known;
}

export function newPlanTask(
  init: Pick<PlanTask, "id" | "role" | "instruction"> & Partial<PlanTask>,
): PlanTask {
  return { dependsOn: [], files: [], ...init };
}

/**
 * Safe to run alongside `other`: both name their files and none is
 * shared (the same path, one inside the other, or one path written relative, one absolute).
 */
export function filesDisjoint(task: PlanTask, other: PlanTask): boolean {
  if (!(task.files.length > 0 && other.files.length > 0)) return false;
  const bs = other.files.map(normalizedPath);
  return !task.files
    .map(normalizedPath)
    .some((a) =>
      bs.some(
        (b) =>
          a === b ||
          a.endsWith(`/${b}`) ||
          b.endsWith(`/${a}`) ||
          a.startsWith(`${b}/`) ||
          b.startsWith(`${a}/`),
      ),
    );
}

/** Orchestrator output: dependency graph of coder tasks, waits at human gate 2. */
export class Plan {
  readonly tasks: readonly PlanTask[];

  /** Throws ValueError for a duplicate id, a non-coder role, an unknown dependency or a cycle. */
  constructor(tasks: readonly PlanTask[]) {
    this.tasks = tasks;
    const ids = tasks.map((t) => t.id);
    if (new Set(ids).size !== ids.length) throw new InvalidValueError("duplicate task id");
    for (const t of tasks) {
      if (!CODER_ROLES.has(t.role)) {
        throw new InvalidValueError(`${t.id}: role ${t.role} is not a coder role`);
      }
      const unknown = [...new Set(t.dependsOn)].filter((d) => !ids.includes(d)).sort();
      if (unknown.length > 0) {
        throw new InvalidValueError(
          `${t.id}: unknown dependency [${unknown.map(pyRepr).join(", ")}]`,
        );
      }
    }
    const done = new Set<string>();
    for (let batch = this.ready(done); batch.length > 0; batch = this.ready(done)) {
      for (const t of batch) done.add(t.id);
    }
    if (done.size !== ids.length) throw new InvalidValueError("dependency cycle");
  }

  /** Tasks not yet done whose dependencies are all done. */
  ready(done: ReadonlySet<string>): readonly PlanTask[] {
    return this.tasks.filter((t) => !done.has(t.id) && t.dependsOn.every((d) => done.has(d)));
  }
}

/**
 * A plan from its machine form; a ValueError for a missing `tasks`/`id`/`role`/`instruction`,
 * no task at all, a value of the wrong type, or a bad role. A human can edit the plan at its gate: the JSON
 * is checked, not trusted.
 */
export function planFromDict(d: Record<string, unknown>): Plan {
  const need = (o: Record<string, unknown>, k: string): unknown => {
    if (!Object.hasOwn(o, k)) throw new InvalidValueError(`missing ${k}`);
    return o[k];
  };
  const text = (o: Record<string, unknown>, k: string): string => {
    const v = need(o, k);
    if (typeof v !== "string") throw new InvalidValueError(`${k} must be a string`);
    return v;
  };
  const texts = (o: Record<string, unknown>, k: string): string[] => {
    const v = o[k] ?? [];
    if (!Array.isArray(v) || !v.every((x): x is string => typeof x === "string")) {
      throw new InvalidValueError(`${k} must be a list of strings`);
    }
    return [...v];
  };
  const tasks = need(d, "tasks");
  if (!Array.isArray(tasks)) throw new InvalidValueError("tasks must be a list");
  if (tasks.length === 0) throw new InvalidValueError("a plan needs at least one task"); // nothing would ever end it
  return new Plan(
    tasks.map((t: unknown) => {
      if (typeof t !== "object" || t === null || Array.isArray(t)) {
        throw new InvalidValueError("each task must be an object");
      }
      const o: Record<string, unknown> = { ...t };
      const model = taskModel(o.model);
      return {
        id: text(o, "id"),
        role: asRole(need(o, "role")),
        ...(model ? { model } : {}),
        instruction: text(o, "instruction"),
        dependsOn: texts(o, "dependsOn"),
        files: texts(o, "files"),
      };
    }),
  );
}

/** A plan in the machine form `planFromDict` reads back. */
export function planToDict(plan: Plan): { tasks: PlanTask[] } {
  return {
    tasks: plan.tasks.map((t) => ({
      id: t.id,
      role: t.role,
      ...(t.model ? { model: t.model } : {}),
      instruction: t.instruction,
      dependsOn: [...t.dependsOn],
      files: [...t.files],
    })),
  };
}

/** Python `str(x)` for the scalars an agent output holds. */
function scalarStr(x: unknown): string {
  if (x === true) return "True";
  if (x === false) return "False";
  return String(x);
}

const isContainer = (x: unknown): x is Record<string, unknown> | unknown[] =>
  typeof x === "object" && x !== null;

/**
 * Plain-text view of an agent output (dict/list/scalars) for humans: `key: value`
 * lines, lists as bullets. Not for parsing — `planToDict` output is the machine form.
 */
export function describe(obj: unknown, indent = 0): string {
  const pad = "  ".repeat(indent);
  if (Array.isArray(obj)) {
    if (obj.length === 0) return `${pad}-`;
    return obj
      .map((v) =>
        isContainer(v)
          ? `${pad}- ${describe(v, indent + 1).trimStart()}`
          : `${pad}- ${describe(v)}`,
      )
      .join("\n");
  }
  if (isContainer(obj)) {
    return Object.entries(obj)
      .map(([k, v]) => {
        const nonEmpty = Array.isArray(v)
          ? v.length > 0
          : isContainer(v) && Object.keys(v).length > 0;
        return nonEmpty ? `${pad}${k}:\n${describe(v, indent + 1)}` : `${pad}${k}: ${describe(v)}`;
      })
      .join("\n");
  }
  return obj === null || obj === undefined ? "" : scalarStr(obj);
}
