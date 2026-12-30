// What the jobs panel and the Agents table are made of: pure, no React and no DOM, so node checks it
// (tests/ui/jobs.test.ts). `jobRows` reads every job of the open chat off its lines and the live `job` messages; `jobs`
// is what the panel shows of them at a time, `agentsOf` what the Agents table lists, and the rest is how a row reads.
import type { FeatureSummary, JobMsg, JobView } from "../../src/core/wire.ts";
import { formatDuration, traceInput, relPath } from "./blocks.ts";
import { tokens } from "./format.ts";
import { clock } from "./dock.ts";
import { agentInput, agentName, type ChatView, ownedFeatures, subagentState } from "./feed.ts";
import type { RunState, TraceMessage } from "./types.ts";

/** `lead`: the chat's own developer (the Agents table only); `agent`: a subagent of the chat; `bash`: a shell in the
 *  background; `flow`: an agent of a feature the chat owns; `check`: a check the harness runs. */
export type JobKind = "lead" | "agent" | "bash" | "flow" | "check";

/** One job. Times are unix s (`started` unknown when the line carried no `at`); `row` is the `data-row` of its card in
 *  the transcript; `view` is what a check's output says; `tool` the step an agent is at. */
export interface JobRow {
  key: string;
  kind: JobKind;
  name: string;
  label: string;
  status: RunState;
  started?: number;
  ended?: number;
  /** how long it says it worked (ms): the stream's times are whole seconds, and an agent's first line comes late */
  ms?: number;
  view?: JobView;
  tool?: { name: string; target: string; at?: number };
  stats?: { tools?: number; requests?: number; tokens?: number; context?: number };
  row?: number;
  /** what `POST /api/agents/*` is told to act on this row (a chat's subagent, a feature's run); none: nothing to do to it */
  act?: { channel: string; id: string };
}

/** A finished job stays on the panel this long (s). */
export const SHOW_DONE = 60;
/** The panel's rows; the rest are counted (`… N more`). */
const MAX_ROWS = 8;

/** The states of a feature in which an agent works (the others wait for a gate, or are over). */
const WORKING: Record<string, true> = {
  spec_drafting: true,
  planning: true,
  executing: true,
  staging: true,
  qa: true,
  security: true,
  deploying: true,
};

/** How a task's last word ends a job; anything else (`running`, `pending`) does not. */
const ENDS: Record<string, RunState> = {
  completed: "done",
  failed: "failed",
  killed: "stopped",
  stopped: "stopped",
};
const endOf = (status?: string): RunState | undefined =>
  status !== undefined && Object.hasOwn(ENDS, status) ? ENDS[status] : undefined;

const clip = (s: string, n = 70) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const firstLine = (s: string) => s.split("\n")[0];
const uses = (rows: readonly TraceMessage[] | undefined) =>
  rows?.filter((r) => r.kind === "tool_use");

/** The step a trace line is, for the `'- Tool: target` line under a running agent. */
const stepRow = (t: TraceMessage): JobRow["tool"] => ({
  name: t.tool ?? "",
  target: clip(firstLine(t.text)),
  at: t.at,
});

export interface JobSource {
  view: Pick<ChatView, "items" | "steps" | "tasks" | "results" | "turnResult">;
  features: readonly FeatureSummary[];
  /** the live `job` messages of the whole server; the ones of this chat and its features are the chat's */
  checks: readonly JobMsg[];
  chat: string;
  /** the chat's turn runs (a subagent with no end line is not running once it is over, or when a Stop cut it short) */
  turnRuns: boolean;
}

type Counts = NonNullable<JobRow["stats"]>;
const counts = (
  task?: TraceMessage,
  result?: TraceMessage,
  steps?: readonly TraceMessage[],
): Counts => {
  const n = (k: "toolUses" | "totalTokens" | "requests" | "contextTokens") =>
    traceInput(result)[k] ?? traceInput(task)[k];
  return {
    tools: n("toolUses") ?? uses(steps)?.length,
    requests: n("requests"),
    tokens: n("totalTokens"),
    context: n("contextTokens"),
  };
};

