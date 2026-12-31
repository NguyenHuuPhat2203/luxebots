import type { FeatureSummary, JobMsg, JobView, RunState } from "../../src/core/wire.ts";
import { formatDuration, relPath, resultFacts } from "./blocks.ts";
import { DEVELOPER } from "./chat_list.ts";
import { minutesSeconds } from "./dock.ts";
import { isFeatureWorking } from "./feature_stage.ts";
import {
  agentInput,
  agentName,
  type TranscriptView,
  type Item,
  ownedFeatures,
  type RunGroup,
  subagentState,
} from "./feed.ts";
import { count, tokens, truncate } from "./format.ts";
import type { TraceMessage } from "./types.ts";

export type JobKind = "lead" | "agent" | "bash" | "flow" | "check";

export interface JobRow {
  key: string;
  kind: JobKind;
  name: string;
  label: string;
  status: RunState;
  started?: number;
  ended?: number;
  durationMs?: number;
  view?: JobView;
  tool?: { name: string; target: string; startedAt?: number };
  stats?: { tools?: number; requests?: number; tokens?: number; context?: number };
  row?: number;
  act?: { channel: string; id: string };
}

export const SHOW_DONE: number = 60;
const MAX_ROWS: number = 8;
const CHECK_KEPT_SECONDS: number = 5 * SHOW_DONE;
const MAX_LABEL_CHARS: number = 70;
const MAX_SHELL_NAME_CHARS: number = 50;

const ENDS: Record<string, RunState> = {
  completed: "done",
  failed: "failed",
  killed: "stopped",
  stopped: "stopped",
};
const endOf = (status?: string): RunState | undefined =>
  status !== undefined && Object.hasOwn(ENDS, status) ? ENDS[status] : undefined;

const firstLine = (text: string): string => text.split("\n")[0];
const toolUses = (rows: readonly TraceMessage[] | undefined): TraceMessage[] | undefined =>
  rows?.filter((row) => row.kind === "tool_use");

const stepRow = (trace: TraceMessage): JobRow["tool"] => ({
  name: trace.tool ?? "",
  target: truncate(firstLine(trace.text), MAX_LABEL_CHARS),
  startedAt: trace.at,
});

const after = (from: number | undefined, ms: number | undefined): number | undefined =>
  from !== undefined && ms !== undefined ? from + ms / 1000 : undefined;

export interface JobSource {
  view: Pick<TranscriptView, "items" | "steps" | "tasks" | "results" | "turnResult">;
  features: readonly FeatureSummary[];
  checks: readonly JobMsg[];
  chat: string;
  developer?: string;
  turnRuns: boolean;
}

type Counts = NonNullable<JobRow["stats"]>;
type CountKey = "toolUses" | "totalTokens" | "requests" | "contextTokens";
type Traces = { task?: TraceMessage; result?: TraceMessage; steps?: readonly TraceMessage[] };

const counts = ({ task, result, steps }: Traces): Counts => {
  const numberOf = (key: CountKey): number | undefined =>
    resultFacts(result)[key] ?? resultFacts(task)[key];
  return {
    tools: numberOf("toolUses") ?? toolUses(steps)?.length,
    requests: numberOf("requests"),
    tokens: numberOf("totalTokens"),
    context: numberOf("contextTokens"),
  };
};

const resultStats = (result: TraceMessage | undefined, tools: number | undefined): Counts => ({
  tools,
  tokens: resultFacts(result).tokens,
  context: resultFacts(result).contextTokens,
});

function flowStatus(running: boolean, failed: boolean): RunState {
  if (running) return "running";
  return failed ? "failed" : "done";
}

function flowRow(run: RunGroup, features: readonly FeatureSummary[]): JobRow | undefined {
  const feature: FeatureSummary | undefined = features.find((item) => item.id === run.fid);
  const last: TraceMessage | undefined = run.rows.at(-1);
  const result: TraceMessage | undefined = last?.kind === "result" ? last : undefined;
  const running: boolean =
    !!feature && !feature.waiting && isFeatureWorking(feature.state) && !!last && !result;
  if (!running && !result) return undefined;
  const started: number | undefined = run.rows.find((row) => row.at)?.at;
  const durationMs: number | undefined = resultFacts(result).durationMs;
  const uses: TraceMessage[] | undefined = toolUses(run.rows);
  return {
    key: run.key,
    kind: "flow",
    name: run.role,
    label: feature?.title || run.fid,
    status: flowStatus(running, !!resultFacts(result).isError),
    started,
    ended: result?.at ?? after(started, durationMs),
    durationMs,
    tool: running ? stepRow(uses?.at(-1) ?? run.rows[0]) : undefined,
    stats: resultStats(result, uses?.length),
    row: Number.isFinite(run.rowId) ? run.rowId : undefined,
    act: { channel: run.fid, id: run.rows.find((row) => row.task)?.task ?? run.role },
  };
}

