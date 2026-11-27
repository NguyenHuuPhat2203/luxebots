import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChannelMsg } from "../../src/core/wire.ts";
import { type Cue, Director } from "../../web/src/office/director.ts";
import type { Trace } from "../../web/src/types.ts";

const SE = "software-engineer";
const t = (kind: Trace["kind"], extra: Partial<Trace> = {}): ChannelMsg =>
  ({ type: "trace", channel: "f", role: SE, kind, text: "", ...extra }) as ChannelMsg;
const gateSlip = (channel: string, gate: string, task_id: string | null = null): ChannelMsg => ({
  type: "ask",
  kind: "gate",
  key: `gate:${gate}:${task_id ?? ""}`,
  channel,
  gate,
  text: "",
  task_id,
});
const state = (channel: string, s: string): ChannelMsg => ({
  type: "state",
  channel,
  state: s,
  cost_usd: 0,
  chat: null,
});
const decision = (
  channel: string,
  gate: string,
  approved: boolean,
  task_id: string | null = null,
): ChannelMsg => ({
  type: "decision",
  kind: "gate",
  key: `gate:${gate}:${task_id ?? ""}`,
  channel,
  gate,
  task_id,
  approved,
});

/** The walking cues only; markers, labels and idle cues are checked on their own. */
const work = (cs: Cue[]) => cs.filter((c) => !["status", "label", "idle"].includes(c.action.kind));
/** [fig, icon|label|idle] of the status, label and idle cues, nothing else. */
const marks = (cs: Cue[]) =>
  cs.flatMap<unknown[]>((c) =>
    c.action.kind === "status"
      ? [[c.fig, "icon", c.action.icon]]
      : c.action.kind === "label"
        ? [[c.fig, "label", c.action.label]]
        : c.action.kind === "idle"
          ? [[c.fig, "idle", c.action.on]]
          : [],
  );
const flow = (...ms: ChannelMsg[]): unknown[][] =>
  work(new Director().direct(ms)).map((c) => [
    c.fig,
    c.action.kind === "release" ? c.action.approved : c.action.kind,
  ]);

test("test_tools_become_walking_cues_and_a_subagent_enters_and_leaves", () => {
  const d = new Director();
  const direct = (b: ChannelMsg[]) => work(d.direct(b));
  const kinds = (b: ChannelMsg[]) => direct(b).map((c) => c.action.kind);
  // Read -> fetch (shelf trip); Edit -> write; Bash -> type
  assert.deepEqual(kinds([t("tool_use", { tool: "Read" })]), ["fetch"]);
  assert.deepEqual(kinds([t("tool_use", { tool: "Edit" })]), ["write"]);
  assert.deepEqual(kinds([t("tool_use", { tool: "Bash" })]), ["type"]);
  // VS Code Copilot tool names
  assert.deepEqual(kinds([t("tool_use", { tool: "read_file" })]), ["fetch"]);
  assert.deepEqual(kinds([t("tool_use", { tool: "replace_string_in_file" })]), ["write"]);

  // A writer spawns a subagent: it types, a sub figure enters; its steps are attributed to it.
  const spawn = direct([
    t("tool_use", { tool: "Agent", call: "c1", input: { subagent_type: "review" } }),
  ]);
  assert.deepEqual(
    spawn.map((c) => [c.fig, c.action.kind]),
    [
      [SE, "type"],
      ["sub:c1", "enter"],
    ],
  );
  const step = direct([t("tool_use", { tool: "Read", parent: "c1" })]);
  assert.deepEqual(
    step.map((c) => [c.fig, c.role, c.sub, c.action.kind]),
    [["sub:c1", "review", true, "fetch"]],
  );
  // Async launch ack (input.async) does not end it; a terminal task does.
  assert.deepEqual(
    direct([t("tool_result", { call: "c1", text: "ack", input: { async: true } })]),
    [],
  );
  assert.deepEqual(kinds([t("task", { call: "c1", input: { status: "completed" } })]), ["leave"]);
});

test("test_a_subagent_whose_call_returns_a_plain_result_leaves", () => {
  const d = new Director();
  d.direct([t("tool_use", { tool: "Agent", call: "c1", input: { subagent_type: "review" } })]);
  const out = work(d.direct([t("tool_result", { call: "c1", text: "done" })]));
  assert.deepEqual(
    out.map((c) => [c.fig, c.action.kind]),
    [["sub:c1", "leave"]],
  );
});

