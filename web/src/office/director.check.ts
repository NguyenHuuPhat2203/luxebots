// Run: node src/office/director.check.ts   (Node ≥ 23.6 strips types natively; no runner needed)
import assert from "node:assert/strict";
import { Director } from "./director.ts";
import type { Cue } from "./director.ts";
import type { Msg, Trace } from "../types.ts";

const t = (kind: Trace["kind"], extra: Partial<Trace> = {}): Msg =>
  ({ type: "trace", feature_id: "f", role: "software-engineer", kind, text: "", ...extra }) as Msg;

// the walking cues only; markers, labels and idle cues are checked below
const work = (cs: Cue[]) => cs.filter((c) => !["status", "label", "idle"].includes(c.action.kind));
const d = new Director();
const direct = (b: Msg[]) => work(d.direct(b));
// Read → fetch (shelf trip); Edit → write; Bash → type
assert.deepEqual(direct([t("tool_use", { tool: "Read" })]).map((c) => c.action.kind), ["fetch"]);
assert.deepEqual(direct([t("tool_use", { tool: "Edit" })]).map((c) => c.action.kind), ["write"]);
assert.deepEqual(direct([t("tool_use", { tool: "Bash" })]).map((c) => c.action.kind), ["type"]);
// VS Code Copilot tool names
assert.deepEqual(direct([t("tool_use", { tool: "read_file" })]).map((c) => c.action.kind), ["fetch"]);
assert.deepEqual(direct([t("tool_use", { tool: "replace_string_in_file" })]).map((c) => c.action.kind), ["write"]);

// A writer spawns a subagent: it types, a sub figure enters; its steps are attributed to it.
const spawn = direct([t("tool_use", { tool: "Agent", call: "c1", input: { subagent_type: "review" } })]);
assert.deepEqual(spawn.map((c) => [c.fig, c.action.kind]), [["software-engineer", "type"], ["sub:c1", "enter"]]);
const step = direct([t("tool_use", { tool: "Read", parent: "c1" })]);
assert.deepEqual(step.map((c) => [c.fig, c.role, c.sub, c.action.kind]), [["sub:c1", "review", true, "fetch"]]);
// Async launch ack (input.async) does not end it; a terminal task does.
assert.deepEqual(direct([t("tool_result", { call: "c1", text: "ack", input: { async: true } })]), []);
assert.deepEqual(direct([t("task", { call: "c1", input: { status: "completed" } })]).map((c) => c.action.kind), ["leave"]);

// Gate: ask sends the business-analyst to the table; a decision releases it (approved picks nod/shrug).
const ask = (feature_id: string, gate: string, task_id: string | null = null): Msg => ({ type: "ask", feature_id, gate, text: "", task_id });
const state = (feature_id: string, s: string): Msg => ({ type: "state", feature_id, state: s, cost_usd: 0, chat: null });
const decision = (feature_id: string, gate: string, approved: boolean, task_id: string | null = null): Msg => ({ type: "decision", feature_id, gate, task_id, approved });
const flow = (...ms: Msg[]) => work(new Director().direct(ms)).map((c) => [c.fig, c.action.kind === "release" ? c.action.approved : c.action.kind]);
assert.deepEqual(flow(ask("a", "spec")), [["business-analyst", "gate"]]);
assert.deepEqual(flow(ask("a", "spec"), decision("a", "spec", false)), [["business-analyst", "gate"], ["business-analyst", false]]);
assert.deepEqual(flow(ask("a", "plan"), decision("a", "plan", true)), [["tech-lead", "gate"], ["tech-lead", true]]);
assert.deepEqual(flow(ask("a", "change", "T1"), decision("a", "change", true, "T1")), [["software-engineer", "gate"], ["software-engineer", true]]);
assert.deepEqual(flow(ask("a", "bugs"), decision("a", "bugs", true)), [["quality-assurance", "gate"], ["quality-assurance", true]]);
// a state message alone (pushed on every feature event) never closes a gate; neither does a decision for another gate or task
assert.deepEqual(flow(ask("a", "bugs"), state("a", "executing"), state("a", "qa"), decision("a", "spec", true), decision("a", "bugs", true, "T9")), [["quality-assurance", "gate"]]);
// two features, two gates: each decision frees its own figure only
assert.deepEqual(flow(ask("a", "spec"), ask("b", "plan"), decision("b", "plan", true)), [["business-analyst", "gate"], ["tech-lead", "gate"], ["tech-lead", true]]);
// two gates for one figure (two features, or two change tasks): it stays at the table until the last is decided
assert.deepEqual(flow(ask("a", "plan"), ask("b", "plan"), decision("a", "plan", true)), [["tech-lead", "gate"]]);
assert.deepEqual(flow(ask("a", "plan"), ask("b", "plan"), decision("a", "plan", true), decision("b", "plan", false)), [["tech-lead", "gate"], ["tech-lead", false]]);
assert.deepEqual(flow(ask("a", "change", "T1"), ask("a", "change", "T2"), decision("a", "change", true, "T1"), decision("a", "change", true, "T2")), [["software-engineer", "gate"], ["software-engineer", true]]);
// a halted or wiped feature frees whoever waits on it
assert.deepEqual(flow(ask("a", "done"), state("a", "halted")), [["devops-engineer", "gate"], ["devops-engineer", false]]);
assert.deepEqual(flow(ask("a", "spec"), { type: "reset", feature_id: "a" }), [["business-analyst", "gate"], ["business-analyst", false]]);



