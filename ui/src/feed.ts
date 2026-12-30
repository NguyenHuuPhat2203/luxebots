import type {
  ChannelMessage,
  Connections,
  FeatureSummary,
  SlipMessage,
  TraceInput,
  WatchSeverity,
  RunState,
} from "../../src/core/wire.ts";
import { request } from "./api.ts";
import { DEVELOPER } from "./chat_list.ts";
import { isFeatureEnded } from "./feature_stage.ts";
import { money, parsedJson } from "./format.ts";
import { oneLine, slipId, slipTitle, toolOf } from "./slips.ts";
import {
  type AgentInput,
  FEEDS,
  type ResultInput,
  type TaskInput,
  type TraceMessage,
} from "./types.ts";

export type Activity = Record<string, "idle" | "running" | "done">;

const TERMINAL: Record<string, true> = {
  completed: true,
  failed: true,
  killed: true,
  stopped: true,
};

export const agentInput = (trace: TraceMessage): AgentInput => (trace.input ?? {}) as AgentInput;
export const taskInput = (trace?: TraceMessage): TaskInput => (trace?.input ?? {}) as TaskInput;
export const resultInput = (trace?: TraceMessage): ResultInput =>
  (trace?.input ?? {}) as ResultInput;
export const agentName = (trace: TraceMessage): string =>
  agentInput(trace).subagent_type ?? "agent";

export function subagentDone(task?: TraceMessage, result?: TraceMessage): boolean {
  return (
    Object.hasOwn(TERMINAL, taskInput(task).status ?? "") ||
    (!!result && resultInput(result).async !== true)
  );
}

export function subagentState(task?: TraceMessage, result?: TraceMessage): RunState {
  if (!subagentDone(task, result)) return "running";
  const status: string = taskInput(task).status ?? "";
  if (status === "killed" || status === "stopped") return "stopped";
  return status === "failed" ? "failed" : "done";
}

export const sameAgent = (first: TraceMessage, second: TraceMessage): boolean =>
  first.role === second.role && (first.task ?? null) === (second.task ?? null);

const sameStream = (other: TraceMessage, message: TraceMessage): boolean =>
  other.channel === message.channel &&
  sameAgent(other, message) &&
  (other.parent ?? null) === (message.parent ?? null);

const isThinking = (trace: TraceMessage): boolean => !!(trace.input as TraceInput | null)?.thinking;

type Extends = (other: TraceMessage) => boolean;
type Replacement = { matches: Extends; withinTurn?: boolean };

function replacedBy(message: TraceMessage): Replacement | null {
  const flag: TraceInput | null =
    message.kind === "delta" ? (message.input as TraceInput | null) : null;
  const sameText: Extends = (other: TraceMessage): boolean =>
    isThinking(other) === isThinking(message) && sameStream(other, message);
  switch (message.kind) {
    case "delta":
      if ((flag as { start?: boolean } | null)?.start) return null;
      return {
        matches: (other: TraceMessage): boolean =>
          other.kind === "delta" &&
          !!other.tool === !!(flag as { json?: boolean } | null)?.json &&
          sameText(other),
      };
    case "text":
      return {
        matches: (other: TraceMessage): boolean =>
          other.kind === "delta" && !other.tool && sameText(other),
      };
    case "tool_use":
      return {
        matches: (other: TraceMessage): boolean =>
          other.kind === "delta" && other.call === message.call && sameStream(other, message),
      };
    case "task":
      return {
        matches: (other: TraceMessage): boolean =>
          other.kind === "task" && other.call === message.call,
      };
    case "result":
      if (!message.input) return null;
      return {
        matches: (other: TraceMessage): boolean =>
          other.kind === "result" && sameStream(other, message),
        withinTurn: true,
      };
    default:
      return null;
  }
}

function lastIndexOfTrace(
  lines: readonly ChannelMessage[],
  { matches, withinTurn = false }: Replacement,
): number {
  for (let i: number = lines.length - 1; i >= 0; i--) {
    const line: ChannelMessage = lines[i];
    if (withinTurn && line.type === "human") return -1;
    if (line.type === "trace" && matches(line)) return i;
  }
  return -1;
}