type AgentCall = { use: TraceMessage; call: string; live: boolean };

function agentStatus(call: AgentCall, task?: TraceMessage, result?: TraceMessage): RunState {
  if (subagentState(task, result) === "running") return call.live ? "running" : "stopped";
  const word: RunState | undefined = endOf(resultFacts(task).status);
  if (word && word !== "done") return word;
  return resultFacts(result).isError ? "failed" : "done";
}

function agentEnd(
  use: TraceMessage,
  task?: TraceMessage,
  result?: TraceMessage,
): number | undefined {
  const word: RunState | undefined = endOf(resultFacts(task).status);
  const isClosed: boolean = word !== undefined || (!!result && resultFacts(result).async !== true);
  if (!isClosed) return undefined;
  return (word ? task?.at : result?.at) ?? after(use.at, resultFacts(result).durationMs);
}

function agentTool(task?: TraceMessage, steps?: readonly TraceMessage[]): JobRow["tool"] {
  const last: TraceMessage | undefined = toolUses(steps)?.at(-1);
  if (last) return stepRow(last);
  return {
    name: resultFacts(task).lastTool ?? "",
    target: truncate(task?.text ?? "", MAX_LABEL_CHARS),
  };
}

function agentRow(call: AgentCall, source: JobSource): JobRow {
  const { tasks, results, steps } = source.view;
  const task: TraceMessage | undefined = tasks.get(call.call);
  const result: TraceMessage | undefined = results.get(call.call);
  const own: TraceMessage[] | undefined = steps.get(call.call);
  const status: RunState = agentStatus(call, task, result);
  const taskId: string | undefined = resultFacts(task).taskId as string | undefined;
  return {
    key: call.call,
    kind: "agent",
    name: agentName(call.use),
    label: truncate(agentInput(call.use).description ?? "", MAX_LABEL_CHARS),
    status,
    started: call.use.at,
    ended: agentEnd(call.use, task, result),
    tool: status === "running" ? agentTool(task, own) : undefined,
    stats: counts({ task, result, steps: own }),
    row: call.use.id,
    act: taskId ? { channel: source.chat, id: taskId } : undefined,
  };
}

type TopCall = { index: number; use: TraceMessage };
type Scan = {
  rows: JobRow[];
  agentCalls: Set<string>;
  topCalls: Map<string, TopCall>;
};

function scanItem(scan: Scan, item: Item, index: number, context: ScanContext): void {
  const { source, turnFrom } = context;
  if (item.type === "run") {
    const row: JobRow | undefined = flowRow(item, source.features);
    if (row) scan.rows.push(row);
    return;
  }
  if (item.type !== "trace" || item.parent || item.kind !== "tool_use") return;
  if (item.call) scan.topCalls.set(item.call, { index, use: item });
  if (item.tool !== "Agent" || !item.call) return;
  scan.agentCalls.add(item.call);
  const live: boolean = index >= turnFrom && source.turnRuns;
  scan.rows.push(agentRow({ use: item, call: item.call, live }, source));
}

type ScanContext = { source: JobSource; turnFrom: number };

function nestedAgentCalls(steps: JobSource["view"]["steps"]): Set<string> {
  const calls: Set<string> = new Set();
  for (const rows of steps.values())
    for (const row of rows) if (row.tool === "Agent" && row.call) calls.add(row.call);
  return calls;
}

const isShellTask = (task: TraceMessage, call: string, agentCalls: Set<string>): boolean => {
  const taskType: string | undefined = resultFacts(task).taskType as string | undefined;
  return taskType === undefined ? !agentCalls.has(call) : taskType === "local_bash";
};

function shellName(task: TraceMessage, use: TraceMessage | undefined): string {
  const input: Record<string, unknown> = (use?.input ?? {}) as Record<string, unknown>;
  const said: string = String(
    input.description || input.command || task.text || use?.tool || "shell",
  );
  return truncate(firstLine(said), MAX_SHELL_NAME_CHARS);
}

