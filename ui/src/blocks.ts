import type { ChannelMessage, JobView, TraceInput, RunState } from "../../src/core/wire.ts";
import { shownBy } from "./canvas_view.ts";
import { diffStat, type Item, openStepOf, sameAgent, subagentState } from "./feed.ts";
import { count, parsedJson } from "./format.ts";
import { TARGETS, toolInfo, type View } from "./tool_table.ts";
import type { TraceMessage } from "./types.ts";

export type BlockState = RunState | "pending" | "warning";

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
  startedAt?: number;
  parent: null;
  state: BlockState;
}
export interface ReadGroup {
  type: "reads";
  key: string;
  blocks: ToolBlock[];
}
export interface TaskGroup {
  type: "tasks";
  key: string;
  blocks: ToolBlock[];
}
export interface Thought {
  type: "thought";
  key: string;
  row: TraceMessage;
  text: string;
  live: boolean;
  durationMs: number | null;
  redacted: boolean;
}
export interface FoldedCalls {
  type: "steps";
  key: string;
  role: string;
  startedAt?: number;
  row?: number;
  members: (ToolBlock | ReadGroup | Thought)[];
}
export type Entry = Item | ToolBlock | ReadGroup | TaskGroup | Thought;

export const resultFacts = (trace?: TraceMessage): TraceInput => (trace?.input ?? {}) as TraceInput;
const argsOf = (trace?: TraceMessage): Record<string, unknown> =>
  (trace?.input ?? {}) as Record<string, unknown>;

export interface BlockContext {
  tasks: ReadonlyMap<string, TraceMessage>;
  results: ReadonlyMap<string, TraceMessage>;
}

function resultState(tool: string, result: TraceInput): BlockState {
  if (result.interrupted) return "stopped";
  const isEmpty: boolean =
    (tool === "Grep" && result.matches === 0) || (tool === "Glob" && result.files === 0);
  const isWarning: boolean = isEmpty || !!result.truncated || typeof result.timedOutMs === "number";
  return isWarning ? "warning" : "done";
}

function blockState(
  block: Pick<ToolBlock, "tool" | "use" | "stream" | "result" | "task">,
  running: boolean,
): BlockState {
  const result: TraceInput = resultFacts(block.result);
  if (result.isError) return "failed";
  if (block.tool === "Agent") return subagentState(block.task, block.result);
  if (block.result) return resultState(block.tool, result);
  if (block.stream && !block.use) return "pending";
  return running ? "running" : "stopped";
}

const DRAWN_TYPES: Record<string, true> = {
  human: true,
  notify: true,
  fork: true,
  ask: true,
  trace: true,
};

type BlockStart = { row: TraceMessage; tool: string; index: number };

class Transcript {
  readonly entries: Entry[] = [];
  private readonly blocks: Map<string, ToolBlock> = new Map<string, ToolBlock>();
  private readonly made: { block: ToolBlock; running: boolean }[] = [];
  private readonly live: boolean;
  private readonly lastHuman: number;

  constructor(live: boolean, lastHuman: number) {
    this.live = live;
    this.lastHuman = lastHuman;
  }

  add(item: Item, index: number): void {
    if (item.type === "run") {
      this.entries.push(item);
      return;
    }
    if (!DRAWN_TYPES[item.type]) return;
    if (item.type === "trace") this.addTrace(item, index);
    else this.entries.push(item);
  }

  settle(context: BlockContext | undefined): void {
    for (const { block, running } of this.made) {
      block.task ??= context?.tasks.get(block.call);
      if (block.tool === "Agent") block.result ??= context?.results.get(block.call);
      block.state = blockState(block, running);
    }
  }

  private make({ row, tool, index }: BlockStart): ToolBlock {
    const id: string = row.call || `o${row.id ?? index}`;
    const block: ToolBlock = {
      type: "block",
      key: id,
      call: id,
      tool,
      row,
      startedAt: row.at,
      parent: null,
      state: "running",
    };
    this.blocks.set(id, block);
    this.made.push({ block, running: this.live && index > this.lastHuman });
    this.entries.push(block);
    return block;
  }