function mergeTrace(lines: ChannelMessage[], message: TraceMessage): boolean {
  const replacement: Replacement | null = replacedBy(message);
  const index: number = replacement ? lastIndexOfTrace(lines, replacement) : -1;
  if (index < 0) return false;
  const previous: TraceMessage = lines[index] as TraceMessage;
  lines[index] =
    message.kind === "delta" ? { ...previous, text: previous.text + message.text } : message;
  return true;
}

export function mergeLiveBatch(prev: ChannelMessage[], batch: ChannelMessage[]): ChannelMessage[] {
  const merged: ChannelMessage[] = prev.slice();
  for (const message of batch) {
    if (message.type === "trace" && mergeTrace(merged, message)) continue;
    merged.push(message);
  }
  return merged;
}

export type ChannelLines = ReadonlyMap<string, ChannelMessage[]>;

const NO_LINES: ChannelMessage[] = [];

export const linesOf = (channels: ChannelLines, channel: string): ChannelMessage[] =>
  channels.get(channel) ?? NO_LINES;

export const ownedLines = (channels: ChannelLines, ids: readonly string[]): ChannelMessage[] =>
  ids.flatMap((id) => linesOf(channels, id));

export function byChannel(lines: readonly ChannelMessage[]): Map<string, ChannelMessage[]> {
  const channels: Map<string, ChannelMessage[]> = new Map<string, ChannelMessage[]>();
  for (const line of lines) {
    const own: ChannelMessage[] | undefined = channels.get(line.channel);
    if (own) own.push(line);
    else channels.set(line.channel, [line]);
  }
  return channels;
}

export const resetChannels = (batch: readonly ChannelMessage[]): Set<string> =>
  new Set(batch.filter((message) => message.type === "reset").map((message) => message.channel));

const isListOnly = (message: ChannelMessage): boolean =>
  message.type === "reset" || message.type === "state" || message.type === "decision";

function transcriptLines(
  previous: readonly ChannelMessage[],
  incoming: readonly ChannelMessage[],
): ChannelMessage[] {
  const isRepeatedChangeSlip = (slip: SlipMessage): boolean =>
    slip.kind === "change" &&
    previous.some(
      (line) => line.type === "ask" && slipId(line) === slipId(slip) && line.text === slip.text,
    );
  return incoming.filter((message) => {
    if (isListOnly(message)) return false;
    if (message.type !== "ask") return true;
    return message.kind !== "tool" && !isRepeatedChangeSlip(message);
  });
}

export function applyBatch(prev: ChannelLines, batch: readonly ChannelMessage[]): ChannelLines {
  const next: Map<string, ChannelMessage[]> = new Map(prev);
  let isChanged: boolean = false;
  for (const channel of resetChannels(batch)) isChanged = next.delete(channel) || isChanged;
  for (const [channel, incoming] of byChannel(batch)) {
    const lines: ChannelMessage[] = transcriptLines(linesOf(prev, channel), incoming);
    if (lines.length === 0) continue;
    next.set(channel, mergeLiveBatch(linesOf(next, channel), lines));
    isChanged = true;
  }
  return isChanged ? next : prev;
}

export function withHistory(live: ChannelMessage[], history: ChannelMessage[]): ChannelMessage[] {
  const seen: Set<number | undefined> = new Set(live.map((line) => line.id).filter(Boolean));
  return [...history.filter((line) => !seen.has(line.id)), ...live];
}

type Subagents = {
  steps: Map<string, TraceMessage[]>;
  results: Map<string, TraceMessage>;
  tasks: Map<string, TraceMessage>;
  top: ChannelMessage[];
  activity: Activity;
};
type SubagentIndex = Pick<Subagents, "steps" | "results" | "tasks"> & {
  calls: Map<string, string>;
};