function shellRow(call: string, task: TraceMessage, scan: Scan, context: ScanContext): JobRow {
  const top: TopCall | undefined = scan.topCalls.get(call);
  const word: RunState | undefined = endOf(resultFacts(task).status);
  const isLive: boolean = !!top && top.index >= context.turnFrom && context.source.turnRuns;
  return {
    key: call,
    kind: "bash",
    name: shellName(task, top?.use),
    label: "",
    status: word ?? (isLive ? "running" : "stopped"),
    started: top?.use.at,
    ended: word ? task.at : undefined,
    row: top?.use.id,
  };
}

const checkRow = (job: JobMsg): JobRow => ({
  key: `check:${job.channel}/${job.job}`,
  kind: "check",
  name: job.label,
  label: "",
  status: job.status === "cancelled" ? "stopped" : job.status,
  started: job.started,
  ended: job.ended,
  view: job.view ?? undefined,
});

function chatChecks({ checks, features, chat }: JobSource): JobRow[] {
  const owned: string[] = ownedFeatures(features, chat);
  return checks.filter((job) => job.channel === chat || owned.includes(job.channel)).map(checkRow);
}

export function jobRows(source: JobSource): JobRow[] {
  const { items, steps, tasks, turnResult } = source.view;
  const turnFrom: number = items.findLastIndex((item) => item.type === "human" && !item.told);
  const context: ScanContext = { source, turnFrom };
  const scan: Scan = { rows: [], agentCalls: nestedAgentCalls(steps), topCalls: new Map() };
  for (const [index, item] of items.entries()) scanItem(scan, item, index, context);
  for (const [call, task] of tasks)
    if (isShellTask(task, call, scan.agentCalls))
      scan.rows.push(shellRow(call, task, scan, context));
  scan.rows.push(...chatChecks(source));
  const lead: JobRow | undefined = leadRow(context, turnResult);
  if (lead) scan.rows.push(lead);
  return scan.rows;
}

function leadStatus(turnRuns: boolean, result: TraceMessage | undefined): RunState {
  if (turnRuns) return "running";
  if (!result) return "stopped";
  return resultFacts(result).isError ? "failed" : "done";
}

type HumanLine = Extract<Item, { type: "human" }>;

function typedLine(items: readonly Item[], turnFrom: number): HumanLine | undefined {
  const human: Item | undefined = turnFrom >= 0 ? items[turnFrom] : undefined;
  return human?.type === "human" ? human : undefined;
}

const leadName = (role: string, developer: string): string =>
  role === DEVELOPER ? developer : role;

function leadRow(context: ScanContext, result: TraceMessage | undefined): JobRow | undefined {
  const { source, turnFrom } = context;
  const turn: TraceMessage[] = source.view.items
    .slice(turnFrom + 1)
    .filter((item): item is TraceMessage => item.type === "trace" && item.kind !== "rate_limit");
  if (!turn.length && !source.turnRuns) return undefined;
  const typed: HumanLine | undefined = typedLine(source.view.items, turnFrom);
  const ran: TraceMessage[] | undefined = toolUses(turn);
  const started: number | undefined = typed?.at ?? turn[0]?.at;
  const durationMs: number | undefined = resultFacts(result).durationMs;
  const lastRun: TraceMessage | undefined = source.turnRuns ? ran?.at(-1) : undefined;
  return {
    key: "lead",
    kind: "lead",
    name: leadName(turn.at(-1)?.role ?? DEVELOPER, source.developer ?? DEVELOPER),
    label: truncate(firstLine(typed?.text ?? ""), MAX_LABEL_CHARS),
    status: leadStatus(source.turnRuns, result),
    started,
    ended: source.turnRuns ? undefined : (result?.at ?? after(started, durationMs)),
    durationMs,
    tool: lastRun ? stepRow(lastRun) : undefined,
    row: typed?.id,
    stats: resultStats(result, ran?.length),
  };
}

function runningFirst(first: JobRow, second: JobRow): number {
  const isFirstRunning: boolean = first.status === "running";
  if (isFirstRunning !== (second.status === "running")) return isFirstRunning ? -1 : 1;
  if (isFirstRunning) return (first.started ?? 0) - (second.started ?? 0);
  return (second.ended ?? second.started ?? 0) - (first.ended ?? first.started ?? 0);
}

export function order(rows: readonly JobRow[]): JobRow[] {
  return rows.toSorted(runningFirst);
}

export const panelJobs = (rows: readonly JobRow[], now: number): JobRow[] =>
  order(
    rows.filter(
      (row) =>
        row.kind !== "lead" &&
        (row.status === "running" || (row.ended !== undefined && now - row.ended <= SHOW_DONE)),
    ),
  );

