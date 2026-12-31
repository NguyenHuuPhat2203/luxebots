import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChannelMessage, SlipMessage } from "../src/core/wire.ts";
import { pickedVerb, slipQuestion } from "../src/server/editor/picker.ts";
import { answerOf, ChatTranscriber, labelOf, slipText, verbs } from "../src/server/lines.ts";

const ask = (fid: string, gate = "spec"): SlipMessage => ({
  type: "ask",
  kind: "gate",
  key: `${gate}:`,
  channel: fid,
  gate,
  text: "title: T",
  taskId: null,
});

test("test_lines_hand_over_the_slips_they_kept_follow_a_feature_and_set_the_editors_usage", () => {
  {
    const lines = new ChatTranscriber(["f1"], { box: true });
    lines.textOf(ask("f1"));
    lines.textOf(ask("f1", "plan"));
    assert.deepEqual(
      lines.asks.map((a) => a.gate),
      ["spec", "plan"],
    );
    const taken = lines.takeAsks();
    assert.deepEqual(
      taken.map((a) => a.gate),
      ["spec", "plan"],
    );
    assert.deepEqual(lines.takeAsks(), []);
    lines.requeue({ ...taken[0], rejecting: true });
    assert.deepEqual(lines.takeAsks(), [{ ...taken[0], rejecting: true }]);
  }

  {
    const lines = new ChatTranscriber([], { chat: "vscode:1" });
    assert.equal(lines.textOf(ask("f1")), null);
    lines.watch("f1");
    assert.ok(lines.textOf(ask("f1"))?.includes("Gate `spec` · f1"));
    const state: ChannelMessage = {
      type: "state",
      channel: "f2",
      state: "spec_drafting",
      costUsd: 0,
      chat: "vscode:1",
    };
    lines.textOf(state);
    assert.deepEqual([...lines.featureIds].sort(), ["f1", "f2"]);
  }

  {
    const given = new Set(["f1"]);
    const lines = new ChatTranscriber(given, { chat: "vscode:1" });
    lines.watch("f2");
    assert.deepEqual([...given], ["f1"]);
  }

  {
    const lines = new ChatTranscriber([], { chat: "vscode:1" });
    lines.textOf({
      type: "trace",
      channel: "vscode:1",
      role: "software-engineer",
      kind: "result",
      text: "$0.01",
      input: { contextTokens: 120, outputTokens: 30 },
    });
    assert.deepEqual([lines.usage.contextTokens, lines.usage.outputTokens], [120, 30]);
  }
});

const CHANGE: SlipMessage = {
  type: "ask",
  kind: "change",
  key: "change:2",
  channel: "vscode:1",
  gate: null,
  text: "Change #2: 1 file (+1 -0), 1 turn\n- a.txt (+1 -0)",
  taskId: null,
};
const TOOL: SlipMessage = {
  type: "ask",
  kind: "tool",
  key: "tool:ab12cd34",
  channel: "vscode:1",
  gate: null,
  text: "Allow Bash?\nnpm test",
  taskId: null,
  data: { tool: "Bash", tier: "exec", detail: "npm test" },
};

test("test_a_slip_is_drawn_by_its_kind_cut_to_the_buttons_limit_and_never_passes_for_a_tool_line", () => {
  {
    const lines = new ChatTranscriber([], { chat: "vscode:1" });
    const change = lines.textOf(CHANGE) ?? "";
    assert.ok(change.includes("**Change #2: 1 file (+1 -0), 1 turn**\n- a.txt (+1 -0)"), change);
    assert.ok(
      change.includes("`/approve` keeps it") && change.includes("`/reject <what to change>`"),
    );
    const tool = lines.textOf(TOOL) ?? "";
    assert.ok(tool.includes("**Allow Bash?**\n```\nnpm test\n```"), tool);
    assert.ok(tool.includes("`/approve` lets it run") && tool.includes("`/reject <why>`"));
    for (const text of [change, tool]) {
      assert.ok(!text.includes("Gate"), text);
      assert.ok(!text.includes("/approve vscode:1"), text);
      assert.ok(!text.includes("Reply here"), text);
    }
    const boxed = new ChatTranscriber([], { chat: "vscode:1", box: true });
    assert.ok(!(boxed.textOf(TOOL) as string).includes("/approve"));
    assert.deepEqual(boxed.asks, [TOOL]);
  }

  {
    const lines = new ChatTranscriber([], { chat: "vscode:1", box: true });
    lines.textOf(TOOL);
    lines.textOf(CHANGE);
    lines.textOf({
      type: "decision",
      kind: "tool",
      key: TOOL.key,
      channel: "vscode:1",
      gate: null,
      taskId: null,
      approved: true,
    });
    assert.deepEqual(lines.takeAsks(), [CHANGE]);
  }

  {
    const long = { ...TOOL, data: { tool: `mcp__${"x".repeat(100)}`, tier: "exec", detail: "d" } };
    const label = labelOf("chat", long);
    assert.ok(label.length <= 70 && label.startsWith("Approve mcp__xxx"), label);
    assert.equal(pickedVerb(long, label), "chat");
    assert.equal(labelOf("chat", TOOL), "Approve Bash for this chat");
  }

  {
    const gate: SlipMessage = {
      ...ask("f1"),
      text: "title: T\n`[+] Bash npm test - 214 passed`\n[-] Read a.ts",
    };
    assert.equal(
      slipText(gate),
      "**Gate `spec` · f1**\ntitle: T\n`(+) Bash npm test - 214 passed`\n(-) Read a.ts",
    );
  }
});

test("test_a_fork_title_and_a_notice_are_italic_lines_a_list_stays_markdown_and_a_verb_says_whether_it_is_approved", () => {
  const lines = new ChatTranscriber(new Set(), { chat: "web:1" });
  const message = (fields: object): ChannelMessage => fields as ChannelMessage;
  assert.equal(
    lines.textOf(message({ type: "fork", channel: "web:1", title: "fork: first" })),
    "\n*fork: first*\n",
  );
  assert.equal(
    lines.textOf(message({ type: "notify", channel: "web:1", text: "stopped" })),
    "\n*stopped*\n",
  );
  assert.equal(lines.textOf(message({ type: "notify", channel: "web:1" })), "\n**\n");
  assert.equal(
    lines.textOf(message({ type: "notify", channel: "web:1", text: "- a\n- b" })),
    "\n- a\n- b\n",
  );
  assert.equal(lines.textOf(message({ type: "fork", channel: "other", title: "not ours" })), null);
  assert.equal(lines.textOf(message({ type: "unknown", channel: "web:1" })), null);
  for (const [verb, want] of [
    ["approve", { approved: true, scope: "once" }],
    ["chat", { approved: true, scope: "chat" }],
    ["reject", { approved: false, scope: "once" }],
    ["deny", { approved: false, scope: "once" }],
  ] as const) {
    assert.deepEqual(answerOf(verb), want, verb);
  }
});

test("test_a_call_allowed_once_only_is_offered_no_grant_for_the_chat_in_any_window", () => {
  const once: SlipMessage = {
    ...TOOL,
    data: { tool: "Bash", tier: "exec", detail: "d", once: true },
  };
  assert.deepEqual(verbs(once), ["approve", "deny"]);
  assert.equal(pickedVerb(once, "Approve Bash for this chat"), null);
  assert.deepEqual(
    slipQuestion(once).questions[0].options?.map((option) => option.label),
    ["Approve", "Deny"],
  );
  assert.ok(slipText(once).includes("npm test") || slipText(once).includes("Allow Bash"));
});