function addStep(steps: Map<string, TraceMessage[]>, parent: string, step: TraceMessage): void {
  const list: TraceMessage[] | undefined = steps.get(parent);
  if (list) list.push(step);
  else steps.set(parent, [step]);
}

const answersAgent = (message: TraceMessage, calls: ReadonlyMap<string, string>): boolean =>
  message.kind === "tool_result" && !!message.call && calls.has(message.call);

function indexTrace(index: SubagentIndex, message: TraceMessage): void {
  const { call } = message;
  if (message.kind === "tool_use" && message.tool === "Agent" && call)
    index.calls.set(call, agentName(message));
  if (message.parent) {
    if (message.kind !== "delta") addStep(index.steps, message.parent, message);
  } else if (answersAgent(message, index.calls) && call) index.results.set(call, message);
  else if (message.kind === "task" && call) index.tasks.set(call, message);
}

function activityOf({ calls, tasks, results }: SubagentIndex): Activity {
  const activity: Activity = {};
  for (const [call, name] of calls) {
    if (!subagentDone(tasks.get(call), results.get(call))) activity[name] = "running";
    else if (activity[name] !== "running") activity[name] = "done";
  }
  return activity;
}

export function subagents(shown: readonly ChannelMessage[]): Subagents {
  const index: SubagentIndex = {
    steps: new Map(),
    results: new Map(),
    tasks: new Map(),
    calls: new Map(),
  };
  for (const message of shown) if (message.type === "trace") indexTrace(index, message);
  const top: ChannelMessage[] = shown.filter(
    (message) =>
      message.type !== "trace" ||
      !(message.parent || message.kind === "task" || answersAgent(message, index.calls)),
  );
  const { steps, results, tasks } = index;
  return { steps, results, tasks, top, activity: activityOf(index) };
}

export function openStepOf(steps: readonly TraceMessage[]): TraceMessage | undefined {
  const answered: Set<string> = new Set(
    steps.flatMap((step) => (step.kind === "tool_result" && step.call ? [step.call] : [])),
  );
  return steps.findLast(
    (step) => step.kind === "tool_use" && !(step.call && answered.has(step.call)),
  );
}

export async function loadHistory(
  loaded: Set<string>,
  channel: string,
  get: typeof fetch,
): Promise<ChannelMessage[]> {
  if (loaded.has(channel)) return [];
  loaded.add(channel);
  const reply: Awaited<ReturnType<typeof request<ChannelMessage[]>>> = await request<
    ChannelMessage[]
  >(`/api/log?channel=${encodeURIComponent(channel)}`, undefined, get);
  if (reply.ok) return reply.body;
  loaded.delete(channel);
  return [];
}

export type BellItem = {
  id: number;
  channel: string;
  text: string;
  at: number;
  watchdog?: WatchSeverity;
};
export const isBellItem = (message: ChannelMessage): message is ChannelMessage & BellItem =>
  message.type === "notify" &&
  (FEEDS.includes(message.channel) || message.watchdog === "blocker") &&
  !!message.at &&
  message.id !== undefined;

type BellLine = ChannelMessage & BellItem;

const bellLinesByList: WeakMap<readonly ChannelMessage[], BellLine[]> = new WeakMap();

function bellLinesOf(lines: readonly ChannelMessage[]): BellLine[] {
  let found: BellLine[] | undefined = bellLinesByList.get(lines);
  if (!found) {
    found = lines.filter(isBellItem);
    bellLinesByList.set(lines, found);
  }
  return found;
}

export const bellNotes = (channels: ChannelLines): BellLine[] =>
  [...channels.values()].flatMap(bellLinesOf).sort((first, second) => first.at - second.at);

export type RunGroup = {
  type: "run";
  key: string;
  fid: string;
  role: string;
  rows: TraceMessage[];
  rowId: number;
  live: boolean;
  done: boolean;
};
const UNLISTED_KINDS: Record<string, true> = { delta: true, rate_limit: true, task: true };

const hasResult = (run: RunGroup): boolean => run.rows.some((line) => line.kind === "result");