export const agentsOf = (rows: readonly JobRow[]): JobRow[] =>
  order(rows.filter((row) => row.kind === "lead" || row.kind === "agent" || row.kind === "flow"));

const SUMMARY_STATES: readonly RunState[] = ["running", "done", "failed", "stopped"];

export function summary(rows: readonly JobRow[]): string {
  return SUMMARY_STATES.flatMap((state) => {
    const amount: number = rows.filter((row) => row.status === state).length;
    return amount ? [`${amount} ${state}`] : [];
  }).join(" - ");
}

export const capRows = (
  rows: readonly JobRow[],
  max: number = MAX_ROWS,
): { shown: JobRow[]; more: number } => ({
  shown: rows.slice(0, max),
  more: Math.max(0, rows.length - max),
});

export function elapsed(row: JobRow, now: number): string {
  if (row.status !== "running" && row.durationMs !== undefined)
    return formatDuration(row.durationMs);
  if (row.started === undefined) return "";
  if (row.status === "running") return minutesSeconds(now - row.started);
  return row.ended === undefined ? "" : formatDuration(Math.max(0, row.ended - row.started) * 1000);
}

const toolsText = (row: JobRow): string =>
  row.stats?.tools === undefined ? "" : count(row.stats.tools, "tool");

export function rowText(row: JobRow, now: number): { head: string; time: string } {
  const time: string = elapsed(row, now);
  if (row.status !== "running") return { head: `${row.name} ${row.status}`, time };
  const what: string = row.label ? `${row.name}: ${row.label}` : row.name;
  const parts: (string | undefined)[] = [
    `[${row.kind}] ${what}`,
    row.kind === "agent" || row.kind === "flow" ? toolsText(row) : "",
    row.view?.glance,
  ];
  return { head: parts.filter(Boolean).join(" - "), time };
}

export function stepText(tool: JobRow["tool"], now?: number, root = ""): string {
  if (!tool || (!tool.name && !tool.target)) return "";
  const target: string = tool.target && relPath(tool.target, root);
  const what: string = tool.name && target ? `${tool.name}: ${target}` : tool.name || target;
  if (tool.startedAt === undefined || now === undefined) return what;
  return `${what} - ${formatDuration(Math.max(0, now - tool.startedAt) * 1000)}`;
}

export type Act = "stop" | "steer" | "revive";

export function actsOn(row: JobRow): Act[] {
  if (!row.act) return [];
  if (row.kind === "flow") return row.status === "running" ? ["stop"] : [];
  if (row.kind !== "agent") return [];
  return row.status === "running" ? ["steer", "stop"] : ["revive"];
}

type AgentCells = {
  status: RunState;
  name: string;
  kind: JobKind;
  doing: string;
  tools: string;
  requests: string;
  tokens: string;
  context: string;
  time: string;
};

const cellText = (
  value: number | undefined,
  format: (amount: number) => string = String,
): string => (value === undefined ? "" : format(value));

export function agentCells(row: JobRow, now: number, root = ""): AgentCells {
  const stats: JobRow["stats"] = row.stats;
  const doing: string = row.status === "running" ? stepText(row.tool, undefined, root) : "";
  return {
    status: row.status,
    name: row.name,
    kind: row.kind,
    doing: doing || row.label,
    tools: cellText(stats?.tools),
    requests: cellText(stats?.requests),
    tokens: cellText(stats?.tokens, tokens),
    context: cellText(stats?.context, tokens),
    time: elapsed(row, now),
  };
}

export type JobsByKey = Record<string, JobMsg>;
const keyOf = (job: JobMsg): string => `${job.channel}/${job.job}`;

export function applyJob(prev: JobsByKey, message: JobMsg, now: number): JobsByKey {
  const next: JobsByKey = {};
  for (const [key, job] of Object.entries(prev))
    if (job.ended === undefined || now - job.ended <= CHECK_KEPT_SECONDS) next[key] = job;
  next[keyOf(message)] = message;
  return next;
}

const byKey = (list: readonly JobMsg[]): JobsByKey =>
  Object.fromEntries(list.map((job) => [keyOf(job), job]));

export const seedJobs = (prev: JobsByKey, list: readonly JobMsg[]): JobsByKey => ({
  ...byKey(list),
  ...prev,
});

export const replaceJobs: (list: readonly JobMsg[]) => JobsByKey = byKey;
