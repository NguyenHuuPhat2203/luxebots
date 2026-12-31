import { gateName } from "../core/flow.ts";
import type { ChannelMessage, SlipKind, SlipMessage, TraceInput } from "../core/wire.ts";
import { relativeTo } from "../std/files.ts";
import { decimals } from "../std/text.ts";

type Trace = Extract<ChannelMessage, { type: "trace" }>;
type StepTrace = Exclude<Trace, { kind: "rate_limit" }>;
type MessageOf<Type extends ChannelMessage["type"]> = Extract<ChannelMessage, { type: Type }>;

const SECOND_MS: number = 1000;
const MINUTE_ROUNDS_UP_FROM_MS: number = 59_950;
const THOUSAND: number = 1000;
const MILLION_ROUNDS_UP_FROM: number = 999_950;
const KIBIBYTE_BYTES: number = 1024;

export function formatDuration(milliseconds: number): string {
  if (milliseconds < SECOND_MS) return `${Math.max(0, Math.round(milliseconds))}ms`;
  if (milliseconds < MINUTE_ROUNDS_UP_FROM_MS) return `${(milliseconds / SECOND_MS).toFixed(1)}s`;
  const seconds: number = Math.round(milliseconds / SECOND_MS);
  return `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, "0")}s`;
}

export function formatTokens(tokens: number): string {
  if (tokens < THOUSAND) return String(Math.round(tokens));
  if (tokens < MILLION_ROUNDS_UP_FROM) return `${(tokens / THOUSAND).toFixed(1)}K`;
  return `${(tokens / (THOUSAND * THOUSAND)).toFixed(1)}M`;
}

export function formatBytes(bytes: number): string {
  if (bytes < KIBIBYTE_BYTES) return `${bytes} B`;
  if (bytes < KIBIBYTE_BYTES ** 2) return `${(bytes / KIBIBYTE_BYTES).toFixed(1)} KB`;
  return `${(bytes / KIBIBYTE_BYTES ** 2).toFixed(1)} MB`;
}

const MAX_TARGET_CHARS: number = 80;

const TARGET_KEYS: Record<string, readonly string[]> = {
  Read: ["file_path"],
  Edit: ["file_path"],
  Write: ["file_path"],
  MultiEdit: ["file_path"],
  NotebookEdit: ["notebook_path", "file_path"],
  Grep: ["pattern"],
  Glob: ["pattern"],
  WebFetch: ["url"],
  WebSearch: ["query"],
  Bash: ["description"],
};

const DEFAULT_TARGET_KEYS: readonly string[] = ["file_path", "path", "url", "query", "pattern"];

function textField(input: TraceInput, key: string): string {
  const value: unknown = input[key];
  return typeof value === "string" ? value : "";
}

function targetOf(tool: string, input: TraceInput): string {
  const keys: readonly string[] = Object.hasOwn(TARGET_KEYS, tool)
    ? TARGET_KEYS[tool]
    : DEFAULT_TARGET_KEYS;
  const named: string | undefined = keys.map((key) => textField(input, key)).find(Boolean);
  if (named || tool !== "Bash") return named ?? "";
  return (textField(input, "command").split("\n")[0] ?? "").slice(0, MAX_TARGET_CHARS);
}

const NOT_A_PATH: Record<string, true> = {
  Grep: true,
  Glob: true,
  WebFetch: true,
  WebSearch: true,
  Bash: true,
};

const oneLine = (text: string): string =>
  (text.split("\n").find((line) => line.trim()) ?? "").trim().slice(0, MAX_TARGET_CHARS);

type Glance = (result: TraceInput, args: TraceInput) => string;

function readGlance(result: TraceInput): string {
  if (result.image) return "image";
  if (result.lines === undefined) return "";
  const from: number = result.fromLine ?? 1;
  const total: number = result.total ?? result.lines;
  return from > 1 || total > result.lines
    ? `lines ${from}-${from + result.lines - 1} of ${total}`
    : `${result.lines} lines`;
}

function filesGlance(result: TraceInput): string {
  const plus: string = result.truncated ? "+" : "";
  return result.files === undefined ? "" : `${result.files}${plus} files`;
}