export const runLive = (run: RunGroup, feature: FeatureSummary | undefined): boolean =>
  !hasResult(run) && !!feature && !feature.waiting && !isFeatureEnded(feature.state);

export const runDone = (run: RunGroup, feature: FeatureSummary | undefined): boolean =>
  !hasResult(run) && !!feature && (!!feature.waiting || feature.state === "deployed");

function groupRuns(rows: readonly TraceMessage[]): RunGroup[] {
  const open: Map<string, RunGroup> = new Map<string, RunGroup>();
  const runs: RunGroup[] = [];
  for (const message of rows) {
    if (UNLISTED_KINDS[message.kind]) continue;
    const task: string = message.task ? `/${message.task}` : "";
    const key: string = `${message.channel}/${message.role}${task}`;
    let run: RunGroup | undefined = open.get(key);
    if (!run) {
      run = {
        type: "run",
        key: `${key}#${message.id ?? runs.length}`,
        fid: message.channel,
        role: message.role,
        rows: [],
        rowId: message.id ?? Number.POSITIVE_INFINITY,
        live: false,
        done: false,
      };
      open.set(key, run);
      runs.push(run);
    }
    run.rows.push(message);
    if (message.kind === "result") open.delete(key);
  }
  return runs;
}

function featureRuns(
  rows: readonly TraceMessage[],
  features: readonly FeatureSummary[],
): RunGroup[] {
  const runs: RunGroup[] = groupRuns(rows);
  for (const run of runs) {
    const feature: FeatureSummary | undefined = features.find((item) => item.id === run.fid);
    run.live = runLive(run, feature);
    run.done = runDone(run, feature);
  }
  return runs;
}

export const ownedFeatures = (features: readonly FeatureSummary[], chat: string): string[] =>
  features.filter((feature) => feature.chat === chat).map((feature) => feature.id);

export const PENDING_HEAD: string = "Memory (kept if you approve):";

export type Item = ChannelMessage | RunGroup;
export interface TranscriptView {
  items: Item[];
  gateTexts: Set<string>;
  steps: Map<string, TraceMessage[]>;
  results: Map<string, TraceMessage>;
  tasks: Map<string, TraceMessage>;
  activity: Activity;
  turnCalls: TraceMessage[];
  turnResult: TraceMessage | undefined;
  leadBusy: boolean;
}

type FeatureLines = { featureTraces: TraceMessage[]; asks: SlipMessage[] };

function splitFeatureLines(lines: readonly ChannelMessage[]): FeatureLines {
  const split: FeatureLines = { featureTraces: [], asks: [] };
  for (const message of lines) {
    if (message.type === "trace") split.featureTraces.push(message);
    else if (message.type === "ask") split.asks.push(message);
  }
  return split;
}

type Slotted = { from: number; item: Item };

const itemRow = (item: Item): number => (item.type === "run" ? item.rowId : (item.id ?? -1));

function slotIn(
  top: readonly ChannelMessage[],
  extras: readonly (RunGroup | SlipMessage)[],
): Item[] {
  const pending: Slotted[] = extras
    .map(
      (item): Slotted => ({
        from: item.type === "run" ? item.rowId : (item.id ?? Number.POSITIVE_INFINITY),
        item,
      }),
    )
    .sort((left, right) => (left.from === right.from ? 0 : left.from - right.from));
  const items: Item[] = [];
  let next: number = 0;
  for (const line of top) {
    while (next < pending.length && pending[next].from < itemRow(line))
      items.push(pending[next++].item);
    items.push(line);
  }
  for (const { item } of pending.slice(next)) items.push(item);
  return items;
}

type Turn = Pick<TranscriptView, "turnCalls" | "turnResult">;

