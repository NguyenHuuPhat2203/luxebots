// What the transcript is made of: pure, no React and no DOM, so node checks it (tests/web_feed.test.ts).
import type { ChannelMsg, FeatureSummary } from "../../src/wire.ts";
import { type AgentInput, FEEDS, type ResultInput, type TaskInput, type Trace } from "./types.ts";

/** Which subagents are lit in the team strip. */
export type Activity = Record<string, "idle" | "running" | "done">;

/** Subagent task statuses that end a run (TaskUpdated/TaskNotification). */
export const TERMINAL: Record<string, true> = {
  completed: true,
  failed: true,
  killed: true,
  stopped: true,
};

/** The `input` of a trace, read as the shape its kind carries: the one place that casts it. */
export const agentInput = (t: Trace) => (t.input ?? {}) as AgentInput;
export const taskInput = (t?: Trace) => (t?.input ?? {}) as TaskInput;
export const resultInput = (t?: Trace) => (t?.input ?? {}) as ResultInput;
/** The subagent an `Agent` call spawns. */
export const agentName = (t: Trace) => agentInput(t).subagent_type ?? "agent";

/** Whether a subagent's run is over: its `task` line says so, or its `Agent` call returned a result. A background
 *  agent returns an ack (`input.async`) at once: then only a terminal `task` ends it. */
export function subagentDone(task?: Trace, result?: Trace): boolean {
  return (
    Object.hasOwn(TERMINAL, taskInput(task).status ?? "") ||
    (!!result && resultInput(result).async !== true)
  );
}

/** Append a batch to the transcript. Streaming model:
 *  - `delta` with `input.start` opens a live line (a tool call streams its JSON into it);
 *  - other `delta`s append to the last live line of the same feature/role/parent;
 *  - `text` replaces the live text line, `tool_use` replaces the live line with the same `call`;
 *  - `task` (subagent progress) replaces the previous task line with the same `call`. */
export function merge(prev: ChannelMsg[], batch: ChannelMsg[]): ChannelMsg[] {
  const out = prev.slice();
  const same = (o: ChannelMsg, m: Trace) =>
    o.type === "trace" &&
    o.feature_id === m.feature_id &&
    o.role === m.role &&
    (o.parent ?? null) === (m.parent ?? null);
  const findLast = (pred: (o: Trace) => boolean, withinTurn = false) => {
    for (let i = out.length - 1; i >= 0; i--) {
      const o = out[i];
      if (withinTurn && o.type === "human") return -1;
      if (o.type === "trace" && pred(o)) return i;
    }
    return -1;
  };
  for (const m of batch) {
    if (m.type === "trace") {
      const flag =
        m.kind === "delta"
          ? (m.input as { start?: boolean; json?: boolean } | null | undefined)
          : null;
      let i = -1;
      // a tool call's JSON pieces (input.json) extend its block (which has `tool`); text pieces extend a text block
      if (m.kind === "delta" && !flag?.start)
        i = findLast((o) => o.kind === "delta" && !!o.tool === !!flag?.json && same(o, m));
      else if (m.kind === "text") i = findLast((o) => o.kind === "delta" && !o.tool && same(o, m));
      else if (m.kind === "tool_use")
        i = findLast((o) => o.kind === "delta" && o.call === m.call && same(o, m));
      else if (m.kind === "task") i = findLast((o) => o.kind === "task" && o.call === m.call);
      // Background subagents make the CLI emit several (cumulative) results per turn: keep one.
      else if (m.kind === "result" && m.input)
        i = findLast((o) => o.kind === "result" && same(o, m), true);
      if (i >= 0) {
        const o = out[i] as Trace;
        out[i] = m.kind === "delta" ? { ...o, text: o.text + m.text } : m;
        continue;
      }
    }
    out.push(m);
  }
  return out;
}

/** The channels a batch resets (/clear, /delete). */
export const resets = (batch: readonly ChannelMsg[]): Set<string> =>
  new Set(batch.filter((m) => m.type === "reset").map((m) => m.feature_id));