/** Every job of the chat, the ones over too (the panel hides those after a minute, the Agents table keeps them):
 *  - its subagents: each `Agent` call of its lines;
 *  - its shells in the background: a `task` line whose call is no `Agent` call;
 *  - the runs of its features, working or done;
 *  - the checks the harness runs for the chat or its features;
 *  - the chat's own developer (`lead`), from its last turn.
 *  A subagent or shell belongs to the chat's turn (it started after the last line the human typed, not one steered in):
 *  once the turn is over, or it is an earlier turn's, one with no end line is not running (a Stop cut it short). */
export function jobRows(p: JobSource): JobRow[] {
  const { items, steps, tasks, results, turnResult } = p.view;
  const out: JobRow[] = [];
  const turnFrom = items.findLastIndex((m) => !("rows" in m) && m.type === "human" && !m.told);
  const calls = new Set<string>(); // every Agent call, a nested one too: its task line is no shell
  for (const rows of steps.values())
    for (const r of rows) if (r.tool === "Agent" && r.call) calls.add(r.call);
  const at = new Map<string, { i: number; use: TraceMessage }>();
  for (const [i, m] of items.entries()) {
    if ("rows" in m) {
      const f = p.features.find((f) => f.id === m.fid);
      const last = m.rows.at(-1);
      const running = !!f && !f.waiting && !!WORKING[f.state] && !!last && last.kind !== "result";
      if (!running && last?.kind !== "result") continue;
      const result = last?.kind === "result" ? last : undefined;
      const started = m.rows.find((r) => r.at)?.at;
      const failed = traceInput(result).isError;
      out.push({
        key: m.key,
        kind: "flow",
        name: m.role,
        label: f?.title || m.fid,
        status: running ? "running" : failed ? "failed" : "done",
        started,
        ended: result?.at ?? after(started, traceInput(result).durationMs),
        ms: traceInput(result).durationMs,
        tool: running ? stepRow(uses(m.rows)?.at(-1) ?? m.rows[0]) : undefined,
        stats: {
          tools: uses(m.rows)?.length,
          tokens: traceInput(result).tokens,
          context: traceInput(result).contextTokens,
        },
        row: Number.isFinite(m.at) ? m.at : undefined,
        act: { channel: m.fid, id: m.rows.find((r) => r.task)?.task ?? m.role },
      });
      continue;
    }
    if (m.type !== "trace" || m.parent || m.kind !== "tool_use") continue;
    if (m.call) at.set(m.call, { i, use: m });
    if (m.tool !== "Agent" || !m.call) continue;
    calls.add(m.call);
    const task = tasks.get(m.call);
    const result = results.get(m.call);
    const live = i >= turnFrom && p.turnRuns;
    const state = subagentState(task, result);
    const word = endOf(traceInput(task).status);
    const status: RunState =
      state === "running"
        ? live
          ? "running"
          : "stopped"
        : word && word !== "done"
          ? word
          : traceInput(result).isError
            ? "failed"
            : "done";
    const closed = word !== undefined || (!!result && traceInput(result).async !== true);
    const stats = counts(task, result, steps.get(m.call));
    const last = uses(steps.get(m.call))?.at(-1);
    out.push({
      key: m.call,
      kind: "agent",
      name: agentName(m),
      label: clip(agentInput(m).description ?? ""),
      status,
      started: m.at,
      ended: closed
        ? ((word ? task?.at : result?.at) ?? after(m.at, traceInput(result).durationMs))
        : undefined,
      tool:
        status !== "running"
          ? undefined
          : last
            ? stepRow(last)
            : { name: traceInput(task).lastTool ?? "", target: clip(task?.text ?? "") },
      stats,
      row: m.id,
      act: traceInput(task).taskId
        ? { channel: p.chat, id: traceInput(task).taskId as string }
        : undefined,
    });
  }
  for (const [call, task] of tasks) {
    const type = traceInput(task).taskType; // set on every line of a task; old logs have none: guess
    if (type !== undefined ? type !== "local_bash" : calls.has(call)) continue;
    const use = at.get(call);
    const word = endOf(traceInput(task).status);
    const status: RunState =
      word ?? (use && use.i >= turnFrom && p.turnRuns ? "running" : "stopped");
    const input = (use?.use.input ?? {}) as Record<string, unknown>;
    const said = String(
      input.description || input.command || task.text || use?.use.tool || "shell",
    );
    out.push({
      key: call,
      kind: "bash",
      name: clip(firstLine(said), 50),
      label: "",
      status,
      started: use?.use.at,
      ended: word ? task.at : undefined,
      row: use?.use.id,
    });
  }
  const owned = ownedFeatures(p.features, p.chat);
  for (const j of p.checks) {
    if (j.channel !== p.chat && !owned.includes(j.channel)) continue;
    out.push({
      key: `check:${j.channel}/${j.job}`,
      kind: "check",
      name: j.label,
      label: "",
      status: j.status === "cancelled" ? "stopped" : j.status, // the wire says cancelled
      started: j.started,
      ended: j.ended,
      view: j.view ?? undefined,
    });
  }
  const lead = leadRow(p, turnFrom, turnResult);
  if (lead) out.push(lead);
  return out;
}