// ---- markers (status), activity line (label), idle: cues on change only -------------------------
const SE = "software-engineer";
const tr = (kind: Trace["kind"], extra: Partial<Trace> = {}): Msg => t(kind, extra);
/** [fig, icon|label|idle] of the status/label/idle cues, nothing else */
const marks = (cs: Cue[]) =>
  cs.flatMap((c) => (c.action.kind === "status" ? [[c.fig, "icon", c.action.icon]] : c.action.kind === "label" ? [[c.fig, "label", c.action.label]] : c.action.kind === "idle" ? [[c.fig, "idle", c.action.on]] : []));

{
  const x = new Director();
  const at = (ms: number, ...m: Msg[]) => marks(x.direct(m, 1_000_000 + ms));
  // thinking: the first delta shows it, the next hundred say nothing
  assert.deepEqual(at(0, tr("delta", { input: { start: true } })), [[SE, "icon", "think"]]);
  assert.deepEqual(at(10, ...Array.from({ length: 100 }, () => tr("delta", { text: "x" }))), []);
  // a tool runs: no icon (the pose says it), a ticking label; deltas while it runs change nothing
  assert.deepEqual(at(20, tr("tool_use", { tool: "Edit", text: "src/app/app.py", call: "e1" })), [[SE, "icon", null], [SE, "label", { text: "Edit app.py", since: 1_000_020 }]]);
  assert.deepEqual(at(30, tr("delta", { text: "x" })), []);
  // tool_result ok: label gone; the model streams again -> thinking
  assert.deepEqual(at(40, tr("tool_result", { call: "e1" })), [[SE, "label", null]]);
  assert.deepEqual(at(50, tr("delta")), [[SE, "icon", "think"]]);
  // a failed tool: error stays through thinking, until the next tool_use
  assert.deepEqual(at(60, tr("tool_use", { tool: "Bash", text: "npm run build --verbose --prefix packages/web", call: "b1" })), [[SE, "icon", null], [SE, "label", { text: "Bash npm run build --verbose…", since: 1_000_060 }]]);
  assert.deepEqual(at(70, tr("tool_result", { call: "b1", input: { is_error: true } })), [[SE, "icon", "error"], [SE, "label", null]]);
  assert.deepEqual(at(80, tr("delta")), []);
  assert.deepEqual(at(90, tr("tool_use", { tool: "Read", text: "a.py", call: "r1" })), [[SE, "icon", null], [SE, "label", { text: "Read a.py", since: 1_000_090 }]]);
  // turn end without error: done + cost line; the next trace clears both
  assert.deepEqual(at(100, tr("tool_result", { call: "r1" }), tr("result", { input: { cost_usd: 0.0412, duration_ms: 31_400, is_error: false } })), [[SE, "label", null], [SE, "icon", "done"], [SE, "label", { text: "$0.04 · 31s", fade: true }]]);
  assert.deepEqual(at(110, tr("delta")), [[SE, "icon", "think"], [SE, "label", null]]);
  // turn end with an error: error mark until the next trace of that figure
  assert.deepEqual(at(120, tr("result", { input: { cost_usd: 0, duration_ms: 1000, is_error: true } })), [[SE, "icon", "error"], [SE, "label", { text: "$0.00 · 1s", fade: true }]]);
  assert.deepEqual(at(130, tr("delta")), [[SE, "icon", "think"], [SE, "label", null]]);
  // an edit answered by a diff (no tool_result) is not left running
  assert.deepEqual(at(140, tr("tool_use", { tool: "Edit", text: "b.py", call: "e2" })).length, 2);
  assert.deepEqual(at(150, tr("diff", { text: "@@" })), [[SE, "label", null]]);
}