test("test_a_gate_sends_its_role_to_the_table_and_a_decision_releases_it", () => {
  // a slip sends the role to the table; a decision releases it (approved picks nod/shrug)
  assert.deepEqual(flow(gateSlip("a", "spec")), [["business-analyst", "gate"]]);
  assert.deepEqual(flow(gateSlip("a", "spec"), decision("a", "spec", false)), [
    ["business-analyst", "gate"],
    ["business-analyst", false],
  ]);
  assert.deepEqual(flow(gateSlip("a", "plan"), decision("a", "plan", true)), [
    ["tech-lead", "gate"],
    ["tech-lead", true],
  ]);
  assert.deepEqual(flow(gateSlip("a", "change", "T1"), decision("a", "change", true, "T1")), [
    [SE, "gate"],
    [SE, true],
  ]);
  assert.deepEqual(flow(gateSlip("a", "bugs"), decision("a", "bugs", true)), [
    ["quality-assurance", "gate"],
    ["quality-assurance", true],
  ]);
  // a state message alone (pushed on every feature event) never closes a gate; neither does a
  // decision for another gate or task
  assert.deepEqual(
    flow(
      gateSlip("a", "bugs"),
      state("a", "executing"),
      state("a", "qa"),
      decision("a", "spec", true),
      decision("a", "bugs", true, "T9"),
    ),
    [["quality-assurance", "gate"]],
  );
});

test("test_two_gates_free_their_own_figure_only_and_one_figure_waits_for_its_last_gate", () => {
  // two features, two gates: each decision frees its own figure only
  assert.deepEqual(
    flow(gateSlip("a", "spec"), gateSlip("b", "plan"), decision("b", "plan", true)),
    [
      ["business-analyst", "gate"],
      ["tech-lead", "gate"],
      ["tech-lead", true],
    ],
  );
  // two gates for one figure (two features, or two change tasks): it stays at the table until the last is decided
  assert.deepEqual(
    flow(gateSlip("a", "plan"), gateSlip("b", "plan"), decision("a", "plan", true)),
    [["tech-lead", "gate"]],
  );
  assert.deepEqual(
    flow(
      gateSlip("a", "plan"),
      gateSlip("b", "plan"),
      decision("a", "plan", true),
      decision("b", "plan", false),
    ),
    [
      ["tech-lead", "gate"],
      ["tech-lead", false],
    ],
  );
  assert.deepEqual(
    flow(
      gateSlip("a", "change", "T1"),
      gateSlip("a", "change", "T2"),
      decision("a", "change", true, "T1"),
      decision("a", "change", true, "T2"),
    ),
    [
      [SE, "gate"],
      [SE, true],
    ],
  );
});

test("test_a_halted_or_wiped_feature_frees_whoever_waits_on_it", () => {
  assert.deepEqual(flow(gateSlip("a", "done"), state("a", "halted")), [
    ["devops-engineer", "gate"],
    ["devops-engineer", false],
  ]);
  assert.deepEqual(flow(gateSlip("a", "spec"), { type: "reset", channel: "a" }), [
    ["business-analyst", "gate"],
    ["business-analyst", false],
  ]);
});

const slip = (chat: string, kind: "change" | "tool", key: string): ChannelMsg => ({
  type: "ask",
  kind,
  key,
  channel: chat,
  gate: null,
  text: "",
  task_id: null,
});
const answered = (chat: string, key: string, approved = true): ChannelMsg => ({
  type: "decision",
  kind: key.startsWith("tool:") ? "tool" : "change",
  key,
  channel: chat,
  gate: null,
  task_id: null,
  approved,
});

test("test_a_tool_call_or_a_change_of_a_chat_goes_to_the_developers_desk_not_the_analysts", () => {
  assert.deepEqual(flow(slip("web:a", "tool", "tool:1"), answered("web:a", "tool:1")), [
    [SE, "gate"],
    [SE, true],
  ]);
  assert.deepEqual(
    flow(slip("web:a", "change", "change:1"), answered("web:a", "change:1", false)),
    [
      [SE, "gate"],
      [SE, false],
    ],
  );
});