/** The transcript after a batch of live messages: a `reset` forgets that channel's lines;
 *  `state` and `decision` only drive the feature list and the office, they are no lines. */
export function applyBatch(prev: ChannelMsg[], batch: ChannelMsg[]): ChannelMsg[] {
  const gone = resets(batch);
  return merge(
    gone.size ? prev.filter((m) => !gone.has(m.feature_id)) : prev,
    batch.filter((m) => m.type !== "reset" && m.type !== "state" && m.type !== "decision"),
  );
}

/** A channel's history from the server log goes before what arrived live; a row both have (same log id) is kept once, live. */
export function withHistory(live: ChannelMsg[], hist: ChannelMsg[]): ChannelMsg[] {
  const seen = new Set(live.map((m) => m.id).filter(Boolean));
  return [...hist.filter((m) => !seen.has(m.id)), ...live];
}

/** A chat's subagent runs, read off its lines: steps with a `parent` nest under the `Agent` call with that id; the call's
 *  tool_result ends it; `task` lines carry CLI progress. `top` is everything else, the lines drawn in order. */
export function subagents(shown: readonly ChannelMsg[]) {
  const steps = new Map<string, Trace[]>();
  const results = new Map<string, Trace>();
  const tasks = new Map<string, Trace>();
  const calls = new Map<string, string>(); // call id → subagent name
  for (const m of shown) {
    if (m.type !== "trace") continue;
    if (m.kind === "tool_use" && m.tool === "Agent" && m.call) calls.set(m.call, agentName(m));
    if (m.parent) steps.set(m.parent, [...(steps.get(m.parent) ?? []), m]);
    else if (m.kind === "tool_result" && m.call && calls.has(m.call)) results.set(m.call, m);
    else if (m.kind === "task" && m.call) tasks.set(m.call, m);
  }
  const top = shown.filter(
    (m) =>
      !(
        m.type === "trace" &&
        (m.parent || m.kind === "task" || (m.kind === "tool_result" && m.call && calls.has(m.call)))
      ),
  );
  const activity: Activity = {};
  for (const [call, name] of calls) {
    if (!subagentDone(tasks.get(call), results.get(call))) activity[name] = "running";
    else if (activity[name] !== "running") activity[name] = "done";
  }
  return { steps, results, tasks, top, activity };
}

/** A channel's history from the server log, asked for once: `loaded` marks the channels asked. A failed ask (the server
 *  down or restarting, an error status, a body that is not JSON) un-marks the channel and gives no rows, so the next
 *  time it is shown it asks again. */
export async function loadHistory(
  loaded: Set<string>,
  channel: string,
  get: typeof fetch,
): Promise<ChannelMsg[]> {
  if (loaded.has(channel)) return [];
  loaded.add(channel);
  try {
    const r = await get(`/api/log?channel=${encodeURIComponent(channel)}`);
    if (!r.ok) throw new Error(`error ${r.status}`);
    return (await r.json()) as ChannelMsg[];
  } catch {
    loaded.delete(channel);
    return [];
  }
}

/** A dated line of a feed chat (inbox, routines): what the bell lists. */
export type Note = { id: number; feature_id: string; text: string; at: number };
export const isNote = (m: ChannelMsg): m is ChannelMsg & Note =>
  m.type === "notify" && FEEDS.includes(m.feature_id) && !!m.at && m.id !== undefined;

/** 12000 → `12s`, 75000 → `1m15s`, 119600 → `2m00s`: the one duration format (whole seconds first, so `1m60s` cannot happen). */
export const fmtSecs = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m${String(s % 60).padStart(2, "0")}s`;
};

/** One agent run on a feature channel: consecutive traces of one (feature, role) up to its `result`. `at` = row id of the first line. */
export type Run = { key: string; fid: string; role: string; rows: Trace[]; at: number };
const SKIP: Record<string, true> = { delta: true, rate_limit: true, task: true };

export function featureRuns(rows: Trace[]): Run[] {
  const open = new Map<string, Run>();
  const runs: Run[] = [];
  for (const m of rows) {
    if (SKIP[m.kind]) continue;
    const k = `${m.feature_id}/${m.role}`;
    let r = open.get(k);
    if (!r) {
      r = {
        key: `${k}#${m.id ?? runs.length}`,
        fid: m.feature_id,
        role: m.role,
        rows: [],
        at: m.id ?? Infinity,
      };
      open.set(k, r);
      runs.push(r);
    }
    r.rows.push(m);
    if (m.kind === "result") open.delete(k);
  }
  return runs;
}