{ // waiting for the human beats everything, stays until the gate is decided, halted or reset
  const x = new Director();
  const at = (ms: number, ...m: Msg[]) => marks(x.direct(m, ms));
  assert.deepEqual(at(0, ask("a", "plan")), [["tech-lead", "icon", "wait"]]);
  const TL = (kind: Trace["kind"], extra: Partial<Trace> = {}) => t(kind, { role: "tech-lead", ...extra });
  assert.deepEqual(at(1, TL("tool_result", { call: "z", input: { is_error: true } }), TL("delta")), []); // error and thinking hide behind the wait
  assert.deepEqual(at(2, decision("a", "plan", true)), [["tech-lead", "icon", "error"]]);
  assert.deepEqual(at(3, ask("a", "plan"), state("a", "halted")), [["tech-lead", "icon", "wait"], ["tech-lead", "icon", "error"]]);
  assert.deepEqual(at(4, ask("b", "plan"), { type: "reset", feature_id: "b" }), [["tech-lead", "icon", "wait"], ["tech-lead", "icon", "error"]]);
}

{ // subagents: their own marker and task progress; a failed one marks the caller and itself, a completed one leaves quietly
  const x = new Director();
  const at = (ms: number, ...m: Msg[]) => x.direct(m, ms);
  at(0, tr("tool_use", { tool: "Agent", call: "c1", input: { subagent_type: "review" } }));
  const prog = at(1, tr("task", { call: "c1", text: "reading files", input: { status: "running" } }));
  assert.deepEqual(marks(prog), [["sub:c1", "label", { text: "reading files" }]]);
  const failed = at(2, tr("task", { call: "c1", input: { status: "failed" } }));
  assert.deepEqual(marks(failed), [[SE, "icon", "error"], ["sub:c1", "icon", "error"]]);
  assert.equal(failed.at(-1)!.action.kind, "leave");
  at(3, tr("tool_use", { tool: "Agent", call: "c2", input: { subagent_type: "review" } }));
  assert.deepEqual(marks(at(4, tr("task", { call: "c2", input: { status: "completed" } }))), []);
}

{ // idle: stands up after 20 s of silence; not while a tool runs, not at a gate; any trace sits it back down
  const x = new Director();
  const at = (ms: number, ...m: Msg[]) => x.direct(m, ms);
  assert.deepEqual(x.tick(100_000), []); // nobody has worked yet: nothing to stand up
  at(1, tr("tool_use", { tool: "Edit", text: "a.py", call: "e1" })); // waiting on VS Code's Keep/Undo: no tool_result
  assert.deepEqual(x.tick(60_000), []);
  at(61_000, tr("tool_result", { call: "e1" }));
  assert.deepEqual(x.tick(80_999), []);
  assert.deepEqual(marks(x.tick(81_000)), [[SE, "idle", true]]);
  assert.deepEqual(x.tick(90_000), []); // once
  const back = at(95_000, tr("tool_use", { tool: "Bash", text: "ls", call: "b" }));
  assert.deepEqual(back.slice(0, 2).map((c) => c.action.kind), ["idle", "type"]); // stand-up undone before the work cue
  // a gate holder never idles; after the decision the timer restarts
  const y = new Director();
  y.direct([tr("text", { text: "hi" }), ask("a", "change", "T1")], 1);
  assert.deepEqual(y.tick(500_000), []);
  y.direct([decision("a", "change", true, "T1")], 500_000);
  assert.deepEqual(y.tick(510_000), []);
  assert.deepEqual(marks(y.tick(520_000)), [[SE, "idle", true]]);
  // a stalled thinking mark goes when the figure stands up
  const z = new Director();
  z.direct([tr("delta")], 1);
  assert.deepEqual(marks(z.tick(20_001)), [[SE, "idle", true], [SE, "icon", null]]);
}
{
  // seated desk roles stand up after a quiet start too; acting first keeps them down
  const s = new Director();
  s.seat([SE, "tech-lead"], 1); // a real clock never reads 0, the "none yet" mark
  s.direct([t("text", { text: "hi" })], 10_000);
  assert.deepEqual(s.tick(20_000), []);
  assert.deepEqual(s.tick(20_001).map((c) => [c.fig, c.action.kind]), [["tech-lead", "idle"]]);
  assert.deepEqual(s.tick(30_000).map((c) => [c.fig, c.action.kind]), [[SE, "idle"]]);
}

console.log("director ok");