  private blockOf(call: string | null | undefined): ToolBlock | undefined {
    return call ? this.blocks.get(call) : undefined;
  }

  private addTrace(trace: TraceMessage, index: number): void {
    if (trace.parent || trace.kind === "rate_limit") return;
    const input: TraceInput = resultFacts(trace);
    if ((trace.kind === "text" || trace.kind === "delta") && input.thinking)
      this.addThought(trace, index);
    else if (trace.kind === "tool_use" || (trace.kind === "delta" && trace.tool))
      this.addCall(trace, index);
    else if (trace.kind === "tool_result" || trace.kind === "diff") this.addResult(trace, index);
    else if (trace.kind === "task") this.addProgress(trace);
    else this.entries.push(trace);
  }

  private addThought(trace: TraceMessage, index: number): void {
    const input: TraceInput = resultFacts(trace);
    this.entries.push({
      type: "thought",
      key: `th${trace.id ?? `live${index}`}`,
      row: trace,
      text: trace.text,
      live: trace.kind === "delta",
      durationMs: input.durationMs ?? null,
      redacted: !!input.redacted,
    });
  }

  private addCall(trace: TraceMessage, index: number): void {
    const block: ToolBlock =
      this.blockOf(trace.call) ?? this.make({ row: trace, tool: trace.tool ?? "", index });
    if (trace.kind !== "tool_use") {
      block.stream = trace;
      return;
    }
    block.use = trace;
    block.tool = trace.tool ?? block.tool;
    block.startedAt = trace.at ?? block.startedAt;
  }

  private openEdit(diff: TraceMessage): ToolBlock | undefined {
    return this.made.findLast(
      ({ block }) => toolInfo(block.tool)?.edit && !block.result && sameAgent(block.row, diff),
    )?.block;
  }

  private addResult(trace: TraceMessage, index: number): void {
    const isDiff: boolean = trace.kind === "diff";
    const known: ToolBlock | undefined =
      this.blockOf(trace.call) ?? (isDiff ? this.openEdit(trace) : undefined);
    const tool: string = isDiff ? "Edit" : (trace.tool ?? "Tool");
    (known ?? this.make({ row: trace, tool, index })).result = trace;
  }

  private addProgress(trace: TraceMessage): void {
    const block: ToolBlock | undefined = this.blockOf(trace.call);
    if (block) block.task = trace;
  }
}

export function entriesOf(items: readonly Item[], live: boolean, ctx?: BlockContext): Entry[] {
  const lastHuman: number = items.findLastIndex((item) => item.type === "human");
  const transcript: Transcript = new Transcript(live, lastHuman);
  for (const [index, item] of items.entries()) transcript.add(item, index);
  transcript.settle(ctx);
  return grouped(transcript.entries);
}

const isShownFigure = (block: ToolBlock): boolean =>
  block.tool === "show_figure" && shownBy(block.result?.text ?? "") !== null;

function isStep(entry: Entry | FoldedCalls): entry is ToolBlock | ReadGroup | Thought {
  if (!("type" in entry)) return false;
  if (entry.type === "reads" || entry.type === "thought") return true;
  return entry.type === "block" && !isShownFigure(entry);
}

export function foldSteps(source: readonly Entry[]): (Entry | FoldedCalls)[] {
  const out: (Entry | FoldedCalls)[] = [];
  for (const entry of source) {
    if (!isStep(entry)) {
      out.push(entry);
      continue;
    }
    const { row } = entry.type === "reads" ? entry.blocks[0] : entry;
    const last: Entry | FoldedCalls | undefined = out.at(-1);
    if (last && "type" in last && last.type === "steps" && last.role === row.role)
      last.members.push(entry);
    else
      out.push({
        type: "steps",
        key: `s-${entry.key}`,
        role: row.role,
        startedAt: row.at,
        row: row.id,
        members: [entry],
      });
  }
  return out;
}

