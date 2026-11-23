// What the transcript's tool blocks are made of: pure, no React and no DOM, so node checks it (tests/web_blocks.test.ts).
// `entries` turns the chat's items into what Log draws: a tool call, its result, its diff and its progress become one
// `Block`; the rest of this file is the small readings the renderers share (state, clipping, trees, formatters).
import type { ChannelMsg, JobView, TraceInput } from "../../src/wire.ts";
import { diffStat, type Item, subagentState } from "./feed.ts";
import type { Trace } from "./types.ts";

export type BlockState = "pending" | "running" | "done" | "failed" | "warning" | "cancelled";

/** One tool call: `row` is the first line it showed (the live argument stream, or the `tool_use`), `use` the settled call,
 *  `stream` the arguments still arriving, `result` the `tool_result` or `diff` the call ended in, `task` its progress line
 *  (a shell in the background, a subagent). `call` is the call's id; `at` unix s of the call. */
export interface Block {
  type: "block";
  key: string;
  call: string;
  tool: string;
  row: Trace;
  use?: Trace;
  stream?: Trace;
  result?: Trace;
  task?: Trace;
  at?: number;
  parent: null;
  state: BlockState;
}
/** Two or more `Read` calls in a row by one agent, with nothing between. */
export interface ReadGroup {
  type: "reads";
  key: string;
  blocks: Block[];
}
/** `Agent` calls in a row by one agent (a lone call is a group of one). */
export interface TaskGroup {
  type: "tasks";
  key: string;
  blocks: Block[];
}
/** The model's thinking: `live` while it streams, `ms` how long it took (null: not measured), `redacted` hidden by the provider. */
export interface Thought {
  type: "thought";
  key: string;
  row: Trace;
  text: string;
  live: boolean;
  ms: number | null;
  redacted: boolean;
}
/** What the transcript draws, in order: an item (prose, human, gate, feature run…) or one of the entries made here. */
export type Entry = Item | Block | ReadGroup | TaskGroup | Thought;

/** The `input` of a trace, read as the shape the server sends (`TraceInput`): the one place that casts it. */
export const inp = (t?: Trace): TraceInput => (t?.input ?? {}) as TraceInput;
const argsOf = (t?: Trace) => (t?.input ?? {}) as Record<string, unknown>;

/** Lines the live turn's own subagent progress and results already carry (`chatView` keeps them off the items). */
export interface BlockContext {
  tasks: ReadonlyMap<string, Trace>;
  results: ReadonlyMap<string, Trace>;
}

const EDITS: Record<string, true> = {
  Edit: true,
  MultiEdit: true,
  NotebookEdit: true,
  Write: true,
};

/** How a call stands: failed on `is_error`; with a result done, unless it says it stopped (cancelled) or came back with a
 *  warning (a Grep or Glob without a hit, a cut answer, a timeout); without one pending while its arguments stream in,
 *  running while its turn runs (`running`), else cancelled. An `Agent` call stands as its subagent does (`subagentState`). */
export function blockState(
  b: Pick<Block, "tool" | "use" | "stream" | "result" | "task">,
  running: boolean,
): BlockState {
  const r = inp(b.result);
  if (r.is_error) return "failed";
  if (b.tool === "Agent") {
    const s = subagentState(b.task, b.result);
    return s === "running" ? "running" : s;
  }
  if (b.result) {
    if (r.interrupted) return "cancelled";
    const none = (b.tool === "Grep" && r.matches === 0) || (b.tool === "Glob" && r.files === 0);
    return none || r.truncated || typeof r.timed_out_ms === "number" ? "warning" : "done";
  }
  if (b.stream && !b.use) return "pending";
  return running ? "running" : "cancelled";
}

const SHOWN: Record<string, true> = { human: true, notify: true, ask: true, trace: true };

/** The chat's items as entries (see the file's head). `live`: the chat's turn runs; a call without a result from an
 *  earlier turn is cancelled, not running. Only top-level lines become blocks: a subagent's own lines are not in `items`.
 *  A diff that names no call (an old log) goes to the last edit call still open. What no row shows (`state`, `turn`,
 *  quota lines…) is left out, so it never splits a group. */
