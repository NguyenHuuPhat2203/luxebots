// What the transcript's tool blocks are made of: pure, no React and no DOM, so node checks it (tests/ui/blocks.test.ts).
// `entries` turns the chat's items into what Log draws: a tool call, its result, its diff and its progress become one
// `Block`; the rest of this file is the small readings the renderers share (state, clipping, trees, formatters).
import type { ChannelMessage, JobView, TraceInput } from "../../src/core/wire.ts";
import { shownBy } from "./canvas_view.ts";
import { diffStat, type Item, latestTool, subagentState } from "./feed.ts";
import { count } from "./format.ts";
import { TARGETS, toolInfo } from "./tool_table.ts";
import type { RunState, TraceMessage } from "./types.ts";

/** A tool call's state: the `RunState`s, and `pending` (its arguments still stream in) and `warning` (done, with a caveat). `stopped`: its turn ended before it did, or the call says it was interrupted. */
export type BlockState = RunState | "pending" | "warning";

/** One tool call: `row` is the first line it showed (the live argument stream, or the `tool_use`), `use` the settled call,
 *  `stream` the arguments still arriving, `result` the `tool_result` or `diff` the call ended in, `task` its progress line
 *  (a shell in the background, a subagent). `call` is the call's id; `at` unix s of the call. */
export interface ToolBlock {
  type: "block";
  key: string;
  call: string;
  tool: string;
  row: TraceMessage;
  use?: TraceMessage;
  stream?: TraceMessage;
  result?: TraceMessage;
  task?: TraceMessage;
  at?: number;
  parent: null;
  state: BlockState;
}
/** Two or more `Read` calls in a row by one agent, with nothing between. */
export interface ReadGroup {
  type: "reads";
  key: string;
  blocks: ToolBlock[];
}
/** `Agent` calls in a row by one agent (a lone call is a group of one). */
export interface TaskGroup {
  type: "tasks";
  key: string;
  blocks: ToolBlock[];
}
/** The model's thinking: `live` while it streams, `ms` how long it took (null: not measured), `redacted` hidden by the provider. */
export interface Thought {
  type: "thought";
  key: string;
  row: TraceMessage;
  text: string;
  live: boolean;
  ms: number | null;
  redacted: boolean;
}
/** What an agent did between two things it said: its tool calls and thoughts in a row, folded into one line. */
export interface FoldedCalls {
  type: "steps";
  key: string;
  role: string;
  /** unix s of the first one */
  at?: number;
  row?: number;
  of: (ToolBlock | ReadGroup | Thought)[];
}
/** What the transcript draws, in order: an item (prose, human, gate, feature run…) or one of the entries made here. */
export type Entry = Item | ToolBlock | ReadGroup | TaskGroup | Thought;

/** The `input` of a trace, read as the shape the server sends (`TraceInput`): the one place that casts it. */
export const traceInput = (t?: TraceMessage): TraceInput => (t?.input ?? {}) as TraceInput;
const argsOf = (t?: TraceMessage) => (t?.input ?? {}) as Record<string, unknown>;

/** Lines the live turn's own subagent progress and results already carry (`chatView` keeps them off the items). */
export interface BlockContext {
  tasks: ReadonlyMap<string, TraceMessage>;
  results: ReadonlyMap<string, TraceMessage>;
}

/** How a call stands: failed on `is_error`; with a result done, unless it says it stopped or came back with a
 *  warning (a Grep or Glob without a hit, a cut answer, a timeout); without one pending while its arguments stream in,
 *  running while its turn runs (`running`), else stopped. An `Agent` call stands as its subagent does (`subagentState`). */
function blockState(
  b: Pick<ToolBlock, "tool" | "use" | "stream" | "result" | "task">,
  running: boolean,
): BlockState {
  const r = traceInput(b.result);
  if (r.isError) return "failed";
  if (b.tool === "Agent") {
    const s = subagentState(b.task, b.result);
    return s === "running" ? "running" : s;
  }
  if (b.result) {
    if (r.interrupted) return "stopped";
    const none = (b.tool === "Grep" && r.matches === 0) || (b.tool === "Glob" && r.files === 0);
    return none || r.truncated || typeof r.timedOutMs === "number" ? "warning" : "done";
  }
  if (b.stream && !b.use) return "pending";
  return running ? "running" : "stopped";
}