/** The ids of the features a chat owns: their runs are drawn in that chat. */
export const ownedFeatures = (features: readonly FeatureSummary[], chat: string) =>
  features.filter((f) => f.chat === chat).map((f) => f.id);

/** (= src/memory.ts PENDING_HEAD) the line a gate's text may end with: the memory kept if the human approves. */
const PENDING_HEAD = "Memory (kept if you approve):";

export type Item = ChannelMsg | Run;
/** What the open chat shows, read off the transcript (`chatView`):
 *  - `asks`: the live slip of every feature waiting at a gate, whichever chat is open;
 *  - `items`: the chat's lines in order, with each feature run of this chat slotted in by row id;
 *  - `slips`: the texts of this chat's gate slips (a run's result equal to one is shown by the slip);
 *  - `steps`, `results`, `tasks`, `activity`: the subagents (see `subagents`);
 *  - `turnCalls`, `turnResult`: the developer's current turn (after the last human line), whose Agent calls fan out in parallel;
 *  - `leadBusy`: the developer is streaming or a subagent runs. */
export interface ChatView {
  asks: { f: FeatureSummary; ask: Extract<ChannelMsg, { type: "ask" }> }[];
  items: Item[];
  slips: Set<string>;
  steps: Map<string, Trace[]>;
  results: Map<string, Trace>;
  tasks: Map<string, Trace>;
  activity: Activity;
  turnCalls: Trace[];
  turnResult: Trace | undefined;
  leadBusy: boolean;
}

export function chatView(
  msgs: readonly ChannelMsg[],
  features: readonly FeatureSummary[],
  selected: string,
): ChatView {
  const asks = features.flatMap((f) => {
    const w = f.waiting;
    const ask =
      w &&
      msgs.findLast(
        (m): m is Extract<ChannelMsg, { type: "ask" }> =>
          m.type === "ask" && m.feature_id === f.id && m.gate === w.gate && m.task_id === w.task_id,
      );
    return ask ? [{ f, ask }] : [];
  });
  const shown = msgs.filter((m) => m.feature_id === selected);
  const { steps, results, tasks, top, activity } = subagents(shown);
  const fids = ownedFeatures(features, selected);
  const runs = featureRuns(
    msgs.filter((m): m is Trace => m.type === "trace" && fids.includes(m.feature_id)),
  );
  const slips = new Set(
    msgs.flatMap((m) =>
      m.type === "ask" && fids.includes(m.feature_id)
        ? [m.text.split(`\n\n${PENDING_HEAD}`)[0]]
        : [],
    ),
  );
  const items: Item[] = [...top];
  for (const r of runs) {
    const at = items.findIndex((m) => !("rows" in m) && m.id !== undefined && m.id > r.at);
    items.splice(at < 0 ? items.length : at, 0, r);
  }
  const turn = shown.slice(shown.findLastIndex((m) => m.type === "human") + 1);
  const turnCalls = turn.filter(
    (m): m is Trace =>
      m.type === "trace" && m.kind === "tool_use" && m.tool === "Agent" && !!m.call && !m.parent,
  );
  const turnResult = turn.findLast(
    (m): m is Trace => m.type === "trace" && m.kind === "result" && !m.parent,
  );
  const last = shown.findLast((m) => m.type === "trace");
  const leadBusy =
    (last?.type === "trace" && last.role === "software-engineer" && last.kind === "delta") ||
    Object.values(activity).includes("running");
  return { asks, items, slips, steps, results, tasks, activity, turnCalls, turnResult, leadBusy };
}