const after = (from: number | undefined, ms: number | undefined) =>
  from !== undefined && ms !== undefined ? from + ms / 1000 : undefined;

/** The chat's developer, by what its last turn did: the tools it called (the top-level lines), the tokens of its result. */
function leadRow(
  p: JobSource,
  turnFrom: number,
  result: TraceMessage | undefined,
): JobRow | undefined {
  const turn = p.view.items
    .slice(turnFrom + 1)
    .filter(
      (m): m is TraceMessage => !("rows" in m) && m.type === "trace" && m.kind !== "rate_limit",
    ); // a quota line is the router's
  if (!turn.length && !p.turnRuns) return undefined;
  const human = turnFrom >= 0 ? p.view.items[turnFrom] : undefined;
  const typed = human && !("rows" in human) && human.type === "human" ? human : undefined;
  const ran = uses(turn);
  const started = typed?.at ?? turn[0]?.at;
  return {
    key: "lead",
    kind: "lead",
    name: turn.at(-1)?.role ?? "software-engineer",
    label: clip(firstLine(typed?.text ?? "")),
    status: p.turnRuns
      ? "running"
      : !result
        ? "stopped"
        : traceInput(result).isError
          ? "failed"
          : "done",
    started,
    ended: p.turnRuns ? undefined : (result?.at ?? after(started, traceInput(result).durationMs)),
    ms: traceInput(result).durationMs,
    tool: p.turnRuns && ran?.length ? stepRow(ran.at(-1) as TraceMessage) : undefined,
    row: typed?.id,
    stats: {
      tools: ran?.length,
      tokens: traceInput(result).tokens,
      context: traceInput(result).contextTokens,
    },
  };
}

/** Running first, the oldest on top (the one that has gone on longest); then the ones over, the latest on top. */
export function order(rows: readonly JobRow[]): JobRow[] {
  const running = (r: JobRow) => r.status === "running";
  return rows.toSorted((a, b) =>
    running(a) !== running(b)
      ? running(a)
        ? -1
        : 1
      : running(a)
        ? (a.started ?? 0) - (b.started ?? 0)
        : (b.ended ?? b.started ?? 0) - (a.ended ?? a.started ?? 0),
  );
}

/** What the panel shows at `now` (unix s): what runs, and what ended in the last minute (one whose end nobody saw
 *  is not shown); the chat's own developer is the Agents table's. */
export const panelJobs = (rows: readonly JobRow[], now: number): JobRow[] =>
  order(
    rows.filter(
      (r) =>
        r.kind !== "lead" &&
        (r.status === "running" || (r.ended !== undefined && now - r.ended <= SHOW_DONE)),
    ),
  );

/** What the Agents table lists: the developer, the subagents and the agents of the chat's features. */
export const agentsOf = (rows: readonly JobRow[]): JobRow[] =>
  order(rows.filter((r) => r.kind === "lead" || r.kind === "agent" || r.kind === "flow"));

/** `2 running - 1 done`; `1 failed`; empty when there is nothing. */
export function summary(rows: readonly JobRow[]): string {
  const n = (s: RunState) => rows.filter((r) => r.status === s).length;
  return [
    [n("running"), "running"],
    [n("done"), "done"],
    [n("failed"), "failed"],
    [n("stopped"), "stopped"],
  ]
    .filter(([c]) => c)
    .map(([c, w]) => `${c} ${w}`)
    .join(" - ");
}

/** The rows the panel draws, and how many it leaves out. */
export const capRows = (rows: readonly JobRow[], max = MAX_ROWS) => ({
  shown: rows.slice(0, max),
  more: Math.max(0, rows.length - max),
});