const SHOWN: Record<string, true> = {
  human: true,
  notify: true,
  fork: true,
  ask: true,
  trace: true,
};

/** The chat's items as entries (see the file's head). `live`: the chat's turn runs; a call without a result from an
 *  earlier turn is stopped, not running. Only top-level lines become blocks: a subagent's own lines are not in `items`.
 *  A diff that names no call (an old log) goes to the last edit call still open. What no row shows (`state`, `turn`,
 *  quota lines…) is left out, so it never splits a group. */
export function entries(items: readonly Item[], live: boolean, ctx?: BlockContext): Entry[] {
  const lastHuman = items.findLastIndex((m) => !("rows" in m) && m.type === "human");
  const out: Entry[] = [];
  const blocks = new Map<string, ToolBlock>();
  const made: { b: ToolBlock; running: boolean }[] = [];
  const make = (row: TraceMessage, tool: string, i: number, call: string | null): ToolBlock => {
    const id = call || `o${row.id ?? i}`;
    const b: ToolBlock = {
      type: "block",
      key: id,
      call: id,
      tool,
      row,
      at: row.at,
      parent: null,
      state: "running",
    };
    blocks.set(id, b);
    made.push({ b, running: live && i > lastHuman });
    out.push(b);
    return b;
  };
  items.forEach((m, i) => {
    if ("rows" in m) {
      out.push(m);
      return;
    }
    if (!SHOWN[m.type]) return;
    if (m.type !== "trace") {
      out.push(m);
      return;
    }
    if (m.parent || m.kind === "rate_limit") return;
    const call = m.call ?? null;
    if ((m.kind === "text" || m.kind === "delta") && traceInput(m).thinking) {
      out.push({
        type: "thought",
        key: `th${m.id ?? `live${i}`}`,
        row: m,
        text: m.text,
        live: m.kind === "delta",
        ms: traceInput(m).durationMs ?? null,
        redacted: !!traceInput(m).redacted,
      });
    } else if (m.kind === "tool_use" || (m.kind === "delta" && m.tool)) {
      const b = (call && blocks.get(call)) || make(m, m.tool ?? "", i, call);
      if (m.kind === "tool_use") {
        b.use = m;
        b.tool = m.tool ?? b.tool;
        b.at = m.at ?? b.at;
      } else b.stream = m;
    } else if (m.kind === "tool_result" || m.kind === "diff") {
      let b = call ? blocks.get(call) : undefined;
      if (!b && m.kind === "diff")
        b = made.findLast(
          (x) => toolInfo(x.b.tool)?.edit && !x.b.result && sameAgent(x.b.row, m),
        )?.b;
      (b ?? make(m, m.kind === "diff" ? "Edit" : (m.tool ?? "Tool"), i, call)).result = m;
    } else if (m.kind === "task") {
      const b = call ? blocks.get(call) : undefined;
      if (b) b.task = m;
    } else out.push(m);
  });
  for (const { b, running } of made) {
    b.task ??= ctx?.tasks.get(b.call);
    if (b.tool === "Agent") b.result ??= ctx?.results.get(b.call);
    b.state = blockState(b, running);
  }
  return grouped(out);
}

/** The entries with each stretch of tool calls and thoughts of one agent made one `Steps`. Subagents keep their own card, and
 *  so does a figure once it is shown: it is what the human asked for, not a step on the way. */
