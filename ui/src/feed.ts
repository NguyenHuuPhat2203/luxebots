// What the transcript is made of: pure, no React and no DOM, so node checks it (tests/ui/feed.test.ts).
import type {
  SlipMessage,
  ChannelMessage,
  Connections,
  FeatureSummary,
  TraceInput,
  WatchSeverity,
} from "../../src/core/wire.ts";
import { request } from "./api.ts";
import { money } from "./format.ts";
import { oneLine, slipId, slipTitle, toolOf } from "./slips.ts";
import {
  type AgentInput,
  FEEDS,
  type ResultInput,
  type RunState,
  type TaskInput,
  type TraceMessage,
} from "./types.ts";

/** Which subagents are lit in the team strip. */
export type Activity = Record<string, "idle" | "running" | "done">;

/** Subagent task statuses that end a run (TaskUpdated/TaskNotification). */
const TERMINAL: Record<string, true> = {
  completed: true,
  failed: true,
  killed: true,
  stopped: true,
};

/** The `input` of a trace, read as the shape its kind carries: the one place that casts it. */
export const agentInput = (t: TraceMessage) => (t.input ?? {}) as AgentInput;
export const taskInput = (t?: TraceMessage) => (t?.input ?? {}) as TaskInput;
export const resultInput = (t?: TraceMessage) => (t?.input ?? {}) as ResultInput;
/** The subagent an `Agent` call spawns. */
export const agentName = (t: TraceMessage) => agentInput(t).subagent_type ?? "agent";

/** Whether a subagent's run is over: its `task` line says so, or its `Agent` call returned a result. A background
 *  agent returns an ack (`input.async`) at once: then only a terminal `task` ends it. */
export function subagentDone(task?: TraceMessage, result?: TraceMessage): boolean {
  return (
    Object.hasOwn(TERMINAL, taskInput(task).status ?? "") ||
    (!!result && resultInput(result).async !== true)
  );
}

/** How a subagent stands, the one reading the card, the DAG and the office all use: `running` until it is done (see
 *  `subagentDone`); then `stopped` when its `task` line says killed or stopped, `failed` when it says failed, else `done`.
 *  A foreground agent whose last `task` line says `running` and whose call then returned is `done`. */
export function subagentState(task?: TraceMessage, result?: TraceMessage): RunState {
  if (!subagentDone(task, result)) return "running";
  const status = taskInput(task).status ?? "";
  return status === "killed" || status === "stopped"
    ? "stopped"
    : status === "failed"
      ? "failed"
      : "done";
}

/** Append a batch to the transcript. Streaming model:
 *  - `delta` with `input.start` opens a live line (a tool call streams its JSON into it);
 *  - other `delta`s append to the last live line of the same feature/role/task/parent;
 *  - `text` replaces the live text line, `tool_use` replaces the live line with the same `call`;
 *  - `task` (subagent progress) replaces the previous task line with the same `call`. */
export function merge(prev: ChannelMessage[], batch: ChannelMessage[]): ChannelMessage[] {
  const out = prev.slice();
  const same = (o: ChannelMessage, m: TraceMessage) =>
    o.type === "trace" &&
    o.channel === m.channel &&
    o.role === m.role &&
    (o.task ?? null) === (m.task ?? null) && // a role may work on two tasks of a feature at once
    (o.parent ?? null) === (m.parent ?? null);
  const findLast = (pred: (o: TraceMessage) => boolean, withinTurn = false) => {
    for (let i = out.length - 1; i >= 0; i--) {
      const o = out[i];
      if (withinTurn && o.type === "human") return -1;
      if (o.type === "trace" && pred(o)) return i;
    }
    return -1;
  };
  for (const m of batch) {
    if (m.type === "trace") {
      const flag = m.kind === "delta" ? m.input : null;
      const think = (o: TraceMessage) =>
        !!(o.input as TraceInput | null)?.thinking === !!(m.input as TraceInput | null)?.thinking;
      let i = -1;
      // a tool call's JSON pieces (input.json) extend its block (which has `tool`); text pieces extend a text block of
      // the same kind (the model's thinking and its words are two streams)
      if (m.kind === "delta" && !flag?.start)
        i = findLast(
          (o) => o.kind === "delta" && !!o.tool === !!flag?.json && think(o) && same(o, m),
        );
      else if (m.kind === "text")
        i = findLast((o) => o.kind === "delta" && !o.tool && think(o) && same(o, m));
      else if (m.kind === "tool_use")
        i = findLast((o) => o.kind === "delta" && o.call === m.call && same(o, m));
      else if (m.kind === "task") i = findLast((o) => o.kind === "task" && o.call === m.call);
      // Background subagents make the CLI emit several (cumulative) results per turn: keep one.
      else if (m.kind === "result" && m.input)
        i = findLast((o) => o.kind === "result" && same(o, m), true);
      if (i >= 0) {
        const o = out[i] as TraceMessage;
        out[i] = m.kind === "delta" ? { ...o, text: o.text + m.text } : m;
        continue;
      }
    }
    out.push(m);
  }
  return out;
}