type StepKind = "read" | "search" | "page" | "change" | "command" | "other" | "";

const STEP_KINDS: Record<View, StepKind> = {
  bash: "command",
  edit: "other",
  figure: "other",
  files: "change",
  kill: "",
  memory: "other",
  proc: "",
  read: "read",
  search: "search",
  todo: "",
  "web-fetch": "page",
  "web-search": "page",
};

function stepKindOf(tool: string): StepKind {
  const info: ReturnType<typeof toolInfo> = toolInfo(tool);
  if (info?.edit) return "change";
  return info?.view ? STEP_KINDS[info.view] : "other";
}

function blocksOfStep(step: ToolBlock | ReadGroup | Thought): ToolBlock[] {
  if (step.type === "thought") return [];
  return step.type === "reads" ? step.blocks : [step];
}

function stepParts(blocks: readonly ToolBlock[]): string[] {
  const ofKind = (kind: StepKind): ToolBlock[] =>
    blocks.filter((block) => stepKindOf(block.tool) === kind);
  const files = (kind: "read" | "change"): number =>
    new Set(ofKind(kind).map((block) => targetOf(block.tool, argsOfBlock(block)) || block.key))
      .size;
  return [
    { amount: files("read"), did: "read", what: "file" },
    { amount: ofKind("search").length, did: "searched", what: "time" },
    { amount: ofKind("page").length, did: "looked up", what: "page" },
    { amount: files("change"), did: "changed", what: "file" },
    { amount: ofKind("command").length, did: "ran", what: "command" },
    { amount: ofKind("other").length, did: "used", what: "other tool" },
  ].flatMap(({ amount, did, what }) => (amount ? [`${did} ${count(amount, what)}`] : []));
}

export function stepsText(steps: Pick<FoldedCalls, "members">): string {
  const blocks: ToolBlock[] = steps.members.flatMap(blocksOfStep);
  const parts: string[] = stepParts(blocks);
  const failed: number = blocks.filter((block) => block.state === "failed").length;
  if (failed) parts.push(`${failed} failed`);
  const text: string = parts.join(", ") || (blocks.length ? "kept its list" : "thought");
  return text[0].toUpperCase() + text.slice(1);
}

type Grouped = ReadGroup | TaskGroup;

function joinsGroup(last: Entry | undefined, block: ToolBlock, type: Grouped["type"]): boolean {
  if (!last || !("type" in last) || last.type !== type) return false;
  return sameAgent((last as Grouped).blocks[0].row, block.row);
}

function lonelyRead(last: Entry | undefined, block: ToolBlock): ToolBlock | undefined {
  if (!last || !("type" in last) || last.type !== "block") return undefined;
  return last.tool === "Read" && sameAgent(last.row, block.row) ? last : undefined;
}

function addGrouped(out: Entry[], block: ToolBlock): void {
  const last: Entry | undefined = out.at(-1);
  if (block.tool === "Agent") {
    if (joinsGroup(last, block, "tasks")) (last as TaskGroup).blocks.push(block);
    else out.push({ type: "tasks", key: `t-${block.key}`, blocks: [block] });
    return;
  }
  if (joinsGroup(last, block, "reads")) {
    (last as ReadGroup).blocks.push(block);
    return;
  }
  const first: ToolBlock | undefined = lonelyRead(last, block);
  if (first) out[out.length - 1] = { type: "reads", key: `r-${first.key}`, blocks: [first, block] };
  else out.push(block);
}

function grouped(source: Entry[]): Entry[] {
  const out: Entry[] = [];
  for (const entry of source) {
    const isGroupable: boolean =
      "type" in entry &&
      entry.type === "block" &&
      (entry.tool === "Read" || entry.tool === "Agent");
    if (isGroupable) addGrouped(out, entry as ToolBlock);
    else out.push(entry);
  }
  return out;
}