export function folded(es: readonly Entry[]): (Entry | FoldedCalls)[] {
  const out: (Entry | FoldedCalls)[] = [];
  for (const e of es) {
    const step =
      "type" in e &&
      (e.type === "reads" ||
        e.type === "thought" ||
        (e.type === "block" &&
          !(e.tool === "show_figure" && shownBy(e.result?.text ?? "") !== null)));
    if (!step) {
      out.push(e);
      continue;
    }
    const { row } = e.type === "reads" ? e.blocks[0] : e;
    const last = out.at(-1);
    if (last && "type" in last && last.type === "steps" && last.role === row.role) last.of.push(e);
    else
      out.push({
        type: "steps",
        key: `s-${e.key}`,
        role: row.role,
        at: row.at,
        row: row.id,
        of: [e],
      });
  }
  return out;
}

/** What a tool call is counted as in the line of a stretch of steps; "": not worth a word (a list kept, a shell looked at). */
function stepKindOf(
  tool: string,
): "read" | "search" | "page" | "change" | "command" | "other" | "" {
  const t = toolInfo(tool);
  if (t?.edit || t?.view === "files") return "change";
  if (t?.view === "read") return "read";
  if (t?.view === "search") return "search";
  if (t?.view === "web-fetch" || t?.view === "web-search") return "page";
  if (t?.view === "bash") return "command";
  return t?.view === "todo" || t?.view === "proc" || t?.view === "kill" ? "" : "other";
}

/** A stretch of steps in one line: `Read 6 files, changed 2 files, ran 3 commands`, what failed last; `Thought` when it only thought. */
export function stepsText(s: Pick<FoldedCalls, "of">): string {
  const blocks = s.of.flatMap((e) =>
    e.type === "thought" ? [] : e.type === "reads" ? e.blocks : [e],
  );
  const of = (kind: ReturnType<typeof stepKindOf>) =>
    blocks.filter((b) => stepKindOf(b.tool) === kind);
  const files = (kind: "read" | "change") =>
    new Set(of(kind).map((b) => target(b.tool, argsOfBlock(b)) || b.key)).size;
  const parts = [
    [files("read"), "read", "file"],
    [of("search").length, "searched", "time"],
    [of("page").length, "looked up", "page"],
    [files("change"), "changed", "file"],
    [of("command").length, "ran", "command"],
    [of("other").length, "used", "other tool"],
  ].flatMap(([n, did, what]) => (n ? [`${did} ${count(Number(n), String(what))}`] : []));
  const failed = blocks.filter((b) => b.state === "failed").length;
  if (failed) parts.push(`${failed} failed`);
  const text = parts.join(", ") || (blocks.length ? "kept its list" : "thought");
  return text[0].toUpperCase() + text.slice(1);
}

/** Two lines of one agent: a role may work on two tasks of a feature at once. */
const sameAgent = (a: TraceMessage, b: TraceMessage): boolean =>
  a.role === b.role && (a.task ?? null) === (b.task ?? null);

/** Consecutive `Read` blocks, and consecutive `Agent` blocks, of one agent become one group each. */
function grouped(es: Entry[]): Entry[] {
  const out: Entry[] = [];
  const same = (a: Entry | undefined, tool: string, b: ToolBlock): a is ToolBlock =>
    !!a && "type" in a && a.type === "block" && a.tool === tool && sameAgent(a.row, b.row);
  for (const e of es) {
    const last = out.at(-1);
    if (!("type" in e) || e.type !== "block" || (e.tool !== "Read" && e.tool !== "Agent")) {
      out.push(e);
    } else if (e.tool === "Agent") {
      if (last && "type" in last && last.type === "tasks" && sameAgent(last.blocks[0].row, e.row))
        last.blocks.push(e);
      else out.push({ type: "tasks", key: `t-${e.key}`, blocks: [e] });
    } else if (
      last &&
      "type" in last &&
      last.type === "reads" &&
      sameAgent(last.blocks[0].row, e.row)
    ) {
      last.blocks.push(e);
    } else if (same(last, "Read", e)) {
      out[out.length - 1] = { type: "reads", key: `r-${last.key}`, blocks: [last, e] };
    } else out.push(e);
  }
  return out;
}

