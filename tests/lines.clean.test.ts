import assert from "node:assert/strict";
import { test } from "node:test";
import { Lines } from "../src/ui/lines.ts";
import type { AskMsg, ChannelMsg } from "../src/wire.ts";

const ask = (fid: string, gate = "spec"): AskMsg => ({
  type: "ask",
  kind: "gate",
  key: `${gate}:`,
  feature_id: fid,
  gate,
  text: "title: T",
  task_id: null,
});

test("test_lines_hand_over_the_slips_they_kept_once_and_take_them_back_on_requeue", () => {
  const lines = new Lines(["f1"], "", true);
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
  const lines = new Lines([], "vscode:1");
  assert.equal(lines.call(ask("f1")), null); // not theirs yet
  lines.follow("f1");
  assert.ok(lines.call(ask("f1"))?.includes("Gate `spec` · f1"));
  const state: ChannelMsg = {
    type: "state",
    feature_id: "f2",
    state: "spec_drafting",
    cost_usd: 0,
    chat: "vscode:1",
  };
  lines.call(state);
  assert.deepEqual([...lines.fids].sort(), ["f1", "f2"]);
});

test("test_what_a_lines_is_given_to_follow_is_not_shared_with_the_caller", () => {
  const given = new Set(["f1"]);
  const lines = new Lines(given, "vscode:1");
  lines.follow("f2");
  assert.deepEqual([...given], ["f1"]);
});

test("test_a_result_trace_of_the_chat_sets_the_usage_the_editor_reports", () => {
  const lines = new Lines([], "vscode:1");
  lines.call({
    type: "trace",
    feature_id: "vscode:1",
    role: "software-engineer",
    kind: "result",
    text: "$0.01",
    input: { context_tokens: 120, output_tokens: 30 },
  });
  assert.deepEqual([lines.usage.context_tokens, lines.usage.output_tokens], [120, 30]);
});