export const blockLooksSame = (first: ToolBlock, second: ToolBlock): boolean =>
  first.state === second.state &&
  first.use === second.use &&
  first.stream === second.stream &&
  first.result === second.result &&
  first.task === second.task;

const sameBlocks = (first: readonly ToolBlock[], second: readonly ToolBlock[]): boolean =>
  first.length === second.length &&
  first.every(
    (block, index) => block.key === second[index].key && blockLooksSame(block, second[index]),
  );

export const sameThought = (first: Thought, second: Thought): boolean =>
  first.row === second.row &&
  first.live === second.live &&
  first.text.length === second.text.length &&
  first.durationMs === second.durationMs;

export const sameReads = (
  first: { blocks: ToolBlock[] },
  second: { blocks: ToolBlock[] },
): boolean => sameBlocks(first.blocks, second.blocks);

const sameLines = (
  first: readonly TraceMessage[] = [],
  second: readonly TraceMessage[] = [],
): boolean =>
  first.length === second.length && first.every((line, index) => line === second[index]);

type TaskProps = {
  id: string;
  blocks: ToolBlock[];
  steps: ReadonlyMap<string, TraceMessage[]>;
  live: boolean;
};

export const sameTasks = (first: TaskProps, second: TaskProps): boolean =>
  first.id === second.id &&
  first.live === second.live &&
  sameBlocks(first.blocks, second.blocks) &&
  first.blocks.every(
    (block) =>
      block.call === null || sameLines(first.steps.get(block.call), second.steps.get(block.call)),
  );

export function entryIndexByRowId(
  source: readonly Entry[],
): Map<number, { rowId: number; keys: string[] }> {
  const out: Map<number, { rowId: number; keys: string[] }> = new Map();
  const add = (blocks: ToolBlock[], drawnAt: number | undefined): void => {
    if (drawnAt === undefined) return;
    const keys: string[] = blocks.map((block) => block.key);
    for (const block of blocks)
      for (const line of [block.row, block.use, block.stream, block.result, block.task])
        if (line?.id !== undefined) out.set(line.id, { rowId: drawnAt, keys });
  };
  for (const entry of source) {
    if (entry.type === "run" || !("type" in entry)) continue;
    if (entry.type === "block") add([entry], entry.row.id);
    else if (entry.type === "reads" || entry.type === "tasks")
      add(entry.blocks, entry.blocks[0].row.id);
  }
  return out;
}

export function splitLines(text: string): string[] {
  const lines: string[] = text.split(/\r?\n/);
  if (lines.length > 0 && lines[lines.length - 1] === "") lines.pop();
  return lines;
}

export function clipRows<T>(
  lines: readonly T[],
  max: number,
  edge: "head" | "tail" = "head",
): { shown: T[]; hidden: number } {
  if (lines.length <= max) return { shown: lines.slice(), hidden: 0 };
  return {
    shown: edge === "head" ? lines.slice(0, max) : lines.slice(lines.length - max),
    hidden: lines.length - max,
  };
}

const MINUTE_ROUNDING_LIMIT_MS: number = 59_950;

export function formatDuration(milliseconds: number): string {
  if (milliseconds < 1000) return `${Math.max(0, Math.round(milliseconds))}ms`;
  if (milliseconds < MINUTE_ROUNDING_LIMIT_MS) return `${(milliseconds / 1000).toFixed(1)}s`;
  const seconds: number = Math.round(milliseconds / 1000);
  return `${Math.floor(seconds / 60)}m${String(seconds % 60).padStart(2, "0")}s`;
}

export function pathParts(path: string): { dir: string; name: string } {
  const cut: number = Math.max(path.lastIndexOf("/"), path.lastIndexOf("\\"));
  return { dir: path.slice(0, cut + 1), name: path.slice(cut + 1) };
}

