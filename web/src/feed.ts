// What the transcript is made of: pure, no React and no DOM, so node checks it (tests/web_feed.test.ts).
import type { AskMsg, ChannelMsg, Connections, FeatureSummary } from "../../src/wire.ts";
import { call } from "./api.ts";
import { type AgentInput, FEEDS, type ResultInput, type TaskInput, type Trace } from "./types.ts";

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

/** How a subagent stands, the one reading the card, the DAG and the office all use: `running` until it is done (see
 *  `subagentDone`); then `failed` when its `task` line ended in anything but `completed` (failed, killed, stopped), else
 *  `done`. A foreground agent whose last `task` line says `running` and whose call then returned is `done`. */
export function subagentState(task?: Trace, result?: Trace): "running" | "done" | "failed" {
  if (!subagentDone(task, result)) return "running";
  const status = taskInput(task).status ?? "";
  return Object.hasOwn(TERMINAL, status) && status !== "completed" ? "failed" : "done";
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
      const flag = m.kind === "delta" ? m.input : null;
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
  const r = await call<ChannelMsg[]>(
    `/api/log?channel=${encodeURIComponent(channel)}`,
    undefined,
    get,
  );
  if (r.ok) return r.body;
  loaded.delete(channel);
  return [];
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

/** One agent run on a feature channel: consecutive traces of one (feature, role) up to its `result`. `at` = row id of the first line.
 *  `live`: still going (see `runLive`). */
export type Run = {
  key: string;
  fid: string;
  role: string;
  rows: Trace[];
  at: number;
  live: boolean;
};
const SKIP: Record<string, true> = { delta: true, rate_limit: true, task: true };

/** A run with no `result` is live while its feature is still working, however many of its runs go at once (the execute
 *  step runs a feature's coder tasks in parallel). A feature that waits at a gate, halted or deployed has no agent
 *  running; one that crashed or was stopped spins until its feature next waits or halts. */
export const runLive = (run: Run, f: FeatureSummary | undefined) =>
  !run.rows.some((m) => m.kind === "result") &&
  !!f &&
  !f.waiting &&
  f.state !== "halted" &&
  f.state !== "deployed";

function featureRuns(rows: Trace[], features: readonly FeatureSummary[]): Run[] {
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
        live: false,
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
  }
  return runs;
}

/** The ids of the features a chat owns: their runs are drawn in that chat. */
export const ownedFeatures = (features: readonly FeatureSummary[], chat: string) =>
  features.filter((f) => f.chat === chat).map((f) => f.id);

/** The line a gate's text may end with: the memory kept if the human approves (`PENDING_HEAD` of src/memory/model.ts, which a test compares). */
export const PENDING_HEAD = "Memory (kept if you approve):";

export type Item = ChannelMsg | Run;
/** What the open chat shows, read off the transcript (`chatView`):
 *  - `asks`: the live slip of every feature waiting at a gate, whichever chat is open;
 *  - `items`: the chat's lines in order, with each feature run of this chat slotted in by row id;
 *  - `slips`: the texts of this chat's gate slips (a run's result equal to one is shown by the slip);
 *  - `steps`, `results`, `tasks`, `activity`: the subagents (see `subagents`);
 *  - `turnCalls`, `turnResult`: the developer's current turn (after the last human line), whose Agent calls fan out in parallel;
 *  - `leadBusy`: the developer is streaming or a subagent runs. */