test("test_a_decision_closes_the_slip_of_its_key_and_a_decision_for_a_slip_that_is_not_open_closes_nothing", () => {
  // two calls wait on one figure; the same decision twice must not free it while the other still waits
  assert.deepEqual(
    flow(
      slip("web:a", "tool", "tool:1"),
      slip("web:a", "tool", "tool:2"),
      answered("web:a", "tool:1"),
      answered("web:a", "tool:1"),
    ),
    [[SE, "gate"]],
  );
  assert.deepEqual(
    flow(
      slip("web:a", "tool", "tool:1"),
      slip("web:a", "tool", "tool:2"),
      answered("web:a", "tool:1"),
      answered("web:a", "tool:2", false),
    ),
    [
      [SE, "gate"],
      [SE, false],
    ],
  );
});

test("test_a_slip_put_up_again_with_the_same_key_is_still_one_paper", () => {
  assert.deepEqual(
    flow(
      slip("web:a", "change", "change:1"),
      slip("web:a", "change", "change:1"),
      answered("web:a", "change:1"),
    ),
    [
      [SE, "gate"],
      [SE, true],
    ],
  );
});

test("test_markers_and_labels_are_cues_on_change_only", () => {
  const x = new Director();
  const at = (ms: number, ...m: ChannelMsg[]) => marks(x.direct(m, 1_000_000 + ms));
  // thinking: the first delta shows it, the next hundred say nothing
  assert.deepEqual(at(0, t("delta", { input: { start: true } })), [[SE, "icon", "think"]]);
  assert.deepEqual(at(10, ...Array.from({ length: 100 }, () => t("delta", { text: "x" }))), []);
  // a tool runs: no icon (the pose says it), a ticking label; deltas while it runs change nothing
  assert.deepEqual(at(20, t("tool_use", { tool: "Edit", text: "src/app/app.py", call: "e1" })), [
    [SE, "icon", null],
    [SE, "label", { text: "Edit app.py", since: 1_000_020 }],
  ]);
  assert.deepEqual(at(30, t("delta", { text: "x" })), []);
  // tool_result ok: label gone; the model streams again -> thinking
  assert.deepEqual(at(40, t("tool_result", { call: "e1" })), [[SE, "label", null]]);
  assert.deepEqual(at(50, t("delta")), [[SE, "icon", "think"]]);
  // a failed tool: error stays through thinking, until the next tool_use
  assert.deepEqual(
    at(
      60,
      t("tool_use", {
        tool: "Bash",
        text: "npm run build --verbose --prefix packages/web",
        call: "b1",
      }),
    ),
    [
      [SE, "icon", null],
      [SE, "label", { text: "Bash npm run build --verbose…", since: 1_000_060 }],
    ],
  );
  assert.deepEqual(at(70, t("tool_result", { call: "b1", input: { is_error: true } })), [
    [SE, "icon", "error"],
    [SE, "label", null],
  ]);
  assert.deepEqual(at(80, t("delta")), []);
  assert.deepEqual(at(90, t("tool_use", { tool: "Read", text: "a.py", call: "r1" })), [
    [SE, "icon", null],
    [SE, "label", { text: "Read a.py", since: 1_000_090 }],
  ]);
  // turn end without error: done + cost line; the next trace clears both
  assert.deepEqual(
    at(
      100,
      t("tool_result", { call: "r1" }),
      t("result", { input: { cost_usd: 0.0412, duration_ms: 31_400, is_error: false } }),
    ),
    [
      [SE, "label", null],
      [SE, "icon", "done"],
      [SE, "label", { text: "$0.04 · 31.4s", fade: true }],
    ],
  );
  assert.deepEqual(at(110, t("delta")), [
    [SE, "icon", "think"],
    [SE, "label", null],
  ]);
  // turn end with an error: error mark until the next trace of that figure
  assert.deepEqual(
    at(120, t("result", { input: { cost_usd: 0, duration_ms: 1000, is_error: true } })),
    [
      [SE, "icon", "error"],
      [SE, "label", { text: "$0.00 · 1.0s", fade: true }],
    ],
  );
  assert.deepEqual(at(130, t("delta")), [
    [SE, "icon", "think"],
    [SE, "label", null],
  ]);
  // an edit answered by a diff (no tool_result) is not left running
  assert.equal(at(140, t("tool_use", { tool: "Edit", text: "b.py", call: "e2" })).length, 2);
  assert.deepEqual(at(150, t("diff", { text: "@@" })), [[SE, "label", null]]);
});