/** The channels a batch resets (/clear, /delete). */
export const resets = (batch: readonly ChannelMessage[]): Set<string> =>
  new Set(batch.filter((m) => m.type === "reset").map((m) => m.channel));

/** The transcript after a batch of live messages: a `reset` forgets that channel's lines;
 *  `state` and `decision` only drive the feature list and the office, they are no lines. A tool slip is no line either
 *  (it lives only while its call waits, and the log never has it), and a change slip put up again as it was (a turn
 *  ended) is not a second line, as the log keeps it once. */
export function applyBatch(prev: ChannelMessage[], batch: ChannelMessage[]): ChannelMessage[] {
  const gone = resets(batch);
  const again = (m: SlipMessage) =>
    m.kind === "change" &&
    prev.some((p) => p.type === "ask" && slipId(p) === slipId(m) && p.text === m.text);
  return merge(
    gone.size ? prev.filter((m) => !gone.has(m.channel)) : prev,
    batch.filter(
      (m) =>
        m.type !== "reset" &&
        m.type !== "state" &&
        m.type !== "decision" &&
        !(m.type === "ask" && (m.kind === "tool" || again(m))),
    ),
  );
}

/** A channel's history from the server log goes before what arrived live; a row both have (same log id) is kept once, live. */
export function withHistory(live: ChannelMessage[], hist: ChannelMessage[]): ChannelMessage[] {
  const seen = new Set(live.map((m) => m.id).filter(Boolean));
  return [...hist.filter((m) => !seen.has(m.id)), ...live];
}

/** A chat's subagent runs, read off its lines: steps with a `parent` nest under the `Agent` call with that id; the call's
 *  tool_result ends it; `task` lines carry CLI progress. `top` is everything else, the lines drawn in order. */