export interface ChatView {
  asks: { f: FeatureSummary; ask: AskMsg }[];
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
        (m): m is AskMsg =>
          m.type === "ask" && m.feature_id === f.id && m.gate === w.gate && m.task_id === w.task_id,
      );
    return ask ? [{ f, ask }] : [];
  });
  const shown = msgs.filter((m) => m.feature_id === selected);
  const { steps, results, tasks, top, activity } = subagents(shown);
  const fids = ownedFeatures(features, selected);
  const runs = featureRuns(
    msgs.filter((m): m is Trace => m.type === "trace" && fids.includes(m.feature_id)),
    features,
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

/** The bell's tabs: what needs the human, what is for their information, what is done. */
export type BellTab = "need" | "info" | "done";
/** What a bell row opens, as data (Bell does it): a gate's slip, a chat (`ack`: a stopped feature, remembered as opened),
 *  the Connections tab of Settings. */
export type BellOpen =
  | { kind: "gate"; feature: FeatureSummary }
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
  notes: readonly Note[];
  conns: Connections | null;
  seen: number;
  acked: readonly string[];
}): Record<BellTab, BellRow[]> {
  const name = (f: FeatureSummary) =>
    [f.title, f.id, f.waiting?.task_id].filter(Boolean).join(" · ");
  const gate = (f: FeatureSummary): BellRow => ({
    key: f.id,
    head: `Waiting for you: the ${f.waiting?.gate} gate`,
    sub: name(f),
    when: "gate",
    fresh: true,
    open: { kind: "gate", feature: f },
  });
  const stopped = (f: FeatureSummary, fresh: boolean): BellRow => ({
    key: f.id,
    head: `Stopped: ${f.halted}`,
    sub: name(f),
    when: "stopped",
    fresh,
    open: { kind: "chat", chat: f.chat, ack: f.id },
  });
  const note = (n: Note, fresh: boolean): BellRow => {
    const [head, sub = ""] = n.text.split("\n");
    return {
      key: `n${n.id}`,
      head,
      sub: sub.replace(/^[•\s]+/, ""),
      when: n.at,
      fresh,
      open: { kind: "chat", chat: n.feature_id },
    };
  };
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
  return {
    need: [
      ...p.features.filter((f) => f.waiting).map(gate),
      ...requests,
      ...halted.filter((f) => !p.acked.includes(f.id)).map((f) => stopped(f, true)),
    ],
    info: p.notes
      .filter((n) => n.at > p.seen)
      .reverse()
      .map((n) => note(n, true)),
    done: [
      ...p.notes
        .filter((n) => n.at <= p.seen)
        .slice(-BELL_SHOWN)
        .reverse()
        .map((n) => note(n, false)),
      ...halted.filter((f) => p.acked.includes(f.id)).map((f) => stopped(f, false)),
      ...p.features
        .filter((f) => f.state === "deployed")
        .slice(-BELL_SHOWN)
        .reverse()
        .map(
          (f): BellRow => ({
            key: f.id,
            head: `Deployed: ${f.title}`,
            sub: `feature ${f.id} · $${f.cost_usd.toFixed(2)}`,
            when: "done",
            fresh: false,
            open: { kind: "chat", chat: f.chat },
          }),
        ),
    ],
  };
}

/** A stretch of tool steps between two pieces of prose, drawn as one "Worked for…" row. */
export type Group = { type: "group"; key: string; rows: Trace[] };
/** What the transcript draws, in order: an item, or a group of steps. */
export type Entry = Item | Group;
export const isGroup = (e: Entry): e is Group => "type" in e && e.type === "group";

/** A top-level step that belongs to a group: a tool call (not an `Agent` call, which is a card), its result or diff, a
 *  progress line, or a tool call still streaming in. */
const STEP: Record<string, true> = { tool_use: true, tool_result: true, diff: true, task: true };
const isStep = (m: Trace) =>
  !m.parent &&
  (m.kind === "delta" ? !!m.tool : STEP[m.kind] === true) &&
  !(m.kind === "tool_use" && m.tool === "Agent" && m.call);

/** The items the transcript shows, with each run of consecutive steps made one `Group`; what no row shows (`state`,
 *  `turn`, quota lines…) is left out, so it never splits a group. */
