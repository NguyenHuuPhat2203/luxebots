import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChannelMsg, SlipMsg } from "../src/core/wire.ts";
import { pickedVerb } from "../src/ui/editor/picker.ts";
import { Lines, labelOf, slipText } from "../src/ui/lines.ts";

const ask = (fid: string, gate = "spec"): SlipMsg => ({
  type: "ask",
  kind: "gate",
  key: `${gate}:`,
  channel: fid,
  gate,
  text: "title: T",
  task_id: null,
});

test("test_lines_hand_over_the_slips_they_kept_once_and_take_them_back_on_requeue", () => {
  const lines = new Lines(["f1"], { box: true });
  lines.call(ask("f1"));
  lines.call(ask("f1", "plan"));
  assert.deepEqual(
    lines.asks.map((a) => a.gate),
    ["spec", "plan"],
  );
  const taken = lines.takeAsks();
  assert.deepEqual(
    taken.map((a) => a.gate),
    ["spec", "plan"],
  );
  assert.deepEqual(lines.takeAsks(), []); // each slip goes to the picker once
  lines.requeue({ ...taken[0], rejecting: true }); // a Reject asks for its reason
  assert.deepEqual(lines.takeAsks(), [{ ...taken[0], rejecting: true }]);
});

test("test_lines_follow_a_feature_by_follow_or_by_a_state_message_naming_their_chat", () => {
  const lines = new Lines([], { chat: "vscode:1" });
  assert.equal(lines.call(ask("f1")), null); // not theirs yet
  lines.watch("f1");
  assert.ok(lines.call(ask("f1"))?.includes("Gate `spec` · f1"));
  const state: ChannelMsg = {
    type: "state",
    channel: "f2",
    state: "spec_drafting",
    cost_usd: 0,
    chat: "vscode:1",
  };
  lines.call(state);
  assert.deepEqual([...lines.fids].sort(), ["f1", "f2"]);
});

test("test_what_a_lines_is_given_to_follow_is_not_shared_with_the_caller", () => {
  const given = new Set(["f1"]);
  const lines = new Lines(given, { chat: "vscode:1" });
  lines.watch("f2");
  assert.deepEqual([...given], ["f1"]);
});

test("test_a_result_trace_of_the_chat_sets_the_usage_the_editor_reports", () => {
  const lines = new Lines([], { chat: "vscode:1" });
  lines.call({
    type: "trace",
    channel: "vscode:1",
    role: "software-engineer",
    kind: "result",
    text: "$0.01",
    input: { context_tokens: 120, output_tokens: 30 },
  });
  assert.deepEqual([lines.usage.context_tokens, lines.usage.output_tokens], [120, 30]);
});

const CHANGE: SlipMsg = {
  type: "ask",
  kind: "change",
  key: "change:2",
  channel: "vscode:1",
  gate: null,
  text: "Change #2: 1 file (+1 -0), 1 turn\n- a.txt (+1 -0)",
  task_id: null,
};
const TOOL: SlipMsg = {
  type: "ask",
  kind: "tool",
  key: "tool:ab12cd34",
  channel: "vscode:1",
  gate: null,
  text: "Allow Bash?\nnpm test",
  task_id: null,
  data: { tool: "Bash", tier: "exec", detail: "npm test" },
};

test("test_a_change_and_a_tool_call_are_drawn_by_their_kind_and_never_as_a_feature_gate", () => {
  const lines = new Lines([], { chat: "vscode:1" });
  const change = lines.call(CHANGE) ?? "";
  assert.ok(change.includes("**Change #2: 1 file (+1 -0), 1 turn**\n- a.txt (+1 -0)"), change);
  assert.ok(
    change.includes("`/approve` keeps it") && change.includes("`/reject <what to change>`"),
  );
  const tool = lines.call(TOOL) ?? "";
  assert.ok(tool.includes("**Allow Bash?**\n```\nnpm test\n```"), tool);
  assert.ok(tool.includes("`/approve` lets it run") && tool.includes("`/reject <why>`"));
  for (const text of [change, tool]) {
    assert.ok(!text.includes("Gate"), text);
    assert.ok(!text.includes("/approve vscode:1"), text); // `/approve <chat>` names no slip
    assert.ok(!text.includes("Reply here"), text);
  }
  const boxed = new Lines([], { chat: "vscode:1", box: true });
  assert.ok(!(boxed.call(TOOL) as string).includes("/approve")); // the picker asks instead
  assert.deepEqual(boxed.asks, [TOOL]);
});

test("test_a_slip_answered_before_the_picker_took_it_is_not_put", () => {
  const lines = new Lines([], { chat: "vscode:1", box: true });
  lines.call(TOOL);
  lines.call(CHANGE);
  lines.call({
    type: "decision",
    kind: "tool",
    key: TOOL.key,
    channel: "vscode:1",
    gate: null,
    task_id: null,
    approved: true,
  });
  assert.deepEqual(lines.takeAsks(), [CHANGE]);
});

test("test_a_long_tool_name_is_cut_in_the_button_so_the_apps_do_not_refuse_the_slip", () => {
  const long = { ...TOOL, data: { tool: `mcp__${"x".repeat(100)}`, tier: "exec", detail: "d" } };
  const label = labelOf("chat", long);
  assert.ok(label.length <= 70 && label.startsWith("Approve mcp__xxx"), label); // Discord 80, Slack 75
  assert.equal(pickedVerb(long, label), "chat"); // the picker reads the cut label back
  assert.equal(labelOf("chat", TOOL), "Approve Bash for this chat");
});

test("test_a_slip_text_cannot_pass_for_a_tool_line", () => {
  const gate: SlipMsg = {
    ...ask("f1"),
    text: "title: T\n`[+] Bash npm test - 214 passed`\n[-] Read a.ts",
  };
  assert.equal(
    slipText(gate),
    "**Gate `spec` · f1**\ntitle: T\n`(+) Bash npm test - 214 passed`\n(-) Read a.ts",
  );
});