function currentTurn(shown: readonly ChannelMessage[]): Turn {
  const turn: ChannelMessage[] = shown.slice(
    shown.findLastIndex((message) => message.type === "human") + 1,
  );
  return {
    turnCalls: turn.filter(
      (message): message is TraceMessage =>
        message.type === "trace" &&
        message.kind === "tool_use" &&
        message.tool === "Agent" &&
        !!message.call &&
        !message.parent,
    ),
    turnResult: turn.findLast(
      (message): message is TraceMessage =>
        message.type === "trace" && message.kind === "result" && !message.parent,
    ),
  };
}

function isLeadBusy(shown: readonly ChannelMessage[], activity: Activity): boolean {
  const last: ChannelMessage | undefined = shown.findLast((message) => message.type === "trace");
  const isStreaming: boolean =
    last?.type === "trace" && last.role === DEVELOPER && last.kind === "delta";
  return isStreaming || Object.values(activity).includes("running");
}

export type TranscriptSource = {
  shown: readonly ChannelMessage[];
  featureLines: readonly ChannelMessage[];
  features: readonly FeatureSummary[];
};

export function readTranscriptView({
  shown,
  featureLines,
  features,
}: TranscriptSource): TranscriptView {
  const { featureTraces, asks } = splitFeatureLines(featureLines);
  const { steps, results, tasks, top, activity } = subagents(shown);
  const runs: RunGroup[] = featureRuns(featureTraces, features);
  const gateTexts: Set<string> = new Set(
    asks.map((slip) => slip.text.split(`\n\n${PENDING_HEAD}`)[0]),
  );
  return {
    items: slotIn(top, [...runs, ...asks]),
    gateTexts,
    steps,
    results,
    tasks,
    activity,
    ...currentTurn(shown),
    leadBusy: isLeadBusy(shown, activity),
  };
}

export type BellTab = "need" | "info" | "done";
export type BellOpen =
  | { kind: "slip"; id: string; chat: string | null }
  | { kind: "chat"; chat: string | null; ack?: string }
  | { kind: "connections" };
export type BellRow = {
  key: string;
  head: string;
  sub: string;
  when: number | string;
  fresh: boolean;
  open: BellOpen;
};
const BELL_SHOWN: number = 8;
const ACKED_MAX: number = 100;

export function readAcked(raw: string | null): string[] {
  const saved: unknown = parsedJson(raw ?? "[]");
  return Array.isArray(saved)
    ? saved.filter((id): id is string => typeof id === "string").slice(-ACKED_MAX)
    : [];
}

export const withAcked = (acked: readonly string[], id: string): string[] =>
  [...acked.filter((other) => other !== id), id].slice(-ACKED_MAX);

type BellSource = {
  features: readonly FeatureSummary[];
  slips: readonly SlipMessage[];
  notes: readonly BellItem[];
  connections: Connections | null;
  seen: number;
  acked: readonly string[];
};

function slipRow(slip: SlipMessage, features: readonly FeatureSummary[]): BellRow {
  const feature: FeatureSummary | undefined = features.find((item) => item.id === slip.channel);
  const tool: ReturnType<typeof toolOf> = toolOf(slip);
  const id: string = slipId(slip);
  const row: Pick<BellRow, "key" | "head" | "fresh"> = {
    key: id,
    head: slipTitle(slip),
    fresh: true,
  };
  const openHere: BellOpen = { kind: "slip", id, chat: slip.channel };
  if (tool) return { ...row, sub: oneLine(tool.detail).line, when: "tool", open: openHere };
  if (slip.kind === "change")
    return { ...row, sub: slip.text.split("\n")[0], when: "change", open: openHere };
  return {
    ...row,
    sub: [feature?.title, slip.channel, slip.taskId].filter(Boolean).join(" · "),
    when: "gate",
    open: { kind: "slip", id, chat: feature?.chat ?? null },
  };
}

const featureName = (feature: FeatureSummary): string =>
  [feature.title, feature.id].filter(Boolean).join(" · ");

const stoppedRow = (feature: FeatureSummary, fresh: boolean): BellRow => ({
  key: feature.id,
  head: `Stopped: ${feature.stopReason}`,
  sub: featureName(feature),
  when: "stopped",
  fresh,
  open: { kind: "chat", chat: feature.chat, ack: feature.id },
});