/** Whether a block must draw again: only what it shows changed (the traces are the same objects until a line replaces them). */
export const blockLooksSame = (a: ToolBlock, b: ToolBlock) =>
  a.state === b.state &&
  a.use === b.use &&
  a.stream === b.stream &&
  a.result === b.result &&
  a.task === b.task;

const sameBlocks = (a: readonly ToolBlock[], b: readonly ToolBlock[]) =>
  a.length === b.length && a.every((x, i) => x.key === b[i].key && blockLooksSame(x, b[i]));

/** Whether a thought must draw again: `entries()` makes a new one on every run, so compare what it shows. */
export const sameThought = (a: Thought, b: Thought) =>
  a.row === b.row && a.live === b.live && a.text.length === b.text.length && a.ms === b.ms;

/** Whether a read group must draw again (its blocks are new arrays on every run). */
export const sameReads = (a: { blocks: ToolBlock[] }, b: { blocks: ToolBlock[] }) =>
  sameBlocks(a.blocks, b.blocks);

/** The same lines in the same order: the step lists are new arrays on every update, but their lines keep their identity. */
const sameLines = (a: readonly TraceMessage[] = [], b: readonly TraceMessage[] = []) =>
  a.length === b.length && a.every((m, i) => m === b[i]);

type TaskProps = {
  id: string;
  blocks: ToolBlock[];
  steps: ReadonlyMap<string, TraceMessage[]>;
  live: boolean;
};

/** Whether a Task block must draw again: its blocks, what each of its agents ran (`steps` is rebuilt on every update,
 *  so compare this block's own lists) and whether the turn runs. */
export const sameTasks = (a: TaskProps, b: TaskProps) =>
  a.id === b.id &&
  a.live === b.live &&
  sameBlocks(a.blocks, b.blocks) &&
  a.blocks.every((x) => x.call === null || sameLines(a.steps.get(x.call), b.steps.get(x.call)));

/** Every row id inside an entry → the row the entry is drawn at (its `data-row`) and the blocks to open when a search
 *  hit or the jobs panel jumps to it. */
export function entryIndexByRowId(
  es: readonly Entry[],
): Map<number, { at: number; keys: string[] }> {
  const out = new Map<number, { at: number; keys: string[] }>();
  const add = (bs: ToolBlock[], at: number | undefined) => {
    if (at === undefined) return;
    const keys = bs.map((b) => b.key);
    for (const b of bs)
      for (const t of [b.row, b.use, b.stream, b.result, b.task])
        if (t?.id !== undefined) out.set(t.id, { at, keys });
  };
  for (const e of es) {
    if ("rows" in e || !("type" in e)) continue;
    if (e.type === "block") add([e], e.row.id);
    else if (e.type === "reads" || e.type === "tasks") add(e.blocks, e.blocks[0].row.id);
  }
  return out;
}

/** The lines of a text, without the empty one a trailing newline leaves. */
export function splitLines(text: string): string[] {
  const l = text.split(/\r?\n/);
  if (l.length > 0 && l[l.length - 1] === "") l.pop();
  return l;
}

/** What shows of `lines`: at most `max` from the `edge` end (`head` keeps the first, `tail` the last); `hidden` = how many
 *  the clip left out. */
export function clipRows<T>(lines: readonly T[], max: number, edge: "head" | "tail" = "head") {
  if (lines.length <= max) return { shown: lines.slice(), hidden: 0 };
  return {
    shown: edge === "head" ? lines.slice(0, max) : lines.slice(lines.length - max),
    hidden: lines.length - max,
  };
}