export function relPath(path: string, root: string): string {
  const base: string = root.replaceAll("\\", "/").replace(/\/+$/, "");
  if (!base) return path;
  const isWindows: boolean = /^([A-Za-z]:|\/\/)/.test(base);
  const fold = (text: string): string => (isWindows ? text.toLowerCase() : text);
  const slashed: string = path.replaceAll("\\", "/");
  if (fold(slashed) === fold(base)) return ".";
  return fold(slashed).startsWith(`${fold(base)}/`) ? path.slice(base.length + 1) || "." : path;
}

export function targetOf(tool: string, input: Record<string, unknown>): string {
  for (const key of toolInfo(tool)?.target ?? TARGETS) {
    const value: unknown = input[key];
    if (typeof value === "string" && value) return value;
  }
  return "";
}

function partialStringValue(escaped: string): string {
  const value: unknown = parsedJson(`"${escaped}"`);
  return typeof value === "string" ? value : escaped;
}

export function partialInput(json: string): Record<string, unknown> {
  const whole: unknown = parsedJson(json);
  if (whole && typeof whole === "object") return whole as Record<string, unknown>;
  const fields: Record<string, unknown> = {};
  for (const match of json.matchAll(/"(\w+)"\s*:\s*"((?:[^"\\]|\\.)*)\\?("|$)/g))
    fields[match[1]] = partialStringValue(match[2]);
  return fields;
}

export const argsOfBlock = (block: ToolBlock): Record<string, unknown> =>
  block.use ? argsOf(block.use) : partialInput(block.stream?.text ?? "");

export const paramsLine = (args: Record<string, unknown>): string =>
  Object.entries(args)
    .map(([key, value]) => `${key}=${JSON.stringify(value)}`)
    .join(", ");

type LineRange = { from?: number; until?: number };

export function readRange(args: Record<string, unknown>, result: TraceInput): LineRange {
  if (result.fromLine != null && result.lines != null && result.lines > 0)
    return { from: result.fromLine, until: result.fromLine + result.lines - 1 };
  const offset: number | undefined = typeof args.offset === "number" ? args.offset : undefined;
  const limit: number | undefined = typeof args.limit === "number" ? args.limit : undefined;
  if (offset === undefined && limit === undefined) return {};
  return { from: offset ?? 1, until: limit !== undefined ? (offset ?? 1) + limit - 1 : undefined };
}

export const rangeLabel = (range: LineRange): string =>
  range.from === undefined ? "" : `:${range.from}-${range.until ?? ""}`;

export type GrepFile = { file: string; rows: { line: number; text: string }[] };

export function grepTree(text: string): GrepFile[] {
  const files: Map<string, GrepFile> = new Map<string, GrepFile>();
  for (const line of splitLines(text)) {
    if (!line.trim() || line === "--") continue;
    const hit: RegExpExecArray | null = /^(.+?):(\d+):(.*)$/.exec(line);
    const name: string = hit ? hit[1] : line;
    const file: GrepFile = files.get(name) ?? { file: name, rows: [] };
    files.set(name, file);
    if (hit) file.rows.push({ line: Number(hit[2]), text: hit[3] });
  }
  return [...files.values()];
}

export interface TreeRow {
  lead: string;
  text: string;
  line?: number;
  file: boolean;
}
type TreeGroup = { text: string; rows: { line?: number; text: string }[] };
type FlatRow = { group: number; file: boolean; text: string; line: number | undefined };

function treeLead(row: FlatRow, lastGroup: number): string {
  if (row.file) return row.group === lastGroup ? "'- " : "|- ";
  return row.group === lastGroup ? "   " : "|  ";
}

export function treeRows(groups: TreeGroup[], max: number): { rows: TreeRow[]; hidden: number } {
  const flat: FlatRow[] = groups.flatMap((entry, group): FlatRow[] => [
    { group, file: true, text: entry.text, line: undefined },
    ...entry.rows.map((row) => ({ group, file: false, text: row.text, line: row.line })),
  ]);
  const { shown, hidden } = clipRows(flat, max);
  const lastGroup: number = hidden ? -1 : groups.length - 1;
  const rows: TreeRow[] = shown.map((row) => ({
    lead: treeLead(row, lastGroup),
    text: row.text,
    line: row.line,
    file: row.file,
  }));
  return { rows, hidden };
}