function grepGlance(result: TraceInput): string {
  if (result.matches === undefined) return filesGlance(result);
  const plus: string = result.truncated ? "+" : "";
  const inFiles: string = result.files === undefined ? "" : ` in ${result.files} files`;
  return `${result.matches}${plus} matches${inFiles}`;
}

function bashGlance(result: TraceInput): string {
  if (result.backgroundId) return "in background";
  if (typeof result.timedOutMs === "number") return "timed out";
  if (!result.isError) return result.view?.glance ?? "";
  return result.exitCode !== undefined ? `exit ${result.exitCode}` : (result.exitNote ?? "failed");
}

function webFetchGlance(result: TraceInput): string {
  const size: string | undefined =
    result.bytes === undefined ? undefined : formatBytes(result.bytes);
  return [result.httpStatus, size].filter((part) => part !== undefined).join(" ");
}

function isCompleted(todo: unknown): boolean {
  return (
    typeof todo === "object" && todo !== null && "status" in todo && todo.status === "completed"
  );
}

function todoGlance(_result: TraceInput, args: TraceInput): string {
  const todos: unknown[] = Array.isArray(args.todos) ? args.todos : [];
  return `${todos.filter(isCompleted).length}/${todos.length} done`;
}

const GLANCES: Record<string, Glance> = {
  Read: readGlance,
  Grep: grepGlance,
  Glob: filesGlance,
  Bash: bashGlance,
  WebFetch: webFetchGlance,
  WebSearch: (result: TraceInput): string =>
    result.sources ? `${result.sources.length} results` : "",
  TodoWrite: todoGlance,
};

interface ResultedCall {
  readonly tool: string;
  readonly kind: string;
  readonly result: TraceInput;
  readonly args: TraceInput;
}

function glanceOf({ tool, kind, result, args }: ResultedCall): string {
  if (kind === "diff") {
    return result.create
      ? `new, ${result.add ?? 0} lines`
      : `+${result.add ?? 0} -${result.del ?? 0}`;
  }
  return Object.hasOwn(GLANCES, tool) ? GLANCES[tool](result, args) : "";
}