test("test_waiting_for_the_human_beats_every_marker_until_the_gate_is_closed", () => {
  const x = new Director();
  const at = (ms: number, ...m: ChannelMsg[]) => marks(x.direct(m, ms));
  assert.deepEqual(at(0, gateSlip("a", "plan")), [["tech-lead", "icon", "wait"]]);
  const TL = (kind: Trace["kind"], extra: Partial<Trace> = {}) =>
    t(kind, { role: "tech-lead", ...extra });
  // error and thinking hide behind the wait
  assert.deepEqual(
    at(1, TL("tool_result", { call: "z", input: { is_error: true } }), TL("delta")),
    [],
  );
  assert.deepEqual(at(2, decision("a", "plan", true)), [["tech-lead", "icon", "error"]]);
  assert.deepEqual(at(3, gateSlip("a", "plan"), state("a", "halted")), [
    ["tech-lead", "icon", "wait"],
    ["tech-lead", "icon", "error"],
  ]);
  assert.deepEqual(at(4, gateSlip("b", "plan"), { type: "reset", channel: "b" }), [
    ["tech-lead", "icon", "wait"],
    ["tech-lead", "icon", "error"],
  ]);
});

test("test_subagents_have_their_own_marker_and_a_failed_one_marks_its_caller", () => {
  const x = new Director();
  const at = (ms: number, ...m: ChannelMsg[]) => x.direct(m, ms);
  const agent = (call: string) =>
    t("tool_use", { tool: "Agent", call, input: { subagent_type: "review" } });
  at(0, agent("c1"));
  const prog = at(
    1,
    t("task", { call: "c1", text: "reading files", input: { status: "running" } }),
  );
  assert.deepEqual(marks(prog), [["sub:c1", "label", { text: "reading files" }]]);
  const failed = at(2, t("task", { call: "c1", input: { status: "failed" } }));
  assert.deepEqual(marks(failed), [
    [SE, "icon", "error"],
    ["sub:c1", "icon", "error"],
  ]);
  assert.equal(failed.at(-1)?.action.kind, "leave");
  at(3, agent("c2"));
  assert.deepEqual(marks(at(4, t("task", { call: "c2", input: { status: "completed" } }))), []);
});

test("test_a_role_stands_up_after_twenty_seconds_of_silence_and_sits_on_any_trace", () => {
  // not while a tool runs, not at a gate; any trace sits it back down
  const x = new Director();
  const at = (ms: number, ...m: ChannelMsg[]) => x.direct(m, ms);
  assert.deepEqual(x.tick(100_000), []); // nobody has worked yet: nothing to stand up
  at(1, t("tool_use", { tool: "Edit", text: "a.py", call: "e1" })); // waiting on VS Code's Keep/Undo: no tool_result
  assert.deepEqual(x.tick(60_000), []);
  at(61_000, t("tool_result", { call: "e1" }));
  assert.deepEqual(x.tick(80_999), []);
  assert.deepEqual(marks(x.tick(81_000)), [[SE, "idle", true]]);
  assert.deepEqual(x.tick(90_000), []); // once
  const back = at(95_000, t("tool_use", { tool: "Bash", text: "ls", call: "b" }));
  assert.deepEqual(
    back.slice(0, 2).map((c) => c.action.kind),
    ["idle", "type"],
  ); // stand-up undone before the work cue
  // a gate holder never idles; after the decision the timer restarts
  const y = new Director();
  y.direct([t("text", { text: "hi" }), gateSlip("a", "change", "T1")], 1);
  assert.deepEqual(y.tick(500_000), []);
  y.direct([decision("a", "change", true, "T1")], 500_000);
  assert.deepEqual(y.tick(510_000), []);
  assert.deepEqual(marks(y.tick(520_000)), [[SE, "idle", true]]);
  // a stalled thinking mark goes when the figure stands up
  const z = new Director();
  z.direct([t("delta")], 1);
  assert.deepEqual(marks(z.tick(20_001)), [
    [SE, "idle", true],
    [SE, "icon", null],
  ]);
});

test("test_seated_desk_roles_stand_up_after_a_quiet_start_and_acting_keeps_them_down", () => {
  const s = new Director();
  s.seat([SE, "tech-lead"], 1); // a real clock never reads 0, the "none yet" mark
  s.direct([t("text", { text: "hi" })], 10_000);
  assert.deepEqual(s.tick(20_000), []);
  assert.deepEqual(
    s.tick(20_001).map((c) => [c.fig, c.action.kind]),
    [["tech-lead", "idle"]],
  );
  assert.deepEqual(
    s.tick(30_000).map((c) => [c.fig, c.action.kind]),
    [[SE, "idle"]],
  );
});

