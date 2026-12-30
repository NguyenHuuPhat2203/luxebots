import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChannelMessage } from "../../src/core/wire.ts";
import { type Cue, Director } from "../../ui/src/office/director.ts";
import type { TraceMessage } from "../../ui/src/types.ts";

const DEVELOPER = "software-engineer";
const traceMessage = (
  kind: TraceMessage["kind"],
  extra: Partial<TraceMessage> = {},
): ChannelMessage =>
  ({ type: "trace", channel: "f", role: DEVELOPER, kind, text: "", ...extra }) as ChannelMessage;
const gateSlip = (channel: string, gate: string, taskId: string | null = null): ChannelMessage => ({
  type: "ask",
  kind: "gate",
  key: `gate:${gate}:${taskId ?? ""}`,
  channel,
  gate,
  text: "",
  taskId,
});
const stateMessage = (channel: string, name: string): ChannelMessage => ({
  type: "state",
  channel,
  state: name,
  costUsd: 0,
  chat: null,
});
const gateDecision = (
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

type Mark = [figureId: string, kind: "icon" | "label" | "idle", value: unknown];

const walkingCues = (cues: Cue[]): Cue[] =>
  cues.filter((cue) => !["status", "label", "idle"].includes(cue.action.kind));

function markOf({ figureId, action }: Cue): Mark[] {
  if (action.kind === "status") return [[figureId, "icon", action.icon]];
  if (action.kind === "label") return [[figureId, "label", action.label]];
  if (action.kind === "idle") return [[figureId, "idle", action.isStanding]];
  return [];
}

const marksOf = (cues: Cue[]): Mark[] => cues.flatMap(markOf);

const walksFor = (...messages: ChannelMessage[]): unknown[][] =>
  walkingCues(new Director().direct(messages)).map((cue) => [
    cue.figureId,
    cue.action.kind === "release" ? cue.action.approved : cue.action.kind,
  ]);

function openCallsOf(director: Director): string[][] {
  const { figures } = director as unknown as {
    figures: Map<string, { openToolCalls: Map<string, unknown> }>;
  };
  return [...figures.values()].map((figure) => [...figure.openToolCalls.keys()]);
}

test("test_tools_become_walking_cues_a_kept_thinking_is_not_spoken_and_a_diff_clears_the_edit_it_names", () => {
  function checkToolsAndSubagent(): void {
    const director = new Director();
    const direct = (batch: ChannelMessage[]): Cue[] => walkingCues(director.direct(batch));
    const kinds = (batch: ChannelMessage[]): string[] =>
      direct(batch).map((cue) => cue.action.kind);
    assert.deepEqual(
      kinds([traceMessage("tool_use", { tool: "Read" })]),
      ["fetch"],
      "a read is a shelf trip",
    );
    assert.deepEqual(kinds([traceMessage("tool_use", { tool: "Edit" })]), ["write"]);
    assert.deepEqual(kinds([traceMessage("tool_use", { tool: "Bash" })]), ["type"]);
    assert.deepEqual(
      kinds([traceMessage("tool_use", { tool: "read_file" })]),
      ["fetch"],
      "VS Code's own tool names count",
    );
    assert.deepEqual(kinds([traceMessage("tool_use", { tool: "replace_string_in_file" })]), [
      "write",
    ]);

    const spawn = direct([
      traceMessage("tool_use", { tool: "Agent", call: "c1", input: { subagent_type: "review" } }),
    ]);
    assert.deepEqual(
      spawn.map((cue) => [cue.figureId, cue.action.kind]),
      [
        [DEVELOPER, "type"],
        ["sub:c1", "enter"],
      ],
    );
    const step = direct([traceMessage("tool_use", { tool: "Read", parent: "c1" })]);
    assert.deepEqual(
      step.map((cue) => [cue.figureId, cue.role, cue.isSubagent, cue.action.kind]),
      [["sub:c1", "review", true, "fetch"]],
    );
    assert.deepEqual(
      direct([traceMessage("tool_result", { call: "c1", text: "ack", input: { async: true } })]),
      [],
      "an async launch ack does not end the subagent",
    );
    assert.deepEqual(
      kinds([traceMessage("task", { call: "c1", input: { status: "completed" } })]),
      ["leave"],
    );
  }
  checkToolsAndSubagent();
  function checkKeptThinkingIsNotSpoken(): void {
    const said = (message: ChannelMessage): Cue[] =>
      new Director().direct([message]).filter((cue) => cue.action.kind === "say");
    assert.equal(
      said(traceMessage("text", { text: "hmm, let me think", input: { thinking: true } })).length,
      0,
    );
    assert.equal(
      said(traceMessage("text", { text: "", input: { thinking: true, redacted: true } })).length,
      0,
    );
    assert.equal(said(traceMessage("text", { text: "Done." })).length, 1);
  }
  checkKeptThinkingIsNotSpoken();
  function checkDiffClearsItsOwnEdit(): void {
    const director = new Director();
    director.direct(
      [
        traceMessage("tool_use", { tool: "Edit", text: "a.py", call: "e1" }),
        traceMessage("tool_use", { tool: "Edit", text: "b.py", call: "e2" }),
      ],
      1,
    );
    director.direct([traceMessage("diff", { call: "e1" })], 2);
    assert.deepEqual(openCallsOf(director).flat(), ["e2"]);
  }
  checkDiffClearsItsOwnEdit();
  const director = new Director();
  const kindsOf = (batch: ChannelMessage[], now = 1): string[] =>
    walkingCues(director.direct(batch, now)).map((cue) => cue.action.kind);
  assert.deepEqual(kindsOf([traceMessage("tool_use", { tool: "Foo" })]), ["type"]);
  assert.deepEqual(kindsOf([traceMessage("tool_use", { tool: "" })]), ["type"]);
  assert.deepEqual(kindsOf([traceMessage("rate_limit")]), []);
  assert.deepEqual(kindsOf([traceMessage("tool_use", { tool: "Read", parent: "nobody" })]), []);
  assert.deepEqual(kindsOf([]), []);
  assert.deepEqual(
    kindsOf([traceMessage("diff")]),
    ["write"],
    "a diff with no edit open still shows the write",
  );
  const labelOf = (text: string): string => {
    const director = new Director();
    const label = marksOf(
      director.direct([traceMessage("tool_use", { tool: "Edit", text, call: "k" })], 5),
    ).find((mark) => mark[1] === "label");
    return ((label ?? assert.fail("no label"))[2] as { text: string }).text;
  };
  assert.equal(labelOf("a".repeat(40)), `Edit ${"a".repeat(23)}…`);
  assert.equal(labelOf("C:\\repo\\src\\app.ts"), "Edit app.ts");
  assert.equal(labelOf("src/app/"), "Edit app");
  assert.equal(labelOf("first\nsecond"), "Edit first");
  assert.equal(labelOf("Sửa lỗi đăng nhập của người dùng mới"), "Edit Sửa lỗi đăng nhập của n…");
  assert.equal(labelOf("   "), "Edit");
  const unnamed = new Director();
  unnamed.direct(
    [
      traceMessage("tool_use", { tool: "Read", text: "a" }),
      traceMessage("tool_use", { tool: "Read", text: "b" }),
    ],
    1,
  );
  assert.equal(openCallsOf(unnamed)[0].length, 2, "two calls with no id are two calls");
});

test("test_subagents_enter_leave_mark_themselves_and_their_caller_when_stopped_or_failed", () => {
  function checkPlainResultEndsSubagent(): void {
    const director = new Director();
    director.direct([
      traceMessage("tool_use", { tool: "Agent", call: "c1", input: { subagent_type: "review" } }),
    ]);
    const out = walkingCues(
      director.direct([traceMessage("tool_result", { call: "c1", text: "done" })]),
    );
    assert.deepEqual(
      out.map((cue) => [cue.figureId, cue.action.kind]),
      [["sub:c1", "leave"]],
    );
  }
  checkPlainResultEndsSubagent();
  function checkFailedSubagentMarksCaller(): void {
    const director = new Director();
    const directAt = (atMs: number, ...sent: ChannelMessage[]): Cue[] =>
      director.direct(sent, atMs);
    directAt(0, agentCall("c1"));
    const prog = directAt(
      1,
      traceMessage("task", { call: "c1", text: "reading files", input: { status: "running" } }),
    );
    assert.deepEqual(marksOf(prog), [["sub:c1", "label", { text: "reading files" }]]);
    const failed = directAt(2, traceMessage("task", { call: "c1", input: { status: "failed" } }));
    assert.deepEqual(marksOf(failed), [
      [DEVELOPER, "icon", "error"],
      ["sub:c1", "icon", "error"],
    ]);
    assert.equal(failed.at(-1)?.action.kind, "leave");
    directAt(3, agentCall("c2"));
    assert.deepEqual(
      marksOf(directAt(4, traceMessage("task", { call: "c2", input: { status: "completed" } }))),
      [],
    );
  }
  checkFailedSubagentMarksCaller();
  for (const status of ["failed", "killed", "stopped"]) {
    const director = new Director();
    director.direct([agentCall("c")], 0);
    const cues = director.direct([traceMessage("task", { call: "c", input: { status } })], 1);
    assert.deepEqual(
      statusMarksOf(cues),
      [
        [DEVELOPER, "error"],
        ["sub:c", "error"],
      ],
      status,
    );
    assert.equal(cues.at(-1)?.action.kind, "leave", status);
  }
  function checkRunningTaskLineLeavesCleanly(): void {
    const director = new Director();
    director.direct([agentCall("c")], 0);
    director.direct(
      [traceMessage("task", { call: "c", text: "reading", input: { status: "running" } })],
      1,
    );
    const cues = director.direct(
      [traceMessage("tool_result", { call: "c", input: { async: false } })],
      2,
    );
    assert.deepEqual(statusMarksOf(cues), []);
    assert.ok(cues.some((cue) => cue.action.kind === "leave"));
  }
  checkRunningTaskLineLeavesCleanly();
});

test("test_gates_slips_and_decisions_move_the_figure_that_holds_them_to_the_table_and_back", () => {
  assert.deepEqual(walksFor(gateSlip("a", "spec")), [["business-analyst", "gate"]]);
  assert.deepEqual(walksFor(gateSlip("a", "spec"), gateDecision("a", "spec", false)), [
    ["business-analyst", "gate"],
    ["business-analyst", false],
  ]);
  assert.deepEqual(walksFor(gateSlip("a", "plan"), gateDecision("a", "plan", true)), [
    ["tech-lead", "gate"],
    ["tech-lead", true],
  ]);
  assert.deepEqual(
    walksFor(gateSlip("a", "change", "T1"), gateDecision("a", "change", true, "T1")),
    [
      [DEVELOPER, "gate"],
      [DEVELOPER, true],
    ],
  );
  assert.deepEqual(walksFor(gateSlip("a", "bugs"), gateDecision("a", "bugs", true)), [
    ["quality-assurance", "gate"],
    ["quality-assurance", true],
  ]);
  assert.deepEqual(
    walksFor(
      gateSlip("a", "bugs"),
      stateMessage("a", "executing"),
      stateMessage("a", "qa"),
      gateDecision("a", "spec", true),
      gateDecision("a", "bugs", true, "T9"),
    ),
    [["quality-assurance", "gate"]],
  );
  assert.deepEqual(
    walksFor(gateSlip("a", "spec"), gateSlip("b", "plan"), gateDecision("b", "plan", true)),
    [
      ["business-analyst", "gate"],
      ["tech-lead", "gate"],
      ["tech-lead", true],
    ],
  );
  assert.deepEqual(
    walksFor(gateSlip("a", "plan"), gateSlip("b", "plan"), gateDecision("a", "plan", true)),
    [["tech-lead", "gate"]],
  );
  assert.deepEqual(
    walksFor(
      gateSlip("a", "plan"),
      gateSlip("b", "plan"),
      gateDecision("a", "plan", true),
      gateDecision("b", "plan", false),
    ),
    [
      ["tech-lead", "gate"],
      ["tech-lead", false],
    ],
  );
  assert.deepEqual(
    walksFor(
      gateSlip("a", "change", "T1"),
      gateSlip("a", "change", "T2"),
      gateDecision("a", "change", true, "T1"),
      gateDecision("a", "change", true, "T2"),
    ),
    [
      [DEVELOPER, "gate"],
      [DEVELOPER, true],
    ],
  );
  assert.deepEqual(walksFor(gateSlip("a", "done"), stateMessage("a", "halted")), [
    ["devops-engineer", "gate"],
    ["devops-engineer", false],
  ]);
  assert.deepEqual(walksFor(gateSlip("a", "spec"), { type: "reset", channel: "a" }), [
    ["business-analyst", "gate"],
    ["business-analyst", false],
  ]);
  assert.deepEqual(walksFor(chatSlip("web:a", "tool", "tool:1"), chatDecision("web:a", "tool:1")), [
    [DEVELOPER, "gate"],
    [DEVELOPER, true],
  ]);
  assert.deepEqual(
    walksFor(chatSlip("web:a", "change", "change:1"), chatDecision("web:a", "change:1", false)),
    [
      [DEVELOPER, "gate"],
      [DEVELOPER, false],
    ],
  );
  assert.deepEqual(
    walksFor(
      chatSlip("web:a", "tool", "tool:1"),
      chatSlip("web:a", "tool", "tool:2"),
      chatDecision("web:a", "tool:1"),
      chatDecision("web:a", "tool:1"),
    ),
    [[DEVELOPER, "gate"]],
  );
  assert.deepEqual(
    walksFor(
      chatSlip("web:a", "tool", "tool:1"),
      chatSlip("web:a", "tool", "tool:2"),
      chatDecision("web:a", "tool:1"),
      chatDecision("web:a", "tool:2", false),
    ),
    [
      [DEVELOPER, "gate"],
      [DEVELOPER, false],
    ],
  );
  assert.deepEqual(
    walksFor(
      chatSlip("web:a", "change", "change:1"),
      chatSlip("web:a", "change", "change:1"),
      chatDecision("web:a", "change:1"),
    ),
    [
      [DEVELOPER, "gate"],
      [DEVELOPER, true],
    ],
  );
  assert.deepEqual(walksFor(gateSlip("a", "weird")), [["business-analyst", "gate"]]);
  assert.deepEqual(walksFor(gateSlip("a", "done"), stateMessage("a", "declined")), [
    ["devops-engineer", "gate"],
    ["devops-engineer", false],
  ]);
  assert.deepEqual(walksFor(gateSlip("a", "done"), stateMessage("a", "deployed")), [
    ["devops-engineer", "gate"],
  ]);
  assert.deepEqual(walksFor(gateDecision("a", "plan", true)), []);
  assert.deepEqual(walksFor(), []);
  assert.deepEqual(walksFor(gateSlip("a", "plan"), { type: "reset", channel: "other" }), [
    ["tech-lead", "gate"],
  ]);
  assert.deepEqual(
    walksFor(gateSlip("a", "plan"), { type: "reset", channel: "a" }, gateSlip("a", "plan")),
    [
      ["tech-lead", "gate"],
      ["tech-lead", false],
      ["tech-lead", "gate"],
    ],
  );
});

const chatSlip = (chat: string, kind: "change" | "tool", key: string): ChannelMessage => ({
  type: "ask",
  kind,
  key,
  channel: chat,
  gate: null,
  text: "",
  taskId: null,
});
const chatDecision = (chat: string, key: string, approved = true): ChannelMessage => ({
  type: "decision",
  kind: key.startsWith("tool:") ? "tool" : "change",
  key,
  channel: chat,
  gate: null,
  taskId: null,
  approved,
});

test("test_markers_and_labels_are_cues_on_change_only_and_waiting_beats_every_marker", () => {
  function checkCuesOnChangeOnly(): void {
    const director = new Director();
    const directAt = (atMs: number, ...sent: ChannelMessage[]): Mark[] =>
      marksOf(director.direct(sent, 1_000_000 + atMs));
    assert.deepEqual(directAt(0, traceMessage("delta", { input: { start: true } })), [
      [DEVELOPER, "icon", "think"],
    ]);
    assert.deepEqual(
      directAt(10, ...Array.from({ length: 100 }, () => traceMessage("delta", { text: "x" }))),
      [],
    );
    assert.deepEqual(
      directAt(20, traceMessage("tool_use", { tool: "Edit", text: "src/app/app.py", call: "e1" })),
      [
        [DEVELOPER, "icon", null],
        [DEVELOPER, "label", { text: "Edit app.py", startedAt: 1_000_020 }],
      ],
    );
    assert.deepEqual(directAt(30, traceMessage("delta", { text: "x" })), []);
    assert.deepEqual(directAt(40, traceMessage("tool_result", { call: "e1" })), [
      [DEVELOPER, "label", null],
    ]);
    assert.deepEqual(directAt(50, traceMessage("delta")), [[DEVELOPER, "icon", "think"]]);
    assert.deepEqual(
      directAt(
        60,
        traceMessage("tool_use", {
          tool: "Bash",
          text: "npm run build --verbose --prefix packages/web",
          call: "b1",
        }),
      ),
      [
        [DEVELOPER, "icon", null],
        [DEVELOPER, "label", { text: "Bash npm run build --verbose…", startedAt: 1_000_060 }],
      ],
    );
    assert.deepEqual(
      directAt(70, traceMessage("tool_result", { call: "b1", input: { isError: true } })),
      [
        [DEVELOPER, "icon", "error"],
        [DEVELOPER, "label", null],
      ],
    );
    assert.deepEqual(directAt(80, traceMessage("delta")), []);
    assert.deepEqual(
      directAt(90, traceMessage("tool_use", { tool: "Read", text: "a.py", call: "r1" })),
      [
        [DEVELOPER, "icon", null],
        [DEVELOPER, "label", { text: "Read a.py", startedAt: 1_000_090 }],
      ],
    );
    assert.deepEqual(
      directAt(
        100,
        traceMessage("tool_result", { call: "r1" }),
        traceMessage("result", { input: { costUsd: 0.0412, durationMs: 31_400, isError: false } }),
      ),
      [
        [DEVELOPER, "label", null],
        [DEVELOPER, "icon", "done"],
        [DEVELOPER, "label", { text: "$0.04 · 31.4s", isFading: true }],
      ],
    );
    assert.deepEqual(directAt(110, traceMessage("delta")), [
      [DEVELOPER, "icon", "think"],
      [DEVELOPER, "label", null],
    ]);
    assert.deepEqual(
      directAt(
        120,
        traceMessage("result", { input: { costUsd: 0, durationMs: 1000, isError: true } }),
      ),
      [
        [DEVELOPER, "icon", "error"],
        [DEVELOPER, "label", { text: "$0.00 · 1.0s", isFading: true }],
      ],
    );
    assert.deepEqual(directAt(130, traceMessage("delta")), [
      [DEVELOPER, "icon", "think"],
      [DEVELOPER, "label", null],
    ]);
    assert.equal(
      directAt(140, traceMessage("tool_use", { tool: "Edit", text: "b.py", call: "e2" })).length,
      2,
    );
    assert.deepEqual(directAt(150, traceMessage("diff", { text: "@@" })), [
      [DEVELOPER, "label", null],
    ]);
  }
  checkCuesOnChangeOnly();
  function checkWaitingBeatsEveryMarker(): void {
    const director = new Director();
    const directAt = (atMs: number, ...sent: ChannelMessage[]): Mark[] =>
      marksOf(director.direct(sent, atMs));
    assert.deepEqual(directAt(0, gateSlip("a", "plan")), [["tech-lead", "icon", "wait"]]);
    const techLeadTrace = (
      kind: TraceMessage["kind"],
      extra: Partial<TraceMessage> = {},
    ): ChannelMessage => traceMessage(kind, { role: "tech-lead", ...extra });
    assert.deepEqual(
      directAt(
        1,
        techLeadTrace("tool_result", { call: "z", input: { isError: true } }),
        techLeadTrace("delta"),
      ),
      [],
    );
    assert.deepEqual(directAt(2, gateDecision("a", "plan", true)), [
      ["tech-lead", "icon", "error"],
    ]);
    assert.deepEqual(directAt(3, gateSlip("a", "plan"), stateMessage("a", "halted")), [
      ["tech-lead", "icon", "wait"],
      ["tech-lead", "icon", "error"],
    ]);
    assert.deepEqual(directAt(4, gateSlip("b", "plan"), { type: "reset", channel: "b" }), [
      ["tech-lead", "icon", "wait"],
      ["tech-lead", "icon", "error"],
    ]);
  }
  checkWaitingBeatsEveryMarker();
});

test("test_a_role_stands_up_after_silence_and_sits_on_any_trace_a_seated_desk_too", () => {
  function checkStandsUpAfterSilence(): void {
    const director = new Director();
    const directAt = (atMs: number, ...sent: ChannelMessage[]): Cue[] =>
      director.direct(sent, atMs);
    assert.deepEqual(director.tick(100_000), [], "nobody has worked yet: nothing to stand up");
    directAt(1, traceMessage("tool_use", { tool: "Edit", text: "a.py", call: "e1" }));
    assert.deepEqual(director.tick(60_000), [], "a call with no result yet keeps it seated");
    directAt(61_000, traceMessage("tool_result", { call: "e1" }));
    assert.deepEqual(director.tick(80_999), []);
    assert.deepEqual(marksOf(director.tick(81_000)), [[DEVELOPER, "idle", true]]);
    assert.deepEqual(director.tick(90_000), [], "it stands up once");
    const back = directAt(
      95_000,
      traceMessage("tool_use", { tool: "Bash", text: "ls", call: "b" }),
    );
    assert.deepEqual(
      back.slice(0, 2).map((cue) => cue.action.kind),
      ["idle", "type"],
      "stand-up undone before the work cue",
    );
    const holder = new Director();
    holder.direct([traceMessage("text", { text: "hi" }), gateSlip("a", "change", "T1")], 1);
    assert.deepEqual(holder.tick(500_000), []);
    holder.direct([gateDecision("a", "change", true, "T1")], 500_000);
    assert.deepEqual(holder.tick(510_000), []);
    assert.deepEqual(marksOf(holder.tick(520_000)), [[DEVELOPER, "idle", true]]);
    const stalled = new Director();
    stalled.direct([traceMessage("delta")], 1);
    assert.deepEqual(marksOf(stalled.tick(20_001)), [
      [DEVELOPER, "idle", true],
      [DEVELOPER, "icon", null],
    ]);
  }
  checkStandsUpAfterSilence();
  function checkSeatedDesksStandUp(): void {
    const seated = new Director();
    seated.seat([DEVELOPER, "tech-lead"], 1);
    seated.direct([traceMessage("text", { text: "hi" })], 10_000);
    assert.deepEqual(seated.tick(20_000), []);
    assert.deepEqual(
      seated.tick(20_001).map((cue) => [cue.figureId, cue.action.kind]),
      [["tech-lead", "idle"]],
    );
    assert.deepEqual(
      seated.tick(30_000).map((cue) => [cue.figureId, cue.action.kind]),
      [[DEVELOPER, "idle"]],
    );
  }
  checkSeatedDesksStandUp();
});

test("test_a_stopped_turn_ends_its_chats_open_tools_and_thinking_and_leaves_other_chats_alone", () => {
  const turnEnded = (channel: string): ChannelMessage => ({
    type: "turn",
    channel,
    running: false,
  });
  const director = new Director();
  director.direct(
    [traceMessage("tool_use", { tool: "Grep", text: "toCsv", call: "g1", channel: "web:1" })],
    1,
  );
  director.direct(
    [traceMessage("tool_use", { tool: "Read", text: "b.ts", call: "r1", channel: "web:2" })],
    2,
  );
  assert.deepEqual(
    marksOf(director.direct([turnEnded("web:3")], 3)),
    [],
    "another chat's turn ends",
  );
  assert.deepEqual(marksOf(director.direct([turnEnded("web:2")], 4)), [
    [DEVELOPER, "label", { text: "Grep toCsv", startedAt: 1 }],
  ]);
  assert.deepEqual(marksOf(director.direct([turnEnded("web:1")], 5)), [[DEVELOPER, "label", null]]);
  const thinking = new Director();
  thinking.direct([traceMessage("delta", { channel: "web:1" })], 1);
  assert.deepEqual(
    marksOf(thinking.direct([{ type: "turn", channel: "web:1", running: true }], 2)),
    [],
  );
  assert.deepEqual(marksOf(thinking.direct([turnEnded("web:1")], 3)), [[DEVELOPER, "icon", null]]);
  const delegating = new Director();
  delegating.direct(
    [
      traceMessage("tool_use", {
        tool: "Agent",
        call: "c1",
        channel: "web:1",
        input: { subagent_type: "review" },
      }),
      traceMessage("tool_use", { tool: "Read", parent: "c1", channel: "web:1" }),
    ],
    1,
  );
  assert.ok(
    delegating
      .direct([turnEnded("web:1")], 2)
      .some((cue) => cue.figureId === "sub:c1" && cue.action.kind === "leave"),
  );
});

const agentCall = (call: string): ChannelMessage =>
  traceMessage("tool_use", { tool: "Agent", call, input: { subagent_type: "review" } });
const statusMarksOf = (cues: Cue[]): unknown[][] =>
  cues.flatMap((cue) => (cue.action.kind === "status" ? [[cue.figureId, cue.action.icon]] : []));
