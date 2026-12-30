import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChannelMessage } from "../../src/core/wire.ts";
import { type Cue, Director } from "../../ui/src/office/director.ts";
import type { TraceMessage } from "../../ui/src/types.ts";

const SE = "software-engineer";
const t = (kind: TraceMessage["kind"], extra: Partial<TraceMessage> = {}): ChannelMessage =>
  ({ type: "trace", channel: "f", role: SE, kind, text: "", ...extra }) as ChannelMessage;
const gateSlip = (channel: string, gate: string, taskId: string | null = null): ChannelMessage => ({
  type: "ask",
  kind: "gate",
  key: `gate:${gate}:${taskId ?? ""}`,
  channel,
  gate,
  text: "",
  taskId,
});
const state = (channel: string, s: string): ChannelMessage => ({
  type: "state",
  channel,
  state: s,
  costUsd: 0,
  chat: null,
});
const decision = (
  channel: string,
  gate: string,
  approved: boolean,
  taskId: string | null = null,
): ChannelMessage => ({
  type: "decision",
  kind: "gate",
  key: `gate:${gate}:${taskId ?? ""}`,
  channel,
  gate,
  taskId,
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
const flow = (...ms: ChannelMessage[]): unknown[][] =>
  work(new Director().direct(ms)).map((c) => [
    c.fig,
    c.action.kind === "release" ? c.action.approved : c.action.kind,
  ]);

test("test_tools_become_walking_cues_a_kept_thinking_is_not_spoken_and_a_diff_clears_the_edit_it_names", () => {
  // tools become walking cues and a subagent enters and leaves
  {
    const d = new Director();
    const direct = (b: ChannelMessage[]) => work(d.direct(b));
    const kinds = (b: ChannelMessage[]) => direct(b).map((c) => c.action.kind);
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
  }
  // a kept thinking is not spoken by its figure but a reply is
  {
    const said = (m: ChannelMessage) =>
      new Director().direct([m]).filter((c) => c.action.kind === "say");
    assert.equal(
      said(t("text", { text: "hmm, let me think", input: { thinking: true } })).length,
      0,
    );
    assert.equal(
      said(t("text", { text: "", input: { thinking: true, redacted: true } })).length,
      0,
    );
    assert.equal(said(t("text", { text: "Done." })).length, 1);
  }
  // a diff clears the edit it names not the last one
  {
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
  }
  // edges: a tool nobody knows types, a rate limit and the step of an unknown subagent are ignored, an empty batch does nothing
  const e = new Director();
  const go = (b: ChannelMessage[], now = 1) => work(e.direct(b, now)).map((c) => c.action.kind);
  assert.deepEqual(go([t("tool_use", { tool: "Foo" })]), ["type"]);
  assert.deepEqual(go([t("tool_use", { tool: "" })]), ["type"]);
  assert.deepEqual(go([t("rate_limit")]), []);
  assert.deepEqual(go([t("tool_use", { tool: "Read", parent: "nobody" })]), []);
  assert.deepEqual(go([]), []);
  // a diff with no edit open still shows the write; a result of a subagent's own is not the turn's end
  assert.deepEqual(go([t("diff")]), ["write"]);
  // labels: a long line is cut, a path is its file name (either slash, a trailing one too), a line is its first
  const labelOf = (text: string) => {
    const d = new Director();
    const label = marks(d.direct([t("tool_use", { tool: "Edit", text, call: "k" })], 5)).find(
      (m) => m[1] === "label",
    );
    return ((label ?? assert.fail("no label"))[2] as { text: string }).text;
  };
  assert.equal(labelOf("a".repeat(40)), `Edit ${"a".repeat(23)}…`);
  assert.equal(labelOf("C:\\repo\\src\\app.ts"), "Edit app.ts");
  assert.equal(labelOf("src/app/"), "Edit app");
  assert.equal(labelOf("first\nsecond"), "Edit first");
  assert.equal(labelOf("Sửa lỗi đăng nhập của người dùng mới"), "Edit Sửa lỗi đăng nhập của n…");
  assert.equal(labelOf("   "), "Edit");
  // two calls with no id are two calls
  const anon = new Director();
  anon.direct(
    [t("tool_use", { tool: "Read", text: "a" }), t("tool_use", { tool: "Read", text: "b" })],
    1,
  );
  assert.equal(
    [
      ...(
        anon as unknown as { figs: Map<string, { inflight: Map<string, unknown> }> }
      ).figs.values(),
    ][0].inflight.size,
    2,
  );
});

test("test_subagents_enter_leave_mark_themselves_and_their_caller_when_stopped_or_failed", () => {
  // a subagent whose call returns a plain result leaves
  {
    const d = new Director();
    d.direct([t("tool_use", { tool: "Agent", call: "c1", input: { subagent_type: "review" } })]);
    const out = work(d.direct([t("tool_result", { call: "c1", text: "done" })]));
    assert.deepEqual(
      out.map((c) => [c.fig, c.action.kind]),
      [["sub:c1", "leave"]],
    );
  }
  // subagents have their own marker and a failed one marks its caller
  {
    const x = new Director();
    const at = (ms: number, ...m: ChannelMessage[]) => x.direct(m, ms);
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
  }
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
  // a foreground subagent whose last task line says running leaves without an error
  {
    const d = new Director();
    d.direct([agent("c")], 0);
    d.direct([t("task", { call: "c", text: "reading", input: { status: "running" } })], 1);
    const cues = d.direct([t("tool_result", { call: "c", input: { async: false } })], 2);
    assert.deepEqual(errors(cues), []);
    assert.ok(cues.some((c) => c.action.kind === "leave"));
  }
});

test("test_gates_slips_and_decisions_move_the_figure_that_holds_them_to_the_table_and_back", () => {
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
  assert.deepEqual(flow(gateSlip("a", "done"), state("a", "halted")), [
    ["devops-engineer", "gate"],
    ["devops-engineer", false],
  ]);
  assert.deepEqual(flow(gateSlip("a", "spec"), { type: "reset", channel: "a" }), [
    ["business-analyst", "gate"],
    ["business-analyst", false],
  ]);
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
  // edges: a gate nobody knows goes to the analyst's desk, a declined feature frees its gate like a halted one, any
  // other state does not, a decision before its slip and an empty batch change nothing
  assert.deepEqual(flow(gateSlip("a", "weird")), [["business-analyst", "gate"]]);
  assert.deepEqual(flow(gateSlip("a", "done"), state("a", "declined")), [
    ["devops-engineer", "gate"],
    ["devops-engineer", false],
  ]);
  assert.deepEqual(flow(gateSlip("a", "done"), state("a", "deployed")), [
    ["devops-engineer", "gate"],
  ]);
  assert.deepEqual(flow(decision("a", "plan", true)), []);
  assert.deepEqual(flow(), []);
  // a reset of another feature leaves the gate be; a slip then its reset then the same slip again is a new paper
  assert.deepEqual(flow(gateSlip("a", "plan"), { type: "reset", channel: "other" }), [
    ["tech-lead", "gate"],
  ]);
  assert.deepEqual(
    flow(gateSlip("a", "plan"), { type: "reset", channel: "a" }, gateSlip("a", "plan")),
    [
      ["tech-lead", "gate"],
      ["tech-lead", false],
      ["tech-lead", "gate"],
    ],
  );
});

const slip = (chat: string, kind: "change" | "tool", key: string): ChannelMessage => ({
  type: "ask",
  kind,
  key,
  channel: chat,
  gate: null,
  text: "",
  taskId: null,
});
const answered = (chat: string, key: string, approved = true): ChannelMessage => ({
  type: "decision",
  kind: key.startsWith("tool:") ? "tool" : "change",
  key,
  channel: chat,
  gate: null,
  taskId: null,
  approved,
});

test("test_markers_and_labels_are_cues_on_change_only_and_waiting_beats_every_marker", () => {
  // markers and labels are cues on change only
  {
    const x = new Director();
    const at = (ms: number, ...m: ChannelMessage[]) => marks(x.direct(m, 1_000_000 + ms));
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
    assert.deepEqual(at(70, t("tool_result", { call: "b1", input: { isError: true } })), [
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
        t("result", { input: { costUsd: 0.0412, durationMs: 31_400, isError: false } }),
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
      at(120, t("result", { input: { costUsd: 0, durationMs: 1000, isError: true } })),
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
  }
  // waiting for the human beats every marker until the gate is closed
  {
    const x = new Director();
    const at = (ms: number, ...m: ChannelMessage[]) => marks(x.direct(m, ms));
    assert.deepEqual(at(0, gateSlip("a", "plan")), [["tech-lead", "icon", "wait"]]);
    const TL = (kind: TraceMessage["kind"], extra: Partial<TraceMessage> = {}) =>
      t(kind, { role: "tech-lead", ...extra });
    // error and thinking hide behind the wait
    assert.deepEqual(
      at(1, TL("tool_result", { call: "z", input: { isError: true } }), TL("delta")),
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
  }
});

test("test_a_role_stands_up_after_silence_and_sits_on_any_trace_a_seated_desk_too", () => {
  // a role stands up after twenty seconds of silence and sits on any trace
  {
    // not while a tool runs, not at a gate; any trace sits it back down
    const x = new Director();
    const at = (ms: number, ...m: ChannelMessage[]) => x.direct(m, ms);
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
  }
  // seated desk roles stand up after a quiet start and acting keeps them down
  {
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
  }
});

test("test_a_stopped_turn_ends_its_chats_open_tools_and_thinking_and_leaves_other_chats_alone", () => {
  const turn = (channel: string): ChannelMessage => ({ type: "turn", channel, running: false });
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

const agent = (call: string) =>
  t("tool_use", { tool: "Agent", call, input: { subagent_type: "review" } });
/** The status cues only: [fig, icon]. */
const errors = (cs: Cue[]) =>
  cs.flatMap((c) => (c.action.kind === "status" ? [[c.fig, c.action.icon]] : []));