test("test_a_stopped_turn_ends_its_chats_open_tools_and_thinking_and_leaves_other_chats_alone", () => {
  const turn = (channel: string): ChannelMsg => ({ type: "turn", channel, running: false });
  const d = new Director();
  d.direct([t("tool_use", { tool: "Grep", text: "toCsv", call: "g1", channel: "web:1" })], 1);
  d.direct([t("tool_use", { tool: "Read", text: "b.ts", call: "r1", channel: "web:2" })], 2);
  // another chat's turn ends: the figure still shows the latest tool
  assert.deepEqual(marks(d.direct([turn("web:3")], 3)), []);
  // web:2's turn ends: its tool goes, the label falls back to web:1's open Grep
  assert.deepEqual(marks(d.direct([turn("web:2")], 4)), [
    [SE, "label", { text: "Grep toCsv", since: 1 }],
  ]);
  // web:1's turn ends: nothing open, no label, no marker
  assert.deepEqual(marks(d.direct([turn("web:1")], 5)), [[SE, "label", null]]);
  // a turn that starts is no end; a stalled "thinking" ends with its turn too
  const e = new Director();
  e.direct([t("delta", { channel: "web:1" })], 1);
  assert.deepEqual(marks(e.direct([{ type: "turn", channel: "web:1", running: true }], 2)), []);
  assert.deepEqual(marks(e.direct([turn("web:1")], 3)), [[SE, "icon", null]]);
  // a subagent of that chat walks out
  const s = new Director();
  s.direct(
    [
      t("tool_use", {
        tool: "Agent",
        call: "c1",
        channel: "web:1",
        input: { subagent_type: "review" },
      }),
      t("tool_use", { tool: "Read", parent: "c1", channel: "web:1" }),
    ],
    1,
  );
  assert.ok(
    s.direct([turn("web:1")], 2).some((c) => c.fig === "sub:c1" && c.action.kind === "leave"),
  );
});

test("test_a_kept_thinking_is_not_spoken_by_its_figure_but_a_reply_is", () => {
  const said = (m: ChannelMsg) => new Director().direct([m]).filter((c) => c.action.kind === "say");
  assert.equal(said(t("text", { text: "hmm, let me think", input: { thinking: true } })).length, 0);
  assert.equal(said(t("text", { text: "", input: { thinking: true, redacted: true } })).length, 0);
  assert.equal(said(t("text", { text: "Done." })).length, 1);
});

test("test_a_diff_clears_the_edit_it_names_not_the_last_one", () => {
  const x = new Director();
  x.direct(
    [
      t("tool_use", { tool: "Edit", text: "a.py", call: "e1" }),
      t("tool_use", { tool: "Edit", text: "b.py", call: "e2" }),
    ],
    1,
  );
  x.direct([t("diff", { call: "e1" })], 2);
  const ids = [
    ...(x as unknown as { figs: Map<string, { inflight: Map<string, unknown> }> }).figs.values(),
  ].flatMap((f) => [...f.inflight.keys()]);
  assert.deepEqual(ids, ["e2"]);
});

const agent = (call: string) =>
  t("tool_use", { tool: "Agent", call, input: { subagent_type: "review" } });
/** The status cues only: [fig, icon]. */
const errors = (cs: Cue[]) =>
  cs.flatMap((c) => (c.action.kind === "status" ? [[c.fig, c.action.icon]] : []));

test("test_a_stopped_subagent_leaves_the_office_with_an_error_mark_like_a_failed_one", () => {
  for (const status of ["failed", "killed", "stopped"]) {
    const d = new Director();
    d.direct([agent("c")], 0);
    const cues = d.direct([t("task", { call: "c", input: { status } })], 1);
    assert.deepEqual(
      errors(cues),
      [
        [SE, "error"],
        ["sub:c", "error"],
      ],
      status,
    );
    assert.equal(cues.at(-1)?.action.kind, "leave", status);
  }
});

test("test_a_foreground_subagent_whose_last_task_line_says_running_leaves_without_an_error", () => {
  const d = new Director();
  d.direct([agent("c")], 0);
  d.direct([t("task", { call: "c", text: "reading", input: { status: "running" } })], 1);
  const cues = d.direct([t("tool_result", { call: "c", input: { async: false } })], 2);
  assert.deepEqual(errors(cues), []);
  assert.ok(cues.some((c) => c.action.kind === "leave"));
});