export const globPaths = (text: string): string[] =>
  splitLines(text).filter((line) => line.trim() && !/^no files found/i.test(line.trim()));

export type DiffLine = { kind: "hunk" | "added" | "removed" | "context"; text: string };

function diffKind(line: string): DiffLine["kind"] {
  if (line.startsWith("+")) return "added";
  return line.startsWith("-") ? "removed" : "context";
}

export function diffLines(text: string): DiffLine[] {
  const out: DiffLine[] = [];
  let inBody: boolean = false;
  for (const line of splitLines(text)) {
    if (line.startsWith("@@")) {
      inBody = true;
      out.push({ kind: "hunk", text: line });
    } else if (inBody) out.push({ kind: diffKind(line), text: line });
  }
  return out;
}

const DIFF_FOLD_LINES: number = 40;
const DIFF_FOLD_HUNKS: number = 8;

export function clipDiff(
  lines: readonly DiffLine[],
  max: number = DIFF_FOLD_LINES,
  hunks: number = DIFF_FOLD_HUNKS,
): { shown: DiffLine[]; hidden: number } {
  let seenHunks: number = 0;
  const overflow: number = lines.findIndex((line) => line.kind === "hunk" && ++seenHunks > hunks);
  const cut: number = Math.min(max, overflow < 0 ? lines.length : overflow);
  return { shown: lines.slice(0, cut), hidden: lines.length - cut };
}

export function editStat(block: ToolBlock): {
  file: string;
  add: number;
  del: number;
  create: boolean;
} {
  const result: TraceInput = resultFacts(block.result);
  const args: Record<string, unknown> = argsOfBlock(block);
  const isIncomplete: boolean = result.file === undefined || result.add === undefined;
  const read: ReturnType<typeof diffStat> | null =
    block.result?.kind === "diff" && isIncomplete ? diffStat(block.result.text) : null;
  return {
    file: result.file ?? (targetOf(block.tool, args) || read?.file || ""),
    add: result.add ?? read?.add ?? 0,
    del: result.del ?? read?.del ?? 0,
    create: !!result.create,
  };
}

export const moreHead = (hidden: number, unit = "lines"): string => `… ${hidden} more ${unit}`;
export const moreTail = (hidden: number, shown: number, total: number): string =>
  `… (${hidden} earlier lines, showing ${shown} of ${total})`;
export const KEPT: {
  head: (hidden: number) => string;
  tail: (hidden: number) => string;
} = {
  head: (hidden: number): string => `… ${hidden} more lines not kept`,
  tail: (hidden: number): string => `… ${hidden} earlier lines not kept`,
};

const METER_CELLS: number = 12;

export function meterBar(
  done: number,
  total: number | null,
  cells: number = METER_CELLS,
): { filled: string; empty: string } | null {
  if (total === null) return null;
  const filled: number =
    total > 0 ? Math.max(0, Math.min(cells, Math.round((done / total) * cells))) : 0;
  return { filled: "█".repeat(filled), empty: "░".repeat(cells - filled) };
}
export const meterCount = (meter: NonNullable<JobView["meter"]>): string =>
  meter.total === null ? String(meter.done) : `${meter.done}/${meter.total}`;

export function spoken(message: ChannelMessage): string | undefined {
  if (message.type === "notify") return message.text;
  if (message.type !== "trace" || message.parent || resultFacts(message).thinking) return undefined;
  return message.kind === "text" || message.kind === "result"
    ? `${message.role}: ${message.text}`
    : undefined;
}

export interface TaskRow {
  key: string;
  call: string;
  name: string;
  description: string;
  state: RunState;
  tools: number;
  requests?: number;
  tokens?: number;
  start?: number;
  durationMs?: number;
  tool?: { name: string; target: string; ageMs?: number };
  text: string;
}
const HAND_STOPPED: Record<string, true> = { killed: true, stopped: true };
const SLOW_TOOL_MS: number = 5000;