function noteRow(note: BellItem, fresh: boolean): BellRow {
  const [head, sub = ""] = note.text.split("\n");
  return {
    key: `n${note.id}`,
    head,
    sub: sub.replace(/^[•\s]+/, ""),
    when: note.at,
    fresh,
    open: { kind: "chat", chat: note.channel },
  };
}

const blockerRow = (note: BellItem, fresh: boolean): BellRow => ({
  key: `w${note.id}`,
  head: "Watchdog: blocker",
  sub: note.text,
  when: note.at,
  fresh,
  open: { kind: "chat", chat: note.channel, ack: `w${note.id}` },
});

const requestRows = (connections: Connections | null): BellRow[] =>
  Object.values(connections ?? {}).flatMap((status) =>
    status.requests.map(
      (waiting): BellRow => ({
        key: `r:${status.app}:${waiting.id}`,
        head: `${waiting.name} wants to chat on ${status.label}`,
        sub: waiting.text,
        when: waiting.at,
        fresh: true,
        open: { kind: "connections" },
      }),
    ),
  );

const deployedRow = (feature: FeatureSummary): BellRow => ({
  key: feature.id,
  head: `Deployed: ${feature.title}`,
  sub: `feature ${feature.id} · ${money(feature.costUsd, 2)}`,
  when: "done",
  fresh: false,
  open: { kind: "chat", chat: feature.chat },
});

export function bellRows(source: BellSource): Record<BellTab, BellRow[]> {
  const { features, acked, seen } = source;
  const halted: FeatureSummary[] = features.filter((feature) => feature.state === "halted");
  const blockers: BellItem[] = source.notes.filter((note) => note.watchdog === "blocker");
  const feeds: BellItem[] = source.notes.filter((note) => note.watchdog !== "blocker");
  const isAcked = (key: string): boolean => acked.includes(key);
  return {
    need: [
      ...source.slips.map((slip) => slipRow(slip, features)),
      ...requestRows(source.connections),
      ...halted.filter((item) => !isAcked(item.id)).map((item) => stoppedRow(item, true)),
      ...blockers.filter((note) => !isAcked(`w${note.id}`)).map((note) => blockerRow(note, true)),
    ],
    info: feeds
      .filter((note) => note.at > seen)
      .reverse()
      .map((note) => noteRow(note, true)),
    done: [
      ...feeds
        .filter((note) => note.at <= seen)
        .slice(-BELL_SHOWN)
        .reverse()
        .map((note) => noteRow(note, false)),
      ...halted.filter((item) => isAcked(item.id)).map((item) => stoppedRow(item, false)),
      ...blockers.filter((note) => isAcked(`w${note.id}`)).map((note) => blockerRow(note, false)),
      ...features
        .filter((feature) => feature.state === "deployed")
        .slice(-BELL_SHOWN)
        .reverse()
        .map(deployedRow),
    ],
  };
}

export function turnRunning(items: readonly Item[]): boolean {
  const lastHuman: number = items.findLastIndex((item) => item.type === "human");
  if (lastHuman < 0) return false;
  let hasTrace: boolean = false;
  for (const item of items.slice(lastHuman + 1)) {
    if (item.type !== "trace" || item.kind === "rate_limit") continue;
    if (item.kind === "result") return false;
    hasTrace = true;
  }
  return hasTrace;
}

export function diffStat(text: string): { file: string; add: number; del: number } {
  let file: string = "";
  let added: number = 0;
  let removed: number = 0;
  for (const line of text.split("\n")) {
    if (line.startsWith("+++")) file = line.slice(3).trim().replace(/^b\//, "");
    else if (line.startsWith("---")) file ||= line.slice(3).trim().replace(/^a\//, "");
    else if (line.startsWith("+")) added++;
    else if (line.startsWith("-")) removed++;
  }
  return { file: file === "/dev/null" ? "" : file, add: added, del: removed };
}