/** 184 → `184ms`, 1200 → `1.2s`, 88000 → `1m28s`, 120000 → `2m00s`. */
export function formatDuration(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
  if (ms < 59_950) return `${(ms / 1000).toFixed(1)}s`;
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s`;
}

/** A path as `dir/` and `name` (`dir` is empty for a bare name). */
export function pathParts(path: string): { dir: string; name: string } {
  const i = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return { dir: path.slice(0, i + 1), name: path.slice(i + 1) };
}

/** `path` from the repo `root` when it lies inside it (`.` for the root itself); any other path as it is. Either kind of
 *  separator matches on both sides and the rest keeps its own; a Windows root (drive or UNC) ignores case. */
export function relPath(path: string, root: string): string {
  const r = root.replaceAll("\\", "/").replace(/\/+$/, "");
  if (!r) return path;
  const win = /^([A-Za-z]:|\/\/)/.test(r);
  const fold = (s: string) => (win ? s.toLowerCase() : s);
  const p = path.replaceAll("\\", "/");
  if (fold(p) === fold(r)) return ".";
  return fold(p).startsWith(`${fold(r)}/`) ? path.slice(r.length + 1) || "." : path;
}

/** The thing a call is about, as the bar shows it: a path, a pattern, a url, a query; Bash: its description. */
export function target(tool: string, input: Record<string, unknown>): string {
  for (const key of toolInfo(tool)?.target ?? TARGETS) {
    const v = input[key];
    if (typeof v === "string" && v) return v;
  }
  return "";
}

/** The arguments of a call whose JSON is still arriving: the string fields written so far (a cut one is kept as far as it got). */
export function partialInput(json: string): Record<string, unknown> {
  try {
    const x: unknown = JSON.parse(json);
    if (x && typeof x === "object") return x as Record<string, unknown>;
  } catch {}
  const out: Record<string, unknown> = {};
  for (const m of json.matchAll(/"(\w+)"\s*:\s*"((?:[^"\\]|\\.)*)\\?("|$)/g)) {
    try {
      out[m[1]] = JSON.parse(`"${m[2]}"`);
    } catch {
      out[m[1]] = m[2]; // a cut escape (`\u12`): as far as it got
    }
  }
  return out;
}

/** The arguments of a call: the settled ones, or what has arrived so far. */
export const argsOfBlock = (b: ToolBlock): Record<string, unknown> =>
  b.use ? argsOf(b.use) : partialInput(b.stream?.text ?? "");

/** `key="value", key=3`: a call's arguments on one line (a string in quotes). */
export const paramsLine = (args: Record<string, unknown>) =>
  Object.entries(args)
    .map(([k, v]) => `${k}=${JSON.stringify(v)}`)
    .join(", ");

/** The lines a Read shows, as `from` and `to` (1-based, inclusive; either may be unknown): what the result says, else
 *  what the call asked for. */
export function readRange(
  args: Record<string, unknown>,
  r: TraceInput,
): { from?: number; to?: number } {
  if (r.fromLine != null && r.lines != null && r.lines > 0)
    return { from: r.fromLine, to: r.fromLine + r.lines - 1 };
  const offset = typeof args.offset === "number" ? args.offset : undefined;
  const limit = typeof args.limit === "number" ? args.limit : undefined;
  if (offset === undefined && limit === undefined) return {};
  return { from: offset ?? 1, to: limit !== undefined ? (offset ?? 1) + limit - 1 : undefined };
}

/** `:12-30`, `:12-` or nothing. */
export const rangeLabel = (r: { from?: number; to?: number }) =>
  r.from === undefined ? "" : `:${r.from}-${r.to ?? ""}`;

export type GrepFile = { file: string; rows: { line: number; text: string }[] };

/** Grep's output grouped by file: `path:line:text` rows go under their file in order; any other line is a file of its own
 *  (the files-only mode). */
export function grepTree(text: string): GrepFile[] {
  const files = new Map<string, GrepFile>();
  for (const l of splitLines(text)) {
    if (!l.trim() || l === "--") continue;
    const m = /^(.+?):(\d+):(.*)$/.exec(l);
    const name = m ? m[1] : l;
    const f = files.get(name) ?? { file: name, rows: [] };
    files.set(name, f);
    if (m) f.rows.push({ line: Number(m[2]), text: m[3] });
  }
  return [...files.values()];
}

/** One row of a tree: its lead (`|- `, `'- `, `|  `), and what it says. */
export interface TreeRow {
  lead: string;
  text: string;
  line?: number;
  file: boolean;
}
/** A tree of groups (a file and its hits, or a path alone), at most `max` rows; `hidden` = the rows left out. The last
 *  group's lead is `'- ` only when nothing is left out. */
export function treeRows(
  groups: { text: string; rows: { line?: number; text: string }[] }[],
  max: number,
) {
  const flat = groups.flatMap((g, gi) => [
    { gi, file: true, text: g.text, line: undefined as number | undefined },
    ...g.rows.map((r) => ({ gi, file: false, text: r.text, line: r.line })),
  ]);
  const { shown, hidden } = clipRows(flat, max);
  const last = hidden ? -1 : groups.length - 1;
  const rows: TreeRow[] = shown.map((r) => ({
    lead: r.file ? (r.gi === last ? "'- " : "|- ") : r.gi === last ? "   " : "|  ",
    text: r.text,
    line: r.line,
    file: r.file,
  }));
  return { rows, hidden };
}

/** Glob's output: one path a line. */
export const globPaths = (text: string) =>
  splitLines(text).filter((l) => l.trim() && !/^no files found/i.test(l.trim()));

/** A diff line: what it is, and its text. */
export type DiffLine = { k: "hunk" | "add" | "del" | "ctx"; t: string };
/** A unified diff as lines to draw: the header (`diff`, `index`, `---`, `+++`) is left out, it is in the bar. */
export function diffLines(text: string): DiffLine[] {
  const out: DiffLine[] = [];
  let body = false;
  for (const l of splitLines(text)) {
    if (l.startsWith("@@")) {
      body = true;
      out.push({ k: "hunk", t: l });
    } else if (!body) continue;
    else if (l.startsWith("+")) out.push({ k: "add", t: l });
    else if (l.startsWith("-")) out.push({ k: "del", t: l });
    else out.push({ k: "ctx", t: l });
  }
  return out;
}
/** The diff lines that show folded: `max` lines, and no more than `hunks` hunks. */
export function clipDiff(lines: readonly DiffLine[], max = 40, hunks = 8) {
  let n = 0;
  let at = lines.length;
  for (const [i, l] of lines.entries()) {
    if (l.k === "hunk" && ++n > hunks) {
      at = i;
      break;
    }
  }
  const cut = Math.min(max, at);
  return { shown: lines.slice(0, cut), hidden: lines.length - cut };
}

/** An edit's file and the lines it adds and removes: what the server said (`file`, `add`, `del`), else read off the diff. */
export function editStat(b: ToolBlock): {
  file: string;
  add: number;
  del: number;
  create: boolean;
} {
  const r = traceInput(b.result);
  const args = argsOfBlock(b);
  const read =
    b.result?.kind === "diff" && (r.file === undefined || r.add === undefined)
      ? diffStat(b.result.text)
      : null;
  return {
    file: r.file ?? (target(b.tool, args) || read?.file || ""),
    add: r.add ?? read?.add ?? 0,
    del: r.del ?? read?.del ?? 0,
    create: !!r.create,
  };
}

/** `…` rows of a clipped body: `… 7 more lines` (the head kept) or `… (7 earlier lines, showing 10 of 17)` (the tail kept). */
export const moreHead = (n: number, unit = "lines") => `… ${n} more ${unit}`;
export const moreTail = (n: number, shown: number, total: number) =>
  `… (${n} earlier lines, showing ${shown} of ${total})`;
export const KEPT = {
  head: (n: number) => `… ${n} more lines not kept`,
  tail: (n: number) => `… ${n} earlier lines not kept`,
};

/** A meter's bar: 12 cells, `█` for what is done; none while the total is unknown (an empty bar would read as 0 %). */
export function meterBar(
  done: number,
  total: number | null,
  cells = 12,
): { on: string; off: string } | null {
  if (total === null) return null;
  const n = total > 0 ? Math.max(0, Math.min(cells, Math.round((done / total) * cells))) : 0;
  return { on: "█".repeat(n), off: "░".repeat(cells - n) };
}
export const meterCount = (m: NonNullable<JobView["meter"]>) =>
  m.total === null ? String(m.done) : `${m.done}/${m.total}`;

/** What a screen reader is told of a new message: a note, and the developer's finished words and the turn's result. The
 *  model's thinking is a `text` line too, and is never read out. */
export function spoken(m: ChannelMessage): string | undefined {
  if (m.type === "notify") return m.text;
  if (m.type !== "trace" || m.parent || traceInput(m).thinking) return undefined;
  return m.kind === "text" || m.kind === "result" ? `${m.role}: ${m.text}` : undefined;
}

/** One subagent row of a Task block: what the row says, as numbers and text (the component only draws it). `start` and
 *  `ms` are the call's time (ms since the epoch) and how long the subagent ran (counted to `now` while it runs). */
export interface TaskRow {
  key: string;
  call: string;
  name: string;
  desc: string;
  state: RunState;
  tools: number;
  req?: number;
  tok?: number;
  start?: number;
  ms?: number;
  tool?: { name: string; target: string; ms?: number };
  text: string;
}
const BY_HAND: Record<string, true> = { killed: true, stopped: true };
const SLOW = 5000; // a tool open this long shows its time

/** A subagent's row, from its `Agent` block and the steps it ran (`parent` = the call). `live`: the chat's turn runs; a
 *  subagent with no progress line and no result of a turn that is over was stopped with it (a background one has a line). */
export function subagentRow(
  b: ToolBlock,
  steps: readonly TraceMessage[],
  now: number,
  live: boolean,
): TaskRow {
  const args = argsOfBlock(b);
  const t = traceInput(b.task);
  const r = traceInput(b.result);
  const sub = subagentState(b.task, b.result);
  const state: RunState =
    sub === "running"
      ? live || b.task || b.result
        ? "running"
        : "stopped"
      : Object.hasOwn(BY_HAND, t.status ?? "")
        ? "stopped"
        : sub === "failed" || r.isError
          ? "failed"
          : "done";
  const start = b.at ? b.at * 1000 : undefined;
  const end = b.task?.at ?? b.result?.at;
  const ms =
    state === "running"
      ? start && now - start
      : (t.durationMs ?? r.durationMs ?? (start && end ? end * 1000 - start : undefined));
  const open = state === "running" ? latestTool(steps) : undefined;
  const said = b.result && !r.async && b.result.text ? b.result.text : (b.task?.text ?? "");
  return {
    key: b.key,
    call: b.call,
    name: typeof args.subagent_type === "string" ? args.subagent_type : "agent",
    desc: typeof args.description === "string" ? args.description : "",
    state,
    tools: t.toolUses ?? r.toolUses ?? steps.filter((s) => s.kind === "tool_use").length,
    req: t.requests ?? r.requests,
    tok: t.totalTokens ?? r.totalTokens,
    start,
    ms,
    tool: open && {
      name: open.tool ?? "",
      target: target(open.tool ?? "", argsOf(open)),
      ms: open.at && now - open.at * 1000 > SLOW ? now - open.at * 1000 : undefined,
    },
    text: state === "running" ? "" : said,
  };
}

/** The rows a folded Task block shows: all of them when `max` holds them; else the first `max` by claim (failed, running,
 *  then the rest in order), drawn failed first and running last. `hidden` of them are left out, `done` of those finished
 *  and `running` still going. */
export function foldTasks<T extends { state: RunState }>(rows: readonly T[], max = 4) {
  if (rows.length <= max) return { shown: rows.slice(), hidden: 0, done: 0, running: 0 };
  const claim = (r: T) => (r.state === "failed" ? 0 : r.state === "running" ? 1 : 2);
  const place = (r: T) => (r.state === "failed" ? 0 : r.state === "running" ? 2 : 1);
  const at = rows.map((_, i) => i);
  const picked = new Set(
    at.toSorted((a, b) => claim(rows[a]) - claim(rows[b]) || a - b).slice(0, max),
  );
  const shown = [...picked]
    .sort((a, b) => place(rows[a]) - place(rows[b]) || a - b)
    .map((i) => rows[i]);
  const rest = rows.filter((_, i) => !picked.has(i));
  const running = rest.filter((r) => r.state === "running").length;
  return { shown, hidden: rest.length, done: rest.length - running, running };
}

/** The Task block's own state: running while one runs, else failed if one failed, stopped if one stopped, else done. */
export function taskState(rows: readonly TaskRow[]): RunState {
  if (rows.some((r) => r.state === "running")) return "running";
  if (rows.some((r) => r.state === "failed")) return "failed";
  return rows.some((r) => r.state === "stopped") ? "stopped" : "done";
}
export const taskTitle = (rows: readonly unknown[]) =>
  `Task ${rows.length} ${rows.length === 1 ? "agent" : "agents"}`;

/** The Task block's foot: `1 succeeded - 1 failed - 12 req - 1m02s`, only what is not zero; the time runs from the
 *  first call to the last end (to `now` while one runs). */
export function taskFooter(rows: readonly TaskRow[], now: number): string {
  const n = (s: RunState) => rows.filter((r) => r.state === s).length;
  const starts = rows.flatMap((r) => (r.start ? [r.start] : []));
  const first = Math.min(...starts);
  const last = rows.some((r) => r.state === "running")
    ? now
    : Math.max(...rows.flatMap((r) => (r.start ? [r.start + (r.ms ?? 0)] : [])));
  const req = rows.reduce((s, r) => s + (r.req ?? 0), 0);
  const parts = [
    [n("done"), "succeeded"],
    [n("failed"), "failed"],
    [n("stopped"), "stopped"],
    [req, "req"],
  ].flatMap(([k, w]) => (k ? [`${k} ${w}`] : []));
  if (starts.length) parts.push(formatDuration(last - first));
  return parts.join(" - ");
}

export type Todo = {
  content: string;
  activeForm: string;
  status: "pending" | "in_progress" | "completed";
};
/** The tasks of a `TodoWrite` call's arguments; an item without text is left out, an unknown status is pending. */
export function todosOf(args: Record<string, unknown>): Todo[] {
  const list = Array.isArray(args.todos) ? args.todos : [];
  return list.flatMap((t: Partial<Todo> | null) =>
    t && typeof t.content === "string"
      ? [
          {
            content: t.content,
            activeForm: typeof t.activeForm === "string" ? t.activeForm : t.content,
            status: t.status === "completed" || t.status === "in_progress" ? t.status : "pending",
          } satisfies Todo,
        ]
      : [],
  );
}
/** The tasks a folded Todo shows: the last one done, those in progress, then those waiting (the older done ones when
 *  there is room), in their order; `hidden` are left out. */
export function todoRows(todos: readonly Todo[], max = 8) {
  const at = (s: Todo["status"]) => todos.flatMap((t, i) => (t.status === s ? [i] : []));
  const done = at("completed").reverse();
  const claim = [done[0], ...at("in_progress"), ...at("pending"), ...done.slice(1)].filter(
    (i) => i !== undefined,
  );
  const shown = claim
    .slice(0, max)
    .sort((a, b) => a - b)
    .map((i) => todos[i]);
  return { shown, hidden: todos.length - shown.length };
}

/** 12600 → `12.3 KB`. */
export const formatBytes = (n: number) =>
  n < 1024
    ? `${n} B`
    : n < 1024 ** 2
      ? `${(n / 1024).toFixed(1)} KB`
      : `${(n / 1024 ** 2).toFixed(1)} MB`;
/** `https://www.a.com/x` → `a.com`; what is not a url stays as it is. */
export function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}
/** How many facts a `recall` found: its lines, none when it said nothing was recorded. */
export const foundCount = (text: string) =>
  /^nothing recorded/i.test(text.trim()) ? 0 : splitLines(text).filter((l) => l.trim()).length;
/** A line of a tool's answer without its list bullet (`- ` or `* `): the tree draws its own. */
export const unbullet = (line: string) => line.replace(/^\s*[-*]\s+/, "");