function subagentRunState(block: ToolBlock, live: boolean): RunState {
  const status: string = resultFacts(block.task).status ?? "";
  const sub: RunState = subagentState(block.task, block.result);
  if (sub === "running") return live || block.task || block.result ? "running" : "stopped";
  if (Object.hasOwn(HAND_STOPPED, status)) return "stopped";
  return sub === "failed" || resultFacts(block.result).isError ? "failed" : "done";
}

type RunTime = { start: number | undefined; durationMs: number | undefined };

function subagentTime(block: ToolBlock, state: RunState, now: number): RunTime {
  const start: number | undefined = block.startedAt ? block.startedAt * 1000 : undefined;
  if (state === "running") return { start, durationMs: start && now - start };
  const end: number | undefined = block.task?.at ?? block.result?.at;
  const measured: number | undefined =
    resultFacts(block.task).durationMs ?? resultFacts(block.result).durationMs;
  return { start, durationMs: measured ?? (start && end ? end * 1000 - start : undefined) };
}

function openTool(steps: readonly TraceMessage[], now: number): TaskRow["tool"] {
  const open: TraceMessage | undefined = openStepOf(steps);
  if (!open) return undefined;
  const age: number | undefined = open.at ? now - open.at * 1000 : undefined;
  return {
    name: open.tool ?? "",
    target: targetOf(open.tool ?? "", argsOf(open)),
    ageMs: age !== undefined && age > SLOW_TOOL_MS ? age : undefined,
  };
}

const stringOr = (value: unknown, fallback: string): string =>
  typeof value === "string" ? value : fallback;

function subagentWords(block: ToolBlock): string {
  const result: TraceInput = resultFacts(block.result);
  if (block.result && !result.async && block.result.text) return block.result.text;
  return block.task?.text ?? "";
}

export function subagentRow(
  block: ToolBlock,
  steps: readonly TraceMessage[],
  now: number,
  live: boolean,
): TaskRow {
  const args: Record<string, unknown> = argsOfBlock(block);
  const task: TraceInput = resultFacts(block.task);
  const result: TraceInput = resultFacts(block.result);
  const state: RunState = subagentRunState(block, live);
  return {
    key: block.key,
    call: block.call,
    name: stringOr(args.subagent_type, "agent"),
    description: stringOr(args.description, ""),
    state,
    tools:
      task.toolUses ?? result.toolUses ?? steps.filter((step) => step.kind === "tool_use").length,
    requests: task.requests ?? result.requests,
    tokens: task.totalTokens ?? result.totalTokens,
    ...subagentTime(block, state, now),
    tool: state === "running" ? openTool(steps, now) : undefined,
    text: state === "running" ? "" : subagentWords(block),
  };
}

type FoldRanks = { claim: number; place: number };

const FOLD_RANKS: Partial<Record<RunState, FoldRanks>> = {
  failed: { claim: 0, place: 0 },
  running: { claim: 1, place: 2 },
};
const OTHER_RANKS: FoldRanks = { claim: 2, place: 1 };
const FOLD_ROWS: number = 4;

export function foldTasks<T extends { state: RunState }>(
  rows: readonly T[],
  max: number = FOLD_ROWS,
): { shown: T[]; hidden: number; done: number; running: number } {
  if (rows.length <= max) return { shown: rows.slice(), hidden: 0, done: 0, running: 0 };
  const rank = (index: number): FoldRanks => FOLD_RANKS[rows[index].state] ?? OTHER_RANKS;
  const indexes: number[] = rows.map((_, index) => index);
  const picked: Set<number> = new Set(
    indexes
      .toSorted((left, right) => rank(left).claim - rank(right).claim || left - right)
      .slice(0, max),
  );
  const shown: T[] = [...picked]
    .sort((left, right) => rank(left).place - rank(right).place || left - right)
    .map((index) => rows[index]);
  const rest: T[] = rows.filter((_, index) => !picked.has(index));
  const running: number = rest.filter((row) => row.state === "running").length;
  return { shown, hidden: rest.length, done: rest.length - running, running };
}