export function groupEntries(items: readonly Item[]): Entry[] {
  const out: Entry[] = [];
  for (const m of items) {
    if (!("rows" in m)) {
      const shows =
        m.type === "human" || m.type === "notify" || m.type === "ask" || m.type === "trace";
      if (!shows || (m.type === "trace" && m.kind === "rate_limit")) continue;
      if (m.type === "trace" && isStep(m)) {
        const g = out.at(-1);
        if (g && isGroup(g)) g.rows.push(m);
        else {
          // keyed by the nearest earlier entry that has an identity, not by its own first row or an index: those
          // stream in without an id, then get one, and an open group must not remount
          const anchor = out.findLast((e) => isGroup(e) || "rows" in e || e.id !== undefined);
          const prev = !anchor
            ? "start"
            : isGroup(anchor)
              ? `grp-${anchor.key}`
              : "rows" in anchor
                ? `run-${anchor.key}`
                : `id-${anchor.id}`;
          out.push({ type: "group", key: `g-after-${prev}`, rows: [m] });
        }
        continue;
      }
    }
    out.push(m);
  }
  return out;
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

const EDITS: Record<string, true> = {
  Edit: true,
  Write: true,
  MultiEdit: true,
  NotebookEdit: true,
  FileChange: true,
};
const VERB: Record<string, string> = {
  Bash: "Running",
  Read: "Reading",
  Edit: "Editing",
  Write: "Writing",
  MultiEdit: "Editing",
  NotebookEdit: "Editing",
  FileChange: "Editing",
  Grep: "Searching",
  Glob: "Searching",
  WebSearch: "Searching",
  WebFetch: "Fetching",
  Agent: "Delegating",
};

/** What a step is doing, as the live row says it: `Running npm test`, `Reading src/a.ts`, `Updating the checklist`. */
export function stepLabel(tool: string | null | undefined, text: string): string {
  if (tool === "TodoWrite") return "Updating the checklist";
  const what = text.split("\n")[0].trim();
  return `${VERB[tool ?? ""] ?? `Running ${tool ?? "a tool"}`} ${what}`.trim();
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

/** A chip of a group's summary: a file edited or a command run. */
export type Chip = { icon: "file-pen" | "terminal"; label: string; title: string };
const CHIP_MAX = 3;
const tail = (path: string) => path.split(/[\\/]/).at(-1) || path;
const clip = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

/** What a group did, for its collapsed row: its step count, its length in seconds (`at` of the last row minus the first;
 *  unknown for a log without `at`), up to three chips (files edited, then commands run) and how many chips did not fit. */
export function groupSummary(rows: readonly Trace[]) {
  const files = new Map<string, Chip>();
  const cmds = new Map<string, Chip>();
  let calls = 0;
  for (const m of rows) {
    if (m.kind === "tool_use") {
      calls++;
      const input = (m.input ?? {}) as Record<string, unknown>;
      if (EDITS[m.tool ?? ""]) {
        const path = String(input.file_path ?? input.notebook_path ?? m.text).split("\n")[0];
        if (path)
          files.set(tail(path), { icon: "file-pen", label: clip(tail(path), 28), title: path });
      } else if (m.tool === "Bash") {
        const cmd = String(input.command ?? m.text)
          .split("\n")[0]
          .trim();
        if (cmd) cmds.set(cmd, { icon: "terminal", label: clip(cmd, 28), title: cmd });
      }
    } else if (m.kind === "diff") {
      const { file } = diffStat(m.text);
      if (file && !files.has(tail(file)))
        files.set(tail(file), { icon: "file-pen", label: clip(tail(file), 28), title: file });
    }
  }
  const chips = [...files.values(), ...cmds.values()];
  const first = rows[0]?.at;
  const last = rows.at(-1)?.at;
  return {
    steps: calls || rows.length,
    secs: first !== undefined && last !== undefined ? last - first : undefined,
    chips: chips.slice(0, CHIP_MAX),
    more: Math.max(0, chips.length - CHIP_MAX),
  };
}

/** The collapsed row's words: `Worked for 48s`, or `7 steps` when the group has no length (an old log, or one second). */
export function workedLabel(s: { steps: number; secs?: number }): string {
  return s.secs !== undefined && s.secs >= 1
    ? `Worked for ${fmtSecs(s.secs * 1000)}`
    : `${s.steps} ${s.steps === 1 ? "step" : "steps"}`;
}