export function subagents(shown: readonly ChannelMessage[]) {
  const steps = new Map<string, TraceMessage[]>();
  const results = new Map<string, TraceMessage>();
  const tasks = new Map<string, TraceMessage>();
  const calls = new Map<string, string>(); // call id → subagent name
  for (const m of shown) {
    if (m.type !== "trace") continue;
    if (m.kind === "tool_use" && m.tool === "Agent" && m.call) calls.set(m.call, agentName(m));
    if (m.parent) {
      if (m.kind !== "delta") steps.set(m.parent, [...(steps.get(m.parent) ?? []), m]);
    } else if (m.kind === "tool_result" && m.call && calls.has(m.call)) results.set(m.call, m);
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

/** What a subagent is doing now: its last step that has no result yet (undefined: none open). */
export function latestTool(steps: readonly TraceMessage[]): TraceMessage | undefined {
  const answered = new Set(
    steps.flatMap((s) => (s.kind === "tool_result" && s.call ? [s.call] : [])),
  );
  return steps.findLast((s) => s.kind === "tool_use" && !(s.call && answered.has(s.call)));
}

/** A channel's history from the server log, asked for once: `loaded` marks the channels asked. A failed ask (the server
 *  down or restarting, an error status, a body that is not JSON) un-marks the channel and gives no rows, so the next
 *  time it is shown it asks again. */
export async function loadHistory(
  loaded: Set<string>,
  channel: string,
  get: typeof fetch,
): Promise<ChannelMessage[]> {
  if (loaded.has(channel)) return [];
  loaded.add(channel);
  const r = await request<ChannelMessage[]>(
    `/api/log?channel=${encodeURIComponent(channel)}`,
    undefined,
    get,
  );
  if (r.ok) return r.body;
  loaded.delete(channel);
  return [];
}

/** A dated line the bell lists: what a feed chat (inbox, routines) posted, or a watchdog's blocker in any chat. */
export type BellItem = {
  id: number;
  channel: string;
  text: string;
  at: number;
  watchdog?: WatchSeverity;
};
export const isBellItem = (m: ChannelMessage): m is ChannelMessage & BellItem =>
  m.type === "notify" &&
  (FEEDS.includes(m.channel) || m.watchdog === "blocker") &&
  !!m.at &&
  m.id !== undefined;

/** One agent run on a feature channel: consecutive traces of one (feature, role, task) up to its `result`. `at` = row id of the first line.
 *  `live`: still going (see `runLive`); `done`: over with no `result` line (see `runDone`). */
export type RunGroup = {
  key: string;
  fid: string;
  role: string;
  rows: TraceMessage[];
  at: number;
  live: boolean;
  done: boolean;
};
const SKIP: Record<string, true> = { delta: true, rate_limit: true, task: true };

/** The states a feature ends in: it was deployed, a human said no at the done gate, or it halted on a failure. */
const ENDED: Record<string, true> = { deployed: true, declined: true, halted: true };

/** A run with no `result` is live while its feature is still working, however many of its runs go at once (the execute
 *  step runs a feature's coder tasks in parallel). A feature that waits at a gate, halted, declined or deployed has no agent
 *  running; one that crashed or was stopped spins until its feature next waits or halts. */
export const runLive = (run: RunGroup, f: FeatureSummary | undefined) =>
  !run.rows.some((m) => m.kind === "result") && !!f && !f.waiting && !ENDED[f.state];

/** A run with no `result` whose feature now waits at a gate or is deployed is over and done: its work went to the human
 *  (a real brain sends a `result`, a run that ends at a gate may not). A halted feature, a feature this chat does not
 *  know, or a stopped turn leaves it stopped. */
export const runDone = (run: RunGroup, f: FeatureSummary | undefined) =>
  !run.rows.some((m) => m.kind === "result") && !!f && (!!f.waiting || f.state === "deployed");

function featureRuns(rows: TraceMessage[], features: readonly FeatureSummary[]): RunGroup[] {
  const open = new Map<string, RunGroup>();
  const runs: RunGroup[] = [];
  for (const m of rows) {
    if (SKIP[m.kind]) continue;
    const k = `${m.channel}/${m.role}${m.task ? `/${m.task}` : ""}`; // a feature's parallel tasks are runs of their own
    let r = open.get(k);
    if (!r) {
      r = {
        key: `${k}#${m.id ?? runs.length}`,
        fid: m.channel,
        role: m.role,
        rows: [],
        at: m.id ?? Infinity,
        live: false,
        done: false,
      };
      open.set(k, r);
      runs.push(r);
    }
    r.rows.push(m);
    if (m.kind === "result") open.delete(k);
  }
  for (const r of runs) {
    const f = features.find((x) => x.id === r.fid);
    r.live = runLive(r, f);
    r.done = runDone(r, f);
  }
  return runs;
}

/** The ids of the features a chat owns: their runs are drawn in that chat. */
export const ownedFeatures = (features: readonly FeatureSummary[], chat: string) =>
  features.filter((f) => f.chat === chat).map((f) => f.id);

/** The line a gate's text may end with: the memory kept if the human approves (`PENDING_HEAD` of src/memory/model.ts, which a test compares). */
export const PENDING_HEAD = "Memory (kept if you approve):";

export type Item = ChannelMessage | RunGroup;
/** What the open chat shows, read off the transcript (`chatView`):
 *  - `items`: the chat's lines in order, with each run and each gate of this chat's features slotted in by row id;
 *  - `gateTexts`: the texts of this chat's gate slips (a run's result equal to one is shown by the slip);
 *  - `steps`, `results`, `tasks`, `activity`: the subagents (see `subagents`);
 *  - `turnCalls`, `turnResult`: the developer's current turn (after the last human line), whose Agent calls fan out in parallel;
 *  - `leadBusy`: the developer is streaming or a subagent runs. */
export interface ChatView {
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

export function chatView(
  msgs: readonly ChannelMessage[],
  features: readonly FeatureSummary[],
  selected: string,
): ChatView {
  const shown = msgs.filter((m) => m.channel === selected);
  const { steps, results, tasks, top, activity } = subagents(shown);
  const fids = ownedFeatures(features, selected);
  const runs = featureRuns(
    msgs.filter((m): m is TraceMessage => m.type === "trace" && fids.includes(m.channel)),
    features,
  );
  const gateTexts = new Set(
    msgs.flatMap((m) =>
      m.type === "ask" && fids.includes(m.channel) ? [m.text.split(`\n\n${PENDING_HEAD}`)[0]] : [],
    ),
  );
  const items: Item[] = [...top];
  // what its features did and asked goes between the chat's own lines, where the log has it
  const asks = msgs.filter((m) => m.type === "ask" && fids.includes(m.channel));
  for (const r of [...runs, ...asks]) {
    const from = "rows" in r ? r.at : (r.id ?? Infinity);
    const at = items.findIndex((m) => ("rows" in m ? m.at : (m.id ?? -1)) > from);
    items.splice(at < 0 ? items.length : at, 0, r);
  }
  const turn = shown.slice(shown.findLastIndex((m) => m.type === "human") + 1);
  const turnCalls = turn.filter(
    (m): m is TraceMessage =>
      m.type === "trace" && m.kind === "tool_use" && m.tool === "Agent" && !!m.call && !m.parent,
  );
  const turnResult = turn.findLast(
    (m): m is TraceMessage => m.type === "trace" && m.kind === "result" && !m.parent,
  );
  const last = shown.findLast((m) => m.type === "trace");
  const leadBusy =
    (last?.type === "trace" && last.role === "software-engineer" && last.kind === "delta") ||
    Object.values(activity).includes("running");
  return { items, gateTexts, steps, results, tasks, activity, turnCalls, turnResult, leadBusy };
}

/** The bell's tabs: what needs the human, what is for their information, what is done. */
export type BellTab = "need" | "info" | "done";
/** What a bell row opens, as data (Bell does it): a gate's slip, a chat (`ack`: a stopped feature, remembered as opened),
 *  the Connections tab of Settings. */
export type BellOpen =
  | { kind: "slip"; id: string; chat: string | null }
  | { kind: "chat"; chat: string | null; ack?: string }
  | { kind: "connections" };
/** One line of the bell. `when` is a unix time (shown as how long ago) or a fixed word. */
export type BellRow = {
  key: string;
  head: string;
  sub: string;
  when: number | string;
  fresh: boolean;
  open: BellOpen;
};
const BELL_SHOWN = 8; // how many read notes and deployed features the Done tab keeps
const ACKED_MAX = 100; // how many opened stopped features are remembered

/** The stopped features opened once, from what `localStorage` held: nothing readable is an empty list, never an error. */
export function readAcked(raw: string | null): string[] {
  try {
    const x: unknown = JSON.parse(raw ?? "[]");
    return Array.isArray(x)
      ? x.filter((v): v is string => typeof v === "string").slice(-ACKED_MAX)
      : [];
  } catch {
    return [];
  }
}

/** `id` remembered as opened, as the newest; the oldest fall away past `ACKED_MAX`. */
export const ack = (acked: readonly string[], id: string) =>
  [...acked.filter((a) => a !== id), id].slice(-ACKED_MAX);

/** What the bell lists in each tab (see Bell for what each means): `seen` = `at` of the last note read, `acked` = the
 *  stopped features opened once. Pure: Bell keeps the state and draws the rows. */
export function bellRows(p: {
  features: readonly FeatureSummary[];
  slips: readonly SlipMessage[];
  notes: readonly BellItem[];
  conns: Connections | null;
  seen: number;
  acked: readonly string[];
}): Record<BellTab, BellRow[]> {
  const name = (f: FeatureSummary) => [f.title, f.id].filter(Boolean).join(" · ");
  const slip = (a: SlipMessage): BellRow => {
    const f = p.features.find((x) => x.id === a.channel);
    const tool = toolOf(a);
    const id = slipId(a);
    const row = { key: id, head: slipTitle(a), fresh: true };
    if (tool)
      return {
        ...row,
        sub: oneLine(tool.detail).line,
        when: "tool",
        open: { kind: "slip", id, chat: a.channel },
      };
    if (a.kind === "change")
      return {
        ...row,
        sub: a.text.split("\n")[0],
        when: "change",
        open: { kind: "slip", id, chat: a.channel },
      };
    return {
      ...row,
      sub: [f?.title, a.channel, a.taskId].filter(Boolean).join(" · "),
      when: "gate",
      open: { kind: "slip", id, chat: f?.chat ?? null },
    };
  };
  const stopped = (f: FeatureSummary, fresh: boolean): BellRow => ({
    key: f.id,
    head: `Stopped: ${f.halted}`,
    sub: name(f),
    when: "stopped",
    fresh,
    open: { kind: "chat", chat: f.chat, ack: f.id },
  });
  const note = (n: BellItem, fresh: boolean): BellRow => {
    const [head, sub = ""] = n.text.split("\n");
    return {
      key: `n${n.id}`,
      head,
      sub: sub.replace(/^[•\s]+/, ""),
      when: n.at,
      fresh,
      open: { kind: "chat", chat: n.channel },
    };
  };
  const blocker = (n: BellItem, fresh: boolean): BellRow => ({
    key: `w${n.id}`,
    head: "Watchdog: blocker",
    sub: n.text,
    when: n.at,
    fresh,
    open: { kind: "chat", chat: n.channel, ack: `w${n.id}` },
  });
  const requests = Object.values(p.conns ?? {}).flatMap((s) =>
    s.requests.map(
      (r): BellRow => ({
        key: `r:${s.app}:${r.id}`,
        head: `${r.name} wants to chat on ${s.label}`,
        sub: r.text,
        when: r.at,
        fresh: true,
        open: { kind: "connections" },
      }),
    ),
  );
  const halted = p.features.filter((f) => f.state === "halted");
  const blocked = p.notes.filter((n) => n.watchdog === "blocker");
  const feeds = p.notes.filter((n) => n.watchdog !== "blocker");
  return {
    need: [
      ...p.slips.map(slip),
      ...requests,
      ...halted.filter((f) => !p.acked.includes(f.id)).map((f) => stopped(f, true)),
      ...blocked.filter((n) => !p.acked.includes(`w${n.id}`)).map((n) => blocker(n, true)),
    ],
    info: feeds
      .filter((n) => n.at > p.seen)
      .reverse()
      .map((n) => note(n, true)),
    done: [
      ...feeds
        .filter((n) => n.at <= p.seen)
        .slice(-BELL_SHOWN)
        .reverse()
        .map((n) => note(n, false)),
      ...halted.filter((f) => p.acked.includes(f.id)).map((f) => stopped(f, false)),
      ...blocked.filter((n) => p.acked.includes(`w${n.id}`)).map((n) => blocker(n, false)),
      ...p.features
        .filter((f) => f.state === "deployed")
        .slice(-BELL_SHOWN)
        .reverse()
        .map(
          (f): BellRow => ({
            key: f.id,
            head: `Deployed: ${f.title}`,
            sub: `feature ${f.id} · ${money(f.costUsd, 2)}`,
            when: "done",
            fresh: false,
            open: { kind: "chat", chat: f.chat },
          }),
        ),
    ],
  };
}

/** Whether the chat's turn is still running as its lines tell: after the last `human` line there are traces and no
 *  top-level `result` (a stopped turn leaves none, so the live `turn` message may overrule this). */
export function turnRunning(items: readonly Item[]): boolean {
  const at = items.findLastIndex((m) => !("rows" in m) && m.type === "human");
  if (at < 0) return false;
  let seen = false;
  for (const m of items.slice(at + 1)) {
    if ("rows" in m || m.type !== "trace" || m.kind === "rate_limit") continue;
    if (m.kind === "result") return false;
    seen = true;
  }
  return seen;
}

/** `file +N −M` of a diff: its file (the `+++` line, `b/` dropped) and the lines it adds and removes. */
export function diffStat(text: string): { file: string; add: number; del: number } {
  let file = "";
  let add = 0;
  let del = 0;
  for (const l of text.split("\n")) {
    if (l.startsWith("+++")) file = l.slice(3).trim().replace(/^b\//, "");
    else if (l.startsWith("---")) file ||= l.slice(3).trim().replace(/^a\//, "");
    else if (l.startsWith("+")) add++;
    else if (l.startsWith("-")) del++;
  }
  return { file: file === "/dev/null" ? "" : file, add, del };
}
