/** What a chat window shows of the channel's messages: `Lines` turns them into text. */

import type { ChannelMessage, SlipKind, SlipMessage, TraceInput } from "../core/wire.ts";
import { decimals, relativeTo } from "../std/compat.ts";

type Trace = Extract<ChannelMessage, { type: "trace" }>;

/** 184 -> `184ms`, 1200 -> `1.2s`, 88000 -> `1m28s`. The same as `fmtDur` of `ui/src/blocks.ts` (a test pins them equal). */
export function fmtDur(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
  if (ms < 59_950) return `${(ms / 1000).toFixed(1)}s`;
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s`;
}

/** 950 -> `950`, 32100 -> `32.1K`, 1200000 -> `1.2M`. */
export function fmtTok(n: number): string {
  if (n < 1000) return String(Math.round(n));
  if (n < 999_950) return `${(n / 1000).toFixed(1)}K`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

/** 512 -> `512 B`, 2048 -> `2.0 KB`. The same as `fmtBytes` of the web. */
export const fmtBytes = (n: number) =>
  n < 1024
    ? `${n} B`
    : n < 1024 ** 2
      ? `${(n / 1024).toFixed(1)} KB`
      : `${(n / 1024 ** 2).toFixed(1)} MB`;

/** The thing a call is about; the same rules as `target` of the web. */
function targetOf(tool: string, input: TraceInput): string {
  const s = (k: string) => (typeof input[k] === "string" ? (input[k] as string) : "");
  switch (tool) {
    case "Read":
    case "Edit":
    case "Write":
    case "MultiEdit":
      return s("file_path");
    case "NotebookEdit":
      return s("notebook_path") || s("file_path");
    case "Grep":
    case "Glob":
      return s("pattern");
    case "WebFetch":
      return s("url");
    case "WebSearch":
      return s("query");
    case "Bash":
      return s("description") || (s("command").split("\n")[0] ?? "").slice(0, 80);
    default:
      return s("file_path") || s("path") || s("url") || s("query") || s("pattern");
  }
}

/** The tools whose target is not a path: it stays as it is. */
const NOT_A_PATH: Record<string, true> = {
  Grep: true,
  Glob: true,
  WebFetch: true,
  WebSearch: true,
  Bash: true,
};

const oneLine = (s: string) => (s.split("\n").find((l) => l.trim()) ?? "").trim().slice(0, 80);

/** What a finished call adds to its line, from the fields its result carries. */
function glanceOf(tool: string, kind: string, r: TraceInput, args: TraceInput): string {
  if (kind === "diff")
    return r.create ? `new, ${r.add ?? 0} lines` : `+${r.add ?? 0} -${r.del ?? 0}`;
  const plus = r.truncated ? "+" : "";
  switch (tool) {
    case "Read": {
      if (r.image) return "image";
      if (r.lines === undefined) return "";
      const from = r.fromLine ?? 1;
      const total = r.total ?? r.lines;
      return from > 1 || total > r.lines
        ? `lines ${from}-${from + r.lines - 1} of ${total}`
        : `${r.lines} lines`;
    }
    case "Grep":
      if (r.matches !== undefined) {
        return `${r.matches}${plus} matches${r.files === undefined ? "" : ` in ${r.files} files`}`;
      }
      return r.files === undefined ? "" : `${r.files}${plus} files`;
    case "Glob":
      return r.files === undefined ? "" : `${r.files}${plus} files`;
    case "Bash":
      if (r.backgroundId) return "in background";
      if (typeof r.timedOutMs === "number") return "timed out";
      if (r.isError) {
        return r.exitCode !== undefined ? `exit ${r.exitCode}` : (r.exitNote ?? "failed");
      }
      return r.view?.glance ?? "";
    case "WebFetch":
      return [r.httpStatus, r.bytes === undefined ? undefined : fmtBytes(r.bytes)]
        .filter((x) => x !== undefined)
        .join(" ");
    case "WebSearch":
      return r.sources ? `${r.sources.length} results` : "";
    case "TodoWrite": {
      const todos = Array.isArray(args.todos) ? (args.todos as { status?: string }[]) : [];
      return `${todos.filter((t) => t?.status === "completed").length}/${todos.length} done`;
    }
    default:
      return "";
  }
}

/** A line of model prose that starts as a tool line does: spaces, a backtick or not, then `[+]` (any mark). */
const TOOL_START = /^([ \t]*`?)\[([+\-#/])\]/gm;
/** The start of such a line, as far as it is whole (`HEAD_DONE`) or may still become one (`HEAD_PART`). */
const HEAD_DONE = /^[ \t]*`?\[[+\-#/]\]$/;
const HEAD_PART = /^[ \t]*`?(?:\[(?:[+\-#/]\]?)?)?$/;

/**
 * Model prose (or any text a model may have written) with the lines that start like a tool line
 * (`[+] Bash npm test - 3 passed`) changed to `(+) Bash ...`: only `Lines` writes a real one, so
 * a prompt-injected model cannot make its words read like a call that ran.
 */
export const unmark = (text: string) => text.replace(TOOL_START, "$1($2)");

/** The marks of a line: done, failed, stopped, started. */
const MARK = { done: "+", failed: "-", stopped: "#", running: "/" } as const;
type State = keyof typeof MARK;

/** A line of text for a chat window: one inline-code paragraph, its parts joined with ` - `. */
const para = (mark: State, head: string, ...rest: (string | undefined)[]) =>
  `\n\`[${MARK[mark]}] ${[head, ...rest].filter(Boolean).join(" - ").replace(/\r?\n/g, " ").replaceAll("`", "'")}\`\n`;

/** A subagent's name and what it is for, as a row of the web's Task block. */
function agentHead(args: TraceInput): string {
  const name = typeof args.subagent_type === "string" ? args.subagent_type : "agent";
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

/** How a subagent ended: by its last `task` line's status, else by its call's result. */
function agentState(status: string | undefined, r: TraceInput): State {
  if (status === "killed" || status === "stopped" || r.interrupted) return "stopped";
  return r.isError ||
    (status !== undefined && Object.hasOwn(TERMINAL, status) && status !== "completed")
    ? "failed"
    : "done";
}

/** The messages of the channel that no log keeps: the UI only needs to see them go by. */
export const LIVE = [
  "state",
  "decision",
  "reset",
  "connections",
  "project",
  "turn",
  "job",
  "delivered",
  "queue",
];

/** What a human answers a slip with: a gate or a change is approved or sent back, a tool call approved (once or for the chat) or denied. */
export type Verb = "approve" | "chat" | "reject" | "deny";

/** What a verb says to the answer funnel: approved or not, and for a tool call once or for the chat. */
export function answerOf(verb: Verb): { approved: boolean; scope: "once" | "chat" } {
  return {
    approved: verb === "approve" || verb === "chat",
    scope: verb === "chat" ? "chat" : "once",
  };
}

/** What differs between the kinds of slip, in one place: a new kind is a new entry in `SLIP`. */
export interface SlipFacts {
  /** the answers it takes, in the order they are offered */
  readonly verbs: readonly Verb[];
  /** a gate is named by its feature (`/approve <feature>`); a change and a tool call belong to the chat they are in */
  readonly named: boolean;
  /** logged, and kept across a restart; a tool call waits only in the run that asked */
  readonly kept: boolean;
  /** the slip as a chat reads it */
  readonly text: (ask: SlipMessage) => string;
  /** how a plain chat answers it without buttons */
  readonly reply: (ask: SlipMessage) => string;
  /** what a chat is told when a picker left it unanswered */
  readonly still: (ask: SlipMessage) => string;
}

/** The first line of a change or a tool call, bold, and the rest; a command (`fenced`) is shown as it is, not read as markdown. */
function chatSlip(ask: SlipMessage, fenced: boolean): string {
  const [head, ...rest] = ask.text.split("\n");
  const more = rest.join("\n");
  const shown = fenced && more !== "" && !more.includes("```") ? `\`\`\`\n${more}\n\`\`\`` : more;
  return unmark(`**${head}**${shown === "" ? "" : `\n${shown}`}`);
}

export const SLIP: Record<SlipKind, SlipFacts> = {
  gate: {
    verbs: ["approve", "reject"],
    named: true,
    kept: true,
    text: (ask) => {
      const task = ask.taskId ? ` · task ${ask.taskId}` : "";
      return unmark(`**Gate \`${ask.gate}\` · ${ask.channel}${task}**\n${ask.text}`);
    },
    reply: ({ channel }) =>
      `Reply here to approve it or say what to change, or \`/approve ${channel}\` · \`/reject ${channel} <what to change>\`.`,
    still: ({ channel }) =>
      `gate still waiting: \`/approve ${channel}\` or \`/reject ${channel} <what to change>\``,
  },
  change: {
    verbs: ["approve", "reject"],
    named: false,
    kept: true,
    text: (ask) => chatSlip(ask, false),
    reply: () => "`/approve` keeps it · `/reject <what to change>` sends it back.",
    still: () => "change still waiting: `/approve` or `/reject <what to change>`",
  },
  tool: {
    verbs: ["approve", "chat", "deny"],
    named: false,
    kept: false,
    text: (ask) => chatSlip(ask, true),
    reply: () => "`/approve` lets it run · `/reject <why>` denies it.",
    still: () => "tool call still waiting: `/approve` or `/reject <why>`",
  },
};

/** The answers a slip takes, in the order they are offered. */
export const verbs = (ask: SlipMessage): readonly Verb[] => SLIP[ask.kind].verbs;

/** The part of a slip a Reject sends back: "the plan", "the change". */
export const rejectTarget = (ask: SlipMessage | undefined): string =>
  `the ${ask?.gate ?? "change"}`;

/** What a Reject asks the human: what should change, in the gate or in the change. */
export const rejectWhat = (ask: SlipMessage): string =>
  SLIP[ask.kind].named ? `${rejectTarget(ask)} of feature ${ask.channel}` : rejectTarget(ask);

/** What a button or an option of the picker says for `verb`. */
export function labelOf(verb: Verb, ask: SlipMessage): string {
  const tool = ask.data?.tool;
  // Discord takes 80 characters in a label, Slack 75: a long tool name must not lose the slip
  const name =
    typeof tool === "string" ? (tool.length > 40 ? `${tool.slice(0, 39)}…` : tool) : "tool";
  return {
    approve: "Approve",
    chat: `Approve ${name} for this chat`,
    reject: "Reject",
    deny: "Deny",
  }[verb];
}

/**
 * A slip as a chat reads it. A gate is named by its gate and feature; a change and a tool call
 * belong to the chat they are in, so they carry their own first line (`Change #2: ...`,
 * `Allow Bash?`) and no feature id: `/approve <chat>` would not name them.
 */
export const slipText = (ask: SlipMessage): string => SLIP[ask.kind].text(ask);

/**
 * The calls a chat has under way: the state `Lines` keeps between a call's start and its end. One per chat, so a
 * call that ends in a later request (the editor sends a new one per round) still gets its line.
 */
export class Calls {
  readonly pending = new Map<string, { tool: string; args: TraceInput; text: string }>(); // call -> started, no result yet
  readonly skipped = new Set<string>(); // calls of tools the editor draws itself
  readonly tasks = new Map<string, TraceInput>(); // call of a pending Agent -> its latest `task` line
  readonly background = new Map<string, { args: TraceInput; r: TraceInput }>(); // Agent call -> launched, not ended
}

/** What a `Lines` is made with besides the features it follows; see the class. */
export interface LinesOptions {
  readonly chat?: string;
  readonly box?: boolean;
  readonly drawn?: ReadonlySet<string>;
  readonly root?: string;
  readonly calls?: Calls;
}

/**
 * One chat's messages -> text for a plain chat window. Follows the chat plus every
 * feature that answers to it (`follow`; a `state` message names the chat a feature
 * belongs to, so one started or decided this turn joins in).
 *
 * The chat's own agent (the developer) shows in full: `delta` streams its words; the
 * `text` block that follows them is the same words again, shown only when nothing
 * streamed (one-liners, FakeBrain); a tool call's JSON deltas are skipped. A tool call is
 * one line when it ends, like the head of the web's tool block (`[+] Read src/a.ts - 58
 * lines - 0.4s`; `[-]` failed, `[#]` stopped, also a call the turn ended on); a subagent is
 * a row of the Task block, a background one two lines (`[/]` at launch, its end later).
 * A feature agent shows like an omp subagent: one line
 * when it starts, one when it ends (tools, cost, time), then its gate slip once; its
 * words, tools and diffs live in the web UI's run cards. Subagent steps (`parent`) are
 * skipped. With `box` the slips are also kept for the caller to `takeAsks` and put to the
 * editor's question picker. `usage` = the chat's last result cost dict (tokens for the
 * editor). Tools in `drawn` (the editor's, lent this turn) get no line: the editor
 * runs and draws those calls itself, a line would show each one twice. `root` = the
 * repo: a path inside it is written from there.
 */
export class Lines {
  readonly chat: string;
  readonly box: boolean;
  readonly drawn: ReadonlySet<string>;
  /** The repo: a path inside it is written from there (`inRepo` sets it again whenever the project is known). */
  private root: string;
  private readonly pending: Calls["pending"];
  private readonly skipped: Calls["skipped"];
  private readonly tasks: Calls["tasks"];
  private readonly background: Calls["background"];
  private last: TraceInput = {};
  private readonly followed: Set<string>;
  private readonly slips: SlipMessage[] = [];
  private streamed = false;
  private open = false; // the last emitted text left its line unterminated
  /** The start of the line the model is streaming while it is not known whether it reads as a tool line (held back, not yet shown); null once the line is past that. */
  private head: string | null = "";
  private runs = new Map<string, number>(); // running feature agent -> tool calls

  constructor(fids: Iterable<string>, opts: LinesOptions = {}) {
    const { chat = "", box = false, drawn = new Set(), root = "", calls = new Calls() } = opts;
    this.followed = new Set(fids);
    this.chat = chat;
    this.box = box;
    this.drawn = drawn;
    this.root = root;
    this.pending = calls.pending;
    this.skipped = calls.skipped;
    this.tasks = calls.tasks;
    this.background = calls.background;
  }

  /** The features it follows. */
  get fids(): ReadonlySet<string> {
    return this.followed;
  }

  /** The chat is in `root` now: the bridge says so with each message (`/repo` switches it). */
  inRepo(root: string): void {
    this.root = root;
  }

  /** The last result cost the chat's agent reported (tokens, for the editor). */
  get usage(): TraceInput {
    return this.last;
  }

  /** The slips kept for the editor's picker, not yet taken. */
  get asks(): readonly SlipMessage[] {
    return this.slips;
  }

  /** Follow a feature too (it answers to this chat). */
  watch(fid: string): void {
    this.followed.add(fid);
  }

  /** The slips kept so far, and no longer kept. */
  takeAsks(): SlipMessage[] {
    return this.slips.splice(0);
  }

  /** A slip to put to the picker again (a rejection asks for its reason, or the gate is still waiting). */
  requeue(ask: SlipMessage): void {
    this.slips.push(ask);
  }

  call(msg: ChannelMessage): string | null {
    const s = this.line(msg);
    if (s) this.open = !s.endsWith("\n");
    return s;
  }

  private line(msg: ChannelMessage): string | null {
    const fid = msg.channel;
    const own = fid === this.chat;
    if (msg.type === "decision") {
      // answered, or gone, before the picker took it: it is no longer to be put
      const i = this.slips.findIndex((a) => a.channel === fid && a.key === msg.key);
      if (i >= 0) this.slips.splice(i, 1);
    }
    if (msg.type === "state" && msg.chat === this.chat) this.followed.add(fid);
    if (msg.type === "trace" && own && msg.kind === "result" && (msg.parent ?? null) === null) {
      this.last = msg.input ?? {};
    }
    if (msg.type === "turn" && own && !msg.running) {
      // the turn is over, with or without a `result` (a stop, an abort, an error): its open calls were stopped
      this.skipped.clear();
      return this.release() + this.stopped() || null;
    }
    if (!(own || this.followed.has(fid)) || msg.type === "human" || LIVE.includes(msg.type)) {
      return null;
    }
    if (msg.type === "ask") {
      const slip = `\n\n${slipText(msg)}\n`;
      if (this.box) {
        this.slips.push(msg);
        return slip;
      }
      return `${slip}\n${SLIP[msg.kind].reply(msg)}\n`;
    }
    if (msg.type === "fork") return `\n*${msg.title}*\n`;
    if (msg.type === "notify") {
      // a line in italics; a command's list stays markdown
      const text = msg.text ?? "";
      return text.includes("\n") ? `\n${text}\n` : `\n*${text}*\n`;
    }
    if (msg.type !== "trace" || (msg.parent ?? null) !== null) return null;
    if (!own) return this.featureAgent(fid, msg);
    const kind = msg.kind;
    if (kind === "rate_limit") return null; // the status line's quota only; never ends a streamed block
    if (kind === "task") return this.task(msg);
    if (kind === "delta") {
      const flags = msg.input ?? {};
      if (flags.json) return null; // a tool call's arguments
      if (flags.thinking) return null; // the model's thinking is for the web UI, start of it too
      if (flags.start) {
        if ((msg.tool ?? null) !== null) return null;
        const held = this.release(); // new block
        return this.open || held !== "" ? `${held}\n` : null;
      }
      this.streamed = true;
      return this.prose(msg.text ?? "");
    }
    if (kind === "text" && msg.input?.thinking) return null;
    const held = this.release();
    const shown = this.block(msg);
    return held === "" ? shown : held + (shown ?? "");
  }

  /** Prose as it streams in: a line that would read as a tool line is changed (see `unmark`), so its start is held until it is known. */
  private prose(text: string): string {
    let out = "";
    for (const ch of text) {
      if (this.head === null) {
        out += ch;
        if (ch === "\n") this.head = "";
        continue;
      }
      const head = this.head + ch;
      if (ch === "\n") {
        out += head;
        this.head = "";
      } else if (HEAD_DONE.test(head)) {
        out += unmark(head);
        this.head = null;
      } else if (HEAD_PART.test(head)) this.head = head;
      else {
        out += head;
        this.head = null;
      }
    }
    return out;
  }

  /** The held start of a line, now shown as it is; the next block begins a line. */
  private release(): string {
    const held = this.head ?? "";
    this.head = "";
    return held;
  }

  /** Everything of an own trace that is not a streamed word: the whole text, a call's start and end, the result. */
  private block(msg: Trace): string | null {
    const kind = msg.kind;
    const streamed = this.streamed;
    this.streamed = false;
    if (kind === "text") return streamed ? null : `\n${unmark(msg.text)}\n`;
    if (kind === "tool_use") {
      if (!msg.call) return null;
      if (this.drawn.has(msg.tool ?? "")) this.skipped.add(msg.call);
      else {
        this.pending.set(msg.call, {
          tool: msg.tool ?? "",
          args: msg.input ?? {},
          text: msg.text ?? "",
        });
      }
      return null;
    }
    if ((kind === "tool_result" || kind === "diff") && msg.call) {
      return this.finished(msg, msg.call);
    }
    if (kind === "result") return `${this.stopped()}\n\n_${msg.role} · ${msg.text}_\n`;
    return null;
  }

  /** A call's line, now it has its result (or its diff). */
  private finished(msg: Trace, call: string): string | null {
    if (this.skipped.delete(call)) return null;
    const seen = this.pending.get(call);
    if (!seen && this.drawn.has(msg.tool ?? "")) return null; // the editor drew it; this request never read its start
    const { tool, args, text } = seen ?? { tool: msg.tool ?? "tool", args: {}, text: "" }; // its start may be unseen
    this.pending.delete(call);
    const r = (msg.input ?? {}) as TraceInput; // a `rate_limit` line is not a call's
    if (seen && tool === "Agent") return this.agentResult(call, args, r);
    const mark: State = r.isError ? "failed" : r.interrupted ? "stopped" : "done";
    return para(
      mark,
      `${tool} ${this.target(tool, args, text)}`.trim(),
      glanceOf(tool, msg.kind, r, args),
      r.isError ? oneLine(msg.text ?? "") : undefined,
      typeof r.durationMs === "number" ? fmtDur(r.durationMs) : undefined,
    );
  }

  /** An `Agent` call returned: a row of the Task block, or the start of a background one. */
  private agentResult(call: string, args: TraceInput, r: TraceInput): string {
    const status = this.tasks.get(call);
    this.tasks.delete(call);
    if (r.async === true) {
      this.background.set(call, { args, r });
      return para("running", agentHead(args), "in background");
    }
    return this.agentRow(agentHead(args), agentState(status?.status, r), { ...r, ...status });
  }

  private agentRow(head: string, state: State, stats: TraceInput): string {
    return para(
      state,
      head,
      stats.toolUses === undefined ? undefined : `${stats.toolUses} tools`,
      stats.totalTokens === undefined ? undefined : `${fmtTok(stats.totalTokens)} tok`,
      typeof stats.durationMs === "number" ? fmtDur(stats.durationMs) : undefined,
    );
  }

  /** A `task` line: the end of a background subagent is a line; the rest only keeps the latest word of a running call. */
  private task(msg: Trace): string | null {
    const call = msg.call ?? "";
    const t = (msg.input ?? {}) as TraceInput;
    const bg = this.background.get(call);
    if (bg) {
      if (!Object.hasOwn(TERMINAL, t.status ?? "")) return null;
      this.background.delete(call);
      return this.agentRow(agentHead(bg.args), agentState(t.status, {}), { ...bg.r, ...t });
    }
    if (this.pending.has(call)) this.tasks.set(call, t);
    return null;
  }

  /** The calls the turn ended on without a result: stopped. */
  private stopped(): string {
    let out = "";
    for (const { tool, args, text } of this.pending.values()) {
      out += para(
        "stopped",
        tool === "Agent" ? agentHead(args) : `${tool} ${this.target(tool, args, text)}`.trim(),
      );
    }
    this.pending.clear();
    this.tasks.clear();
    return out;
  }

  /** A call's target: a path inside the repo is written from its root. */
  private target(tool: string, args: TraceInput, text: string): string {
    const t = Object.keys(args).length > 0 ? targetOf(tool, args) : oneLine(text);
    return this.root && !Object.hasOwn(NOT_A_PATH, tool) ? (relativeTo(this.root, t) ?? t) : t;
  }

  private featureAgent(fid: string, msg: Trace): string | null {
    const kind = msg.kind;
    const run = `${fid}\u0000${msg.role}\u0000${msg.task ?? ""}`; // a role may work on two tasks at once
    if (kind === "rate_limit" || kind === "task") return null;
    let start: string | null = null;
    if (!this.runs.has(run)) {
      this.runs.set(run, 0);
      start = para("running", `${msg.role} ${fid}`);
    }
    if (kind === "tool_use") this.runs.set(run, (this.runs.get(run) ?? 0) + 1);
    if (kind !== "result") return start;
    const tools = this.runs.get(run) ?? 0;
    this.runs.delete(run);
    const c = msg.input ?? {};
    return `${start ?? ""}${para(
      c.isError ? "failed" : "done",
      `${msg.role} ${fid}`,
      `${tools} tools`,
      `$${decimals(c.costUsd ?? 0, 3)}`,
      c.durationMs ? fmtDur(c.durationMs) : undefined,
    )}`;
  }
}
