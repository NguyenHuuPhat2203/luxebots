// What the transcript is made of: pure, no React and no DOM, so node checks it (tests/web_feed.test.ts).
import type { Msg, Trace } from "./types.ts";

/** Which subagents are lit in the team strip. */
export type Activity = Record<string, "idle" | "running" | "done">;

/** Subagent task statuses that end a run (TaskUpdated/TaskNotification). */
const TERMINAL: Record<string, true> = { completed: true, failed: true, killed: true, stopped: true };

/** Whether a subagent's run is over: its `task` line says so, or its `Agent` call returned a result. A background
 *  agent returns an ack (`input.async`) at once: then only a terminal `task` ends it. */
export function subagentDone(task?: Trace, result?: Trace): boolean {
  const status = (task?.input as { status?: string } | undefined)?.status ?? "";
  return Object.hasOwn(TERMINAL, status) || (!!result && (result.input as { async?: boolean } | null | undefined)?.async !== true);
}

/** Append a batch to the transcript. Streaming model:
 *  - `delta` with `input.start` opens a live line (a tool call streams its JSON into it);
 *  - other `delta`s append to the last live line of the same feature/role/parent;
 *  - `text` replaces the live text line, `tool_use` replaces the live line with the same `call`;
 *  - `task` (subagent progress) replaces the previous task line with the same `call`. */
export function merge(prev: Msg[], batch: Msg[]): Msg[] {
  const out = prev.slice();
  const same = (o: Msg, m: Trace) =>
    o.type === "trace" && o.feature_id === m.feature_id && o.role === m.role && (o.parent ?? null) === (m.parent ?? null);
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
      const flag = m.kind === "delta" ? (m.input as { start?: boolean; json?: boolean } | null | undefined) : null;
      let i = -1;
      // a tool call's JSON pieces (input.json) extend its block (which has `tool`); text pieces extend a text block
      if (m.kind === "delta" && !flag?.start) i = findLast((o) => o.kind === "delta" && !!o.tool === !!flag?.json && same(o, m));
      else if (m.kind === "text") i = findLast((o) => o.kind === "delta" && !o.tool && same(o, m));
      else if (m.kind === "tool_use") i = findLast((o) => o.kind === "delta" && o.call === m.call && same(o, m));
      else if (m.kind === "task") i = findLast((o) => o.kind === "task" && o.call === m.call);
      // Background subagents make the CLI emit several (cumulative) results per turn: keep one.
      else if (m.kind === "result" && m.input) i = findLast((o) => o.kind === "result" && same(o, m), true);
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
export const resets = (batch: readonly Msg[]): Set<string> =>
  new Set(batch.filter((m) => m.type === "reset").map((m) => m.feature_id));

/** The transcript after a batch of live messages: a `reset` forgets that channel's lines;
 *  `state` and `decision` only drive the feature list and the office, they are no lines. */
export function applyBatch(prev: Msg[], batch: Msg[]): Msg[] {
  const gone = resets(batch);
  return merge(
    gone.size ? prev.filter((m) => !gone.has(m.feature_id)) : prev,
    batch.filter((m) => m.type !== "reset" && m.type !== "state" && m.type !== "decision"),
  );
}

/** A channel's history from the server log goes before what arrived live; a row both have (same log id) is kept once, live. */
export function withHistory(live: Msg[], hist: Msg[]): Msg[] {
  const seen = new Set(live.map((m) => m.id).filter(Boolean));
  return [...hist.filter((m) => !seen.has(m.id)), ...live];
}

/** A chat's subagent runs, read off its lines: steps with a `parent` nest under the `Agent` call with that id; the call's
 *  tool_result ends it; `task` lines carry CLI progress. `top` is everything else, the lines drawn in order. */
export function subagents(shown: readonly Msg[]) {
  const steps = new Map<string, Trace[]>();
  const results = new Map<string, Trace>();
  const tasks = new Map<string, Trace>();
  const calls = new Map<string, string>(); // call id → subagent name
  for (const m of shown) {
    if (m.type !== "trace") continue;
    if (m.kind === "tool_use" && m.tool === "Agent" && m.call)
      calls.set(m.call, (m.input as { subagent_type?: string } | undefined)?.subagent_type ?? "agent");
    if (m.parent) steps.set(m.parent, [...(steps.get(m.parent) ?? []), m]);
    else if (m.kind === "tool_result" && m.call && calls.has(m.call)) results.set(m.call, m);
    else if (m.kind === "task" && m.call) tasks.set(m.call, m);
  }
  const top = shown.filter(
    (m) => !(m.type === "trace" && (m.parent || m.kind === "task" || (m.kind === "tool_result" && m.call && calls.has(m.call)))),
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
export async function loadHistory(loaded: Set<string>, channel: string, get: typeof fetch): Promise<Msg[]> {
  if (loaded.has(channel)) return [];
  loaded.add(channel);
  try {
    const r = await get(`/api/log?channel=${encodeURIComponent(channel)}`);
    if (!r.ok) throw new Error(`error ${r.status}`);
    return (await r.json()) as Msg[];
  } catch {
    loaded.delete(channel);
    return [];
  }
}