export function entries(items: readonly Item[], live: boolean, ctx?: BlockContext): Entry[] {
  const lastHuman = items.findLastIndex((m) => !("rows" in m) && m.type === "human");
  const out: Entry[] = [];
  const blocks = new Map<string, Block>();
  const made: { b: Block; running: boolean }[] = [];
  const make = (row: Trace, tool: string, i: number, call: string | null): Block => {
    const id = call || `o${row.id ?? i}`;
    const b: Block = {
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
    if ((m.kind === "text" || m.kind === "delta") && inp(m).thinking) {
      out.push({
        type: "thought",
        key: `th${m.id ?? `live${i}`}`,
        row: m,
        text: m.text,
        live: m.kind === "delta",
        ms: inp(m).duration_ms ?? null,
        redacted: !!inp(m).redacted,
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
        b = made.findLast((x) => EDITS[x.b.tool] && !x.b.result && x.b.row.role === m.role)?.b;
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

/** Consecutive `Read` blocks, and consecutive `Agent` blocks, of one agent become one group each. */
function grouped(es: Entry[]): Entry[] {
  const out: Entry[] = [];
  const same = (a: Entry | undefined, tool: string, b: Block): a is Block =>
    !!a && "type" in a && a.type === "block" && a.tool === tool && a.row.role === b.row.role;
  for (const e of es) {
    const last = out.at(-1);
    if (!("type" in e) || e.type !== "block" || (e.tool !== "Read" && e.tool !== "Agent")) {
      out.push(e);
    } else if (e.tool === "Agent") {
      if (last && "type" in last && last.type === "tasks" && last.blocks[0].row.role === e.row.role)
        last.blocks.push(e);
      else out.push({ type: "tasks", key: `t-${e.key}`, blocks: [e] });
    } else if (
      last &&
      "type" in last &&
      last.type === "reads" &&
      last.blocks[0].row.role === e.row.role
    ) {
      last.blocks.push(e);
    } else if (same(last, "Read", e)) {
      out[out.length - 1] = { type: "reads", key: `r-${last.key}`, blocks: [last, e] };
    } else out.push(e);
  }
  return out;
}

/** Whether a block must draw again: only what it shows changed (the traces are the same objects until a line replaces them). */
export const sameBlock = (a: Block, b: Block) =>
  a.state === b.state &&
  a.use === b.use &&
  a.stream === b.stream &&
  a.result === b.result &&
  a.task === b.task;

/** Every row id inside an entry → the row the entry is drawn at (its `data-row`) and the blocks to open when a search
 *  hit or the running strip jumps to it. */
export function rowIndex(es: readonly Entry[]): Map<number, { at: number; keys: string[] }> {
  const out = new Map<number, { at: number; keys: string[] }>();
  const add = (bs: Block[], at: number | undefined) => {
    if (at === undefined) return;
    const keys = bs.map((b) => b.key);
    for (const b of bs)
      for (const t of [b.row, b.use, b.stream, b.result, b.task])
        if (t?.id !== undefined) out.set(t.id, { at, keys });
  };
  for (const e of es) {
    if ("rows" in e || !("type" in e)) continue;
    if (e.type === "block") add([e], e.row.id);
    else if (e.type === "reads") add(e.blocks, e.blocks[0].row.id);
    else if (e.type === "tasks") for (const b of e.blocks) add([b], b.row.id);
  }
  return out;
}

/** The lines of a text, without the empty one a trailing newline leaves. */
export function linesOf(text: string): string[] {
  const l = text.split(/\r?\n/);
  if (l.length > 0 && l[l.length - 1] === "") l.pop();
  return l;
}

/** What shows of `lines`: at most `max` from the `edge` end (`head` keeps the first, `tail` the last); `hidden` = how many
 *  the clip left out. */
export function clip<T>(lines: readonly T[], max: number, edge: "head" | "tail" = "head") {
  if (lines.length <= max) return { shown: lines.slice(), hidden: 0 };
  return {
    shown: edge === "head" ? lines.slice(0, max) : lines.slice(lines.length - max),
    hidden: lines.length - max,
  };
}

/** 184 → `184ms`, 1200 → `1.2s`, 88000 → `1m28s`, 120000 → `2m0s`. */
export function fmtDur(ms: number): string {
  if (ms < 1000) return `${Math.max(0, Math.round(ms))}ms`;
  if (ms < 59_950) return `${(ms / 1000).toFixed(1)}s`;
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}m${s % 60}s`;
}

/** 950 → `950`, 32100 → `32.1K`, 1200000 → `1.2M`. */
export function fmtTok(n: number): string {
  if (n < 1000) return String(Math.round(n));
  if (n < 999_950) return `${(n / 1000).toFixed(1)}K`;
  return `${(n / 1_000_000).toFixed(1)}M`;
}

/** A path as `dir/` and `name` (`dir` is empty for a bare name). */
export function pathParts(path: string): { dir: string; name: string } {
  const i = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return { dir: path.slice(0, i + 1), name: path.slice(i + 1) };
}

/** The thing a call is about, as the bar shows it: a path, a pattern, a url, a query; Bash: its description. */
export function target(tool: string, input: Record<string, unknown>): string {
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
      return s("description");
    default:
      return s("file_path") || s("path") || s("url") || s("query") || s("pattern");
  }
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
export const argsOfBlock = (b: Block): Record<string, unknown> =>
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
  if (r.from_line != null && r.lines != null && r.lines > 0)
    return { from: r.from_line, to: r.from_line + r.lines - 1 };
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
  for (const l of linesOf(text)) {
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
  const { shown, hidden } = clip(flat, max);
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
  linesOf(text).filter((l) => l.trim() && !/^no files found/i.test(l.trim()));

/** A diff line: what it is, and its text. */
export type DiffLine = { k: "hunk" | "add" | "del" | "ctx"; t: string };
/** A unified diff as lines to draw: the header (`diff`, `index`, `---`, `+++`) is left out, it is in the bar. */
export function diffLines(text: string): DiffLine[] {
  const out: DiffLine[] = [];
  let body = false;
  for (const l of linesOf(text)) {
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
export function editStat(b: Block): { file: string; add: number; del: number; create: boolean } {
  const r = inp(b.result);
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

/** A meter's bar: 12 cells, `█` for what is done (none while the total is unknown). */
export function meterBar(
  done: number,
  total: number | null,
  cells = 12,
): { on: string; off: string } {
  const n =
    total && total > 0 ? Math.max(0, Math.min(cells, Math.round((done / total) * cells))) : 0;
  return { on: "█".repeat(n), off: "░".repeat(cells - n) };
}
export const meterCount = (m: NonNullable<JobView["meter"]>) => `${m.done}/${m.total ?? "?"}`;

/** What a screen reader is told of a new message: a note, and the developer's finished words and the turn's result. The
 *  model's thinking is a `text` line too, and is never read out. */
export function spoken(m: ChannelMsg): string | undefined {
  if (m.type === "notify") return m.text;
  if (m.type !== "trace" || m.parent || inp(m).thinking) return undefined;
  return m.kind === "text" || m.kind === "result" ? `${m.role}: ${m.text}` : undefined;
}