/** How long a job has gone on (`0:41`) or went (`1m26s`); empty when its start is not known. */
export function elapsed(r: JobRow, now: number): string {
  if (r.status !== "running" && r.ms !== undefined) return formatDuration(r.ms);
  if (r.started === undefined) return "";
  if (r.status === "running") return clock(now - r.started);
  return r.ended === undefined ? "" : formatDuration(Math.max(0, r.ended - r.started) * 1000);
}

/** `N tools`, or nothing when the job counts none. */
const toolsText = (r: JobRow) =>
  r.stats?.tools === undefined ? "" : `${r.stats.tools} tool${r.stats.tools === 1 ? "" : "s"}`;

/** A row's line, without its mark: running `[agent] review: Review the export - 14 tools` and `0:41`; over
 *  `review done` and `1m26s`. */
export function rowText(r: JobRow, now: number): { head: string; time: string } {
  const time = elapsed(r, now);
  if (r.status !== "running") return { head: `${r.name} ${r.status}`, time };
  const what = r.label ? `${r.name}: ${r.label}` : r.name;
  const parts = [
    `[${r.kind}] ${what}`,
    r.kind === "agent" || r.kind === "flow" ? toolsText(r) : "",
    r.view?.glance,
  ];
  return { head: parts.filter(Boolean).join(" - "), time };
}

/** A step as a line: `Read: ui/src/export.ts` (a target inside the repo `root` from its root), and with `now` how long it
 *  has gone on (`- 3s`); empty when there is none. */
export function stepText(t: JobRow["tool"], now?: number, root = ""): string {
  if (!t || (!t.name && !t.target)) return "";
  const target = t.target && relPath(t.target, root);
  const what = t.name && target ? `${t.name}: ${target}` : t.name || target;
  return t.at === undefined || now === undefined
    ? what
    : `${what} - ${formatDuration(Math.max(0, now - t.at) * 1000)}`;
}

/** What a human may do to one running agent: `stop` and `steer` a subagent that runs, `revive` one that ended, `stop` a
 *  feature's run that works (its run is one message: no words). */
export type Act = "stop" | "steer" | "revive";

/** The acts a row takes now; none for a row with nothing to act on (`act`), a shell or a check. */
export function actsOn(r: JobRow): Act[] {
  if (!r.act) return [];
  if (r.kind === "flow") return r.status === "running" ? ["stop"] : [];
  if (r.kind !== "agent") return [];
  return r.status === "running" ? ["steer", "stop"] : ["revive"];
}

/** One row of the Agents table, as the text of its cells. */
export function agentCells(r: JobRow, now: number, root = "") {
  const s = r.stats;
  const doing = r.status === "running" ? stepText(r.tool, undefined, root) : "";
  return {
    status: r.status,
    name: r.name,
    kind: r.kind === "lead" ? "lead" : r.kind,
    doing: doing || r.label,
    tools: s?.tools === undefined ? "" : String(s.tools),
    requests: s?.requests === undefined ? "" : String(s.requests),
    tokens: s?.tokens === undefined ? "" : tokens(s.tokens),
    context: s?.context === undefined ? "" : tokens(s.context),
    time: elapsed(r, now),
  };
}

// ---- the live jobs the server keeps ------------------------------------------------------------------------------

/** The live `job` messages by `<feature>/<job>`, the latest of each. */
export type JobsByKey = Record<string, JobMsg>;
const keyOf = (j: JobMsg) => `${j.channel}/${j.job}`;

/** A `job` message in: it replaces the earlier word on that job; a job that ended long ago falls away. */
export function applyJob(prev: JobsByKey, m: JobMsg, now: number): JobsByKey {
  const next: JobsByKey = {};
  for (const [k, j] of Object.entries(prev))
    if (j.ended === undefined || now - j.ended <= 5 * SHOW_DONE) next[k] = j;
  next[keyOf(m)] = m;
  return next;
}

const byKey = (list: readonly JobMsg[]): JobsByKey =>
  Object.fromEntries(list.map((j) => [keyOf(j), j]));

/** What `GET /api/jobs` says at load: the stream may have spoken first, and its word stays. */
export const seedJobs = (prev: JobsByKey, list: readonly JobMsg[]): JobsByKey => ({
  ...byKey(list),
  ...prev,
});

/** What `GET /api/jobs` says after the stream dropped and came back: what it said meanwhile is lost, so the server's
 *  list is the truth. */
export const replaceJobs = byKey;