const TOOL_START: RegExp = /^([ \t]*`?)\[([+\-#/])\]/gm;
const HEAD_DONE: RegExp = /^[ \t]*`?\[[+\-#/]\]$/;
const HEAD_PART: RegExp = /^[ \t]*`?(?:\[(?:[+\-#/]\]?)?)?$/;

export const unmark = (text: string): string => text.replace(TOOL_START, "$1($2)");

const MARK: Record<"done" | "failed" | "stopped" | "running", string> = {
  done: "+",
  failed: "-",
  stopped: "#",
  running: "/",
};
type State = keyof typeof MARK;

function toolLine(state: State, parts: readonly (string | undefined)[]): string {
  const line: string = parts.filter(Boolean).join(" - ").replace(/\r?\n/g, " ");
  return `\n\`[${MARK[state]}] ${line.replaceAll("`", "'")}\`\n`;
}

function agentHead(args: TraceInput): string {
  const name: string = typeof args.subagent_type === "string" ? args.subagent_type : "agent";
  return typeof args.description === "string" && args.description
    ? `${name}: ${args.description}`
    : name;
}

const TERMINAL: Record<string, true> = {
  completed: true,
  failed: true,
  killed: true,
  stopped: true,
};

function agentState(status: string | undefined, result: TraceInput): State {
  if (status === "killed" || status === "stopped" || result.interrupted) return "stopped";
  const endedBadly: boolean =
    status !== undefined && Object.hasOwn(TERMINAL, status) && status !== "completed";
  return result.isError || endedBadly ? "failed" : "done";
}

function callState(result: TraceInput): State {
  if (result.isError) return "failed";
  return result.interrupted ? "stopped" : "done";
}

const IS_LIVE: Record<ChannelMessage["type"], boolean> = {
  human: false,
  notify: false,
  ask: false,
  fork: false,
  trace: false,
  state: true,
  decision: true,
  reset: true,
  connections: true,
  project: true,
  turn: true,
  job: true,
  delivered: true,
  queue: true,
};

export const LIVE: readonly string[] = Object.entries(IS_LIVE)
  .filter(([, isLive]) => isLive)
  .map(([type]) => type);

export function isLogged(message: ChannelMessage): boolean {
  if (IS_LIVE[message.type]) return false;
  if (message.type === "trace") return message.kind !== "delta";
  return message.type !== "ask" || SLIP[message.kind].kept;
}

export type Verb = "approve" | "chat" | "reject" | "deny";

export function answerOf(verb: Verb): { approved: boolean; scope: "once" | "chat" } {
  return {
    approved: verb === "approve" || verb === "chat",
    scope: verb === "chat" ? "chat" : "once",
  };
}

export interface SlipFacts {
  readonly verbs: readonly Verb[];
  readonly named: boolean;
  readonly kept: boolean;
  readonly text: (ask: SlipMessage) => string;
  readonly reply: (ask: SlipMessage) => string;
  readonly still: (ask: SlipMessage) => string;
}

function chatSlip(ask: SlipMessage, options: { isCommandFenced: boolean }): string {
  const [head, ...rest] = ask.text.split("\n");
  const more: string = rest.join("\n");
  const isFenced: boolean = options.isCommandFenced && more !== "" && !more.includes("```");
  const shown: string = isFenced ? `\`\`\`\n${more}\n\`\`\`` : more;
  return unmark(`**${head}**${shown === "" ? "" : `\n${shown}`}`);
}

export const gateOfSlip = (ask: SlipMessage): string =>
  gateName(ask.gate ?? "", ask.data?.squad === "research" ? "research" : "software");

export const SLIP: Record<SlipKind, SlipFacts> = {
  gate: {
    verbs: ["approve", "reject"],
    named: true,
    kept: true,
    text: (ask: SlipMessage): string => {
      const task: string = ask.taskId ? ` · task ${ask.taskId}` : "";
      return unmark(`**Gate \`${gateOfSlip(ask)}\` · ${ask.channel}${task}**\n${ask.text}`);
    },
    reply: ({ channel }: SlipMessage): string =>
      `Reply here to approve it or say what to change, or \`/approve ${channel}\` · \`/reject ${channel} <what to change>\`.`,
    still: ({ channel }: SlipMessage): string =>
      `gate still waiting: \`/approve ${channel}\` or \`/reject ${channel} <what to change>\``,
  },
  change: {
    verbs: ["approve", "reject"],
    named: false,
    kept: true,
    text: (ask: SlipMessage): string => chatSlip(ask, { isCommandFenced: false }),
    reply: (): string => "`/approve` keeps it · `/reject <what to change>` sends it back.",
    still: (): string => "change still waiting: `/approve` or `/reject <what to change>`",
  },
  tool: {
    verbs: ["approve", "chat", "deny"],
    named: false,
    kept: false,
    text: (ask: SlipMessage): string => chatSlip(ask, { isCommandFenced: !isDefinition(ask) }),
    reply: (ask: SlipMessage): string =>
      isDefinition(ask)
        ? "`/approve` keeps it · `/reject <why>` does not."
        : "`/approve` lets it run · `/reject <why>` denies it.",
    still: (): string => "tool call still waiting: `/approve` or `/reject <why>`",
  },
};

const isDefinition = (ask: SlipMessage): boolean =>
  ask.kind === "tool" && ask.data?.definition !== undefined;

const isAnsweredOnce = (ask: SlipMessage): boolean =>
  isDefinition(ask) || (ask.kind === "tool" && ask.data?.once === true);

const ONCE_VERBS: readonly Verb[] = ["approve", "deny"];

export const verbs = (ask: SlipMessage): readonly Verb[] =>
  isAnsweredOnce(ask) ? ONCE_VERBS : SLIP[ask.kind].verbs;

export const rejectTarget = (ask: SlipMessage | undefined): string =>
  `the ${ask?.gate ? gateOfSlip(ask) : "change"}`;

export const rejectWhat = (ask: SlipMessage): string =>
  SLIP[ask.kind].named ? `${rejectTarget(ask)} of feature ${ask.channel}` : rejectTarget(ask);

const MAX_TOOL_NAME_CHARS: number = 40;

function toolNameOf(ask: SlipMessage): string {
  const tool: unknown = ask.data?.tool;
  if (typeof tool !== "string") return "tool";
  return tool.length > MAX_TOOL_NAME_CHARS ? `${tool.slice(0, MAX_TOOL_NAME_CHARS - 1)}…` : tool;
}

export function labelOf(verb: Verb, ask: SlipMessage): string {
  return {
    approve: "Approve",
    chat: `Approve ${toolNameOf(ask)} for this chat`,
    reject: "Reject",
    deny: "Deny",
  }[verb];
}

export const slipText = (ask: SlipMessage): string => SLIP[ask.kind].text(ask);

interface PendingCall {
  tool: string;
  args: TraceInput;
  text: string;
}

export class OpenToolCalls {
  readonly pending = new Map<string, PendingCall>();
  readonly skipped = new Set<string>();
  readonly tasks = new Map<string, TraceInput>();
  readonly background = new Map<string, { args: TraceInput; result: TraceInput }>();
}

export interface LinesOptions {
  readonly chat?: string;
  readonly box?: boolean;
  readonly drawn?: ReadonlySet<string>;
  readonly root?: string;
  readonly calls?: OpenToolCalls;
}

type MessageRenderers = {
  readonly [Type in ChannelMessage["type"]]: (message: MessageOf<Type>) => string | null;
};

type StepRenderers = Record<StepTrace["kind"], (message: StepTrace) => string | null>;

const silent = (): null => null;

export class ChatTranscriber {
  readonly chat: string;
  readonly box: boolean;
  readonly drawn: ReadonlySet<string>;
  private root: string;
  private readonly calls: OpenToolCalls;
  private last: TraceInput = {};
  private readonly followed: Set<string>;
  private readonly slips: SlipMessage[] = [];
  private hasStreamed: boolean = false;
  private isLineOpen: boolean = false;
  private heldLineStart: string | null = "";
  private readonly featureToolCounts = new Map<string, number>();

  private readonly messageRenderers: MessageRenderers = {
    human: silent,
    state: silent,
    decision: silent,
    reset: silent,
    connections: silent,
    project: silent,
    turn: silent,
    job: silent,
    delivered: silent,
    queue: silent,
    ask: (message: MessageOf<"ask">): string => this.askLines(message),
    fork: (message: MessageOf<"fork">): string => `\n*${message.title}*\n`,
    notify: (message: MessageOf<"notify">): string => {
      const text: string = message.text ?? "";
      return text.includes("\n") ? `\n${text}\n` : `\n*${text}*\n`;
    },
    trace: (message: MessageOf<"trace">): string | null => this.traceLines(message),
  };

  private readonly stepRenderers: StepRenderers = {
    delta: (message: StepTrace): string | null => this.delta(message),
    task: (message: StepTrace): string | null => this.task(message),
    text: (message: StepTrace): string | null =>
      message.input?.thinking
        ? null
        : this.afterRelease((hasStreamed: boolean) =>
            hasStreamed ? null : `\n${unmark(message.text)}\n`,
          ),
    tool_use: (message: StepTrace): string | null => this.afterRelease(() => this.toolUse(message)),
    tool_result: (message: StepTrace): string | null =>
      this.afterRelease(() => this.finished(message)),
    diff: (message: StepTrace): string | null => this.afterRelease(() => this.finished(message)),
    result: (message: StepTrace): string | null =>
      this.afterRelease(() => `${this.stopped()}\n\n_${message.role} · ${message.text}_\n`),
  };

  constructor(featureIds: Iterable<string>, options: LinesOptions = {}) {
    const {
      chat = "",
      box = false,
      drawn = new Set(),
      root = "",
      calls = new OpenToolCalls(),
    } = options;
    this.followed = new Set(featureIds);
    this.chat = chat;
    this.box = box;
    this.drawn = drawn;
    this.root = root;
    this.calls = calls;
  }

  get featureIds(): ReadonlySet<string> {
    return this.followed;
  }

  inRepo(root: string): void {
    this.root = root;
  }

  get usage(): TraceInput {
    return this.last;
  }

  get asks(): readonly SlipMessage[] {
    return this.slips;
  }

  watch(featureId: string): void {
    this.followed.add(featureId);
  }

  takeAsks(): SlipMessage[] {
    return this.slips.splice(0);
  }

  requeue(ask: SlipMessage): void {
    this.slips.push(ask);
  }

  textOf(message: ChannelMessage): string | null {
    const shown: string | null = this.render(message);
    if (shown) this.isLineOpen = !shown.endsWith("\n");
    return shown;
  }

  private render(message: ChannelMessage): string | null {
    this.keepTrackOf(message);
    const isOwn: boolean = message.channel === this.chat;
    if (message.type === "turn" && isOwn && !message.running) {
      this.calls.skipped.clear();
      return this.release() + this.stopped() || null;
    }
    if (!(isOwn || this.followed.has(message.channel))) return null;
    if (!Object.hasOwn(this.messageRenderers, message.type)) return null;
    const renderer = this.messageRenderers[message.type] as (
      shown: ChannelMessage,
    ) => string | null;
    return renderer(message);
  }

  private keepTrackOf(message: ChannelMessage): void {
    if (message.type === "decision") this.dropSlip(message.channel, message.key);
    if (message.type === "state" && message.chat === this.chat) {
      this.followed.add(message.channel);
    }
    if (
      message.type === "trace" &&
      message.channel === this.chat &&
      message.kind === "result" &&
      (message.parent ?? null) === null
    ) {
      this.last = message.input ?? {};
    }
  }

  private dropSlip(channel: string, key: string): void {
    const index: number = this.slips.findIndex((ask) => ask.channel === channel && ask.key === key);
    if (index >= 0) this.slips.splice(index, 1);
  }

  private askLines(ask: SlipMessage): string {
    const slip: string = `\n\n${slipText(ask)}\n`;
    if (!this.box) return `${slip}\n${SLIP[ask.kind].reply(ask)}\n`;
    this.slips.push(ask);
    return slip;
  }

  private traceLines(message: Trace): string | null {
    if ((message.parent ?? null) !== null) return null;
    if (message.kind === "rate_limit") return null;
    if (message.channel !== this.chat) return this.featureAgent(message);
    return this.stepRenderers[message.kind](message);
  }

  private delta(message: StepTrace): string | null {
    const flags: TraceInput = message.input ?? {};
    if (flags.json || flags.thinking) return null;
    if (!flags.start) {
      this.hasStreamed = true;
      return this.prose(message.text ?? "");
    }
    if ((message.tool ?? null) !== null) return null;
    const held: string = this.release();
    return this.isLineOpen || held !== "" ? `${held}\n` : null;
  }

  private prose(text: string): string {
    let shown: string = "";
    for (const character of text) shown += this.heldOrShown(character);
    return shown;
  }

  private heldOrShown(character: string): string {
    if (this.heldLineStart === null) {
      if (character === "\n") this.heldLineStart = "";
      return character;
    }
    const start: string = this.heldLineStart + character;
    if (character === "\n") {
      this.heldLineStart = "";
      return start;
    }
    if (HEAD_DONE.test(start)) {
      this.heldLineStart = null;
      return unmark(start);
    }
    if (HEAD_PART.test(start)) {
      this.heldLineStart = start;
      return "";
    }
    this.heldLineStart = null;
    return start;
  }

  private release(): string {
    const held: string = this.heldLineStart ?? "";
    this.heldLineStart = "";
    return held;
  }

  private afterRelease(block: (hasStreamed: boolean) => string | null): string | null {
    const held: string = this.release();
    const hasStreamed: boolean = this.hasStreamed;
    this.hasStreamed = false;
    const shown: string | null = block(hasStreamed);
    return held === "" ? shown : held + (shown ?? "");
  }

  private toolUse(message: StepTrace): null {
    if (!message.call) return null;
    if (this.drawn.has(message.tool ?? "")) {
      this.calls.skipped.add(message.call);
      return null;
    }
    this.calls.pending.set(message.call, {
      tool: message.tool ?? "",
      args: message.input ?? {},
      text: message.text ?? "",
    });
    return null;
  }

  private finished(message: StepTrace): string | null {
    const call: string | null | undefined = message.call;
    if (!call || this.calls.skipped.delete(call)) return null;
    const started: PendingCall | undefined = this.calls.pending.get(call);
    if (!started && this.drawn.has(message.tool ?? "")) return null;
    const { tool, args, text } = started ?? {
      tool: message.tool ?? "tool",
      args: {},
      text: "",
    };
    this.calls.pending.delete(call);
    const result: TraceInput = message.input ?? {};
    if (started && tool === "Agent") return this.agentResult(call, args, result);
    return toolLine(callState(result), [
      `${tool} ${this.target(tool, args, text)}`.trim(),
      glanceOf({ tool, kind: message.kind, result, args }),
      result.isError ? oneLine(message.text ?? "") : undefined,
      typeof result.durationMs === "number" ? formatDuration(result.durationMs) : undefined,
    ]);
  }

  private agentResult(call: string, args: TraceInput, result: TraceInput): string {
    const status: TraceInput | undefined = this.calls.tasks.get(call);
    this.calls.tasks.delete(call);
    if (result.async === true) {
      this.calls.background.set(call, { args, result });
      return toolLine("running", [agentHead(args), "in background"]);
    }
    return this.agentRow(agentHead(args), agentState(status?.status, result), {
      ...result,
      ...status,
    });
  }

  private agentRow(head: string, state: State, stats: TraceInput): string {
    return toolLine(state, [
      head,
      stats.toolUses === undefined ? undefined : `${stats.toolUses} tools`,
      stats.totalTokens === undefined ? undefined : `${formatTokens(stats.totalTokens)} tok`,
      typeof stats.durationMs === "number" ? formatDuration(stats.durationMs) : undefined,
    ]);
  }

  private task(message: StepTrace): string | null {
    const call: string = message.call ?? "";
    const progress: TraceInput = message.input ?? {};
    const launched = this.calls.background.get(call);
    if (launched) {
      if (!Object.hasOwn(TERMINAL, progress.status ?? "")) return null;
      this.calls.background.delete(call);
      return this.agentRow(agentHead(launched.args), agentState(progress.status, {}), {
        ...launched.result,
        ...progress,
      });
    }
    if (this.calls.pending.has(call)) this.calls.tasks.set(call, progress);
    return null;
  }

  private stopped(): string {
    let shown: string = "";
    for (const { tool, args, text } of this.calls.pending.values()) {
      shown += toolLine("stopped", [
        tool === "Agent" ? agentHead(args) : `${tool} ${this.target(tool, args, text)}`.trim(),
      ]);
    }
    this.calls.pending.clear();
    this.calls.tasks.clear();
    return shown;
  }

  private target(tool: string, args: TraceInput, text: string): string {
    const named: string = Object.keys(args).length > 0 ? targetOf(tool, args) : oneLine(text);
    if (!this.root || Object.hasOwn(NOT_A_PATH, tool)) return named;
    return relativeTo(this.root, named) ?? named;
  }

  private featureAgent(message: StepTrace): string | null {
    const { kind, channel: featureId, role } = message;
    if (kind === "task") return null;
    const run: string = `${featureId}\u0000${role}\u0000${message.task ?? ""}`;
    let start: string | null = null;
    if (!this.featureToolCounts.has(run)) {
      this.featureToolCounts.set(run, 0);
      start = toolLine("running", [`${role} ${featureId}`]);
    }
    if (kind === "tool_use") {
      this.featureToolCounts.set(run, (this.featureToolCounts.get(run) ?? 0) + 1);
    }
    if (kind !== "result") return start;
    const tools: number = this.featureToolCounts.get(run) ?? 0;
    this.featureToolCounts.delete(run);
    const outcome: TraceInput = message.input ?? {};
    return `${start ?? ""}${toolLine(outcome.isError ? "failed" : "done", [
      `${role} ${featureId}`,
      `${tools} tools`,
      `$${decimals(outcome.costUsd ?? 0, 3)}`,
      outcome.durationMs ? formatDuration(outcome.durationMs) : undefined,
    ])}`;
  }
}