export function taskState(rows: readonly TaskRow[]): RunState {
  if (rows.some((row) => row.state === "running")) return "running";
  if (rows.some((row) => row.state === "failed")) return "failed";
  return rows.some((row) => row.state === "stopped") ? "stopped" : "done";
}
export const taskTitle = (rows: readonly unknown[]): string =>
  `Task ${count(rows.length, "agent")}`;

function spanOf(rows: readonly TaskRow[], now: number): number | undefined {
  const starts: number[] = rows.flatMap((row) => (row.start ? [row.start] : []));
  if (!starts.length) return undefined;
  const last: number = rows.some((row) => row.state === "running")
    ? now
    : Math.max(...rows.flatMap((row) => (row.start ? [row.start + (row.durationMs ?? 0)] : [])));
  return last - Math.min(...starts);
}

export function taskFooter(rows: readonly TaskRow[], now: number): string {
  const inState = (state: RunState): number => rows.filter((row) => row.state === state).length;
  const requests: number = rows.reduce((sum, row) => sum + (row.requests ?? 0), 0);
  const parts: string[] = [
    { amount: inState("done"), word: "succeeded" },
    { amount: inState("failed"), word: "failed" },
    { amount: inState("stopped"), word: "stopped" },
    { amount: requests, word: "req" },
  ].flatMap(({ amount, word }) => (amount ? [`${amount} ${word}`] : []));
  const span: number | undefined = spanOf(rows, now);
  if (span !== undefined) parts.push(formatDuration(span));
  return parts.join(" - ");
}

export type Todo = {
  content: string;
  activeForm: string;
  status: "pending" | "in_progress" | "completed";
};

function todoOf(raw: Partial<Todo> | null): Todo[] {
  if (!raw || typeof raw.content !== "string") return [];
  const status: Todo["status"] =
    raw.status === "completed" || raw.status === "in_progress" ? raw.status : "pending";
  return [{ content: raw.content, activeForm: stringOr(raw.activeForm, raw.content), status }];
}

export function todosOf(args: Record<string, unknown>): Todo[] {
  const list: (Partial<Todo> | null)[] = Array.isArray(args.todos) ? args.todos : [];
  return list.flatMap(todoOf);
}

const TODO_FOLD_ROWS: number = 8;

export function todoRows(
  todos: readonly Todo[],
  max: number = TODO_FOLD_ROWS,
): { shown: Todo[]; hidden: number } {
  const withStatus = (status: Todo["status"]): number[] =>
    todos.flatMap((todo, index) => (todo.status === status ? [index] : []));
  const done: number[] = withStatus("completed").reverse();
  const claims: number[] = [
    done[0],
    ...withStatus("in_progress"),
    ...withStatus("pending"),
    ...done.slice(1),
  ].filter((index) => index !== undefined);
  const shown: Todo[] = claims
    .slice(0, max)
    .sort((left, right) => left - right)
    .map((index) => todos[index]);
  return { shown, hidden: todos.length - shown.length };
}

const BYTES_PER_KB: number = 1024;
const BYTES_PER_MB: number = 1024 ** 2;

export function formatBytes(bytes: number): string {
  if (bytes < BYTES_PER_KB) return `${bytes} B`;
  if (bytes < BYTES_PER_MB) return `${(bytes / BYTES_PER_KB).toFixed(1)} KB`;
  return `${(bytes / BYTES_PER_MB).toFixed(1)} MB`;
}
export function domainOf(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}
export const foundCount = (text: string): number =>
  /^nothing recorded/i.test(text.trim())
    ? 0
    : splitLines(text).filter((line) => line.trim()).length;
export const unbullet = (line: string): string => line.replace(/^\s*[-*]\s+/, "");
