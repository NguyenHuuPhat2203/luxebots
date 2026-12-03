import assert from "node:assert/strict";
import { test } from "node:test";
import type {
  ChangeData,
  ChannelMsg,
  FeatureSummary,
  SlipMsg,
  ToolData,
} from "../../src/core/wire.ts";
import { applyBatch, bellRows } from "../../web/src/feed.ts";
import {
  answerBody,
  applySlips,
  changeOf,
  checkLine,
  checksNote,
  choices,
  fetchSlips,
  frontOf,
  headFeature,
  keepFront,
  oneLine,
  reasonRequired,
  shown,
  slipId,
  slipSays,
  slipTitle,
  takesFocus,
  toolOf,
  touchesSlips,
} from "../../web/src/slips.ts";

const gate = (channel: string, name: string, task: string | null = null): SlipMsg => ({
  type: "ask",
  kind: "gate",
  key: `gate:${name}:${task ?? ""}`,
  channel,
  gate: name,
  task_id: task,
  text: `the ${name}`,
});
const tool = (chat: string, key: string, data: Partial<ToolData> = {}): SlipMsg => ({
  type: "ask",
  kind: "tool",
  key,
  channel: chat,
  gate: null,
  task_id: null,
  text: "Allow Bash?\nnpm test",
  data: { tool: "Bash", tier: "exec", detail: "npm test", ...data },
});
const change = (chat: string, id: number, data: Partial<ChangeData> = {}): SlipMsg => ({
  type: "ask",
  kind: "change",
  key: `change:${id}`,
  channel: chat,
  gate: null,
  task_id: null,
  text: `Change #${id}: 1 file (+2 -1), 1 turn`,
  data: {
    id,
    files: [{ file: "a.ts", added: 2, removed: 1 }],
    held: [],
    hints: [],
    checks: [{ name: "tests", ok: true }],
    rounds: 1,
    turns: 1,
    ...data,
  },
});
const decision = (a: SlipMsg, approved = true): ChannelMsg => ({
  type: "decision",
  kind: a.kind,
  key: a.key,
  channel: a.channel,
  gate: a.gate,
  task_id: a.task_id,
  approved,
});
const feature = (id: string, extra: Partial<FeatureSummary> = {}): FeatureSummary => ({
  id,
  title: "",
  state: "spec",
  halted: "",
  waiting: null,
  chat: null,
  cost_usd: 0,
  fix_round: 0,
  model: "",
  effort: "",
  tasks: [],
  sessions: {},
  branch: null,
  pr: null,
  ...extra,
});
const ids = (list: readonly SlipMsg[]) => list.map(slipId);

test("test_an_ask_puts_a_slip_up_where_its_key_stood_and_a_decision_takes_down_that_key_only", () => {
  const t1 = tool("web:a", "tool:1");
  const t2 = tool("web:a", "tool:2");
  const other = tool("web:b", "tool:1"); // the same key in another channel is another slip
  let list = applySlips([], [t1, other, t2]);
  assert.deepEqual(ids(list), ["web:a|tool:1", "web:b|tool:1", "web:a|tool:2"]);
  const newer = { ...t1, text: "again" };
  list = applySlips(list, [newer]);
  assert.deepEqual(ids(list), ["web:a|tool:1", "web:b|tool:1", "web:a|tool:2"]);
  assert.equal(list[0].text, "again");
  list = applySlips(list, [decision(t1)]);
  assert.deepEqual(ids(list), ["web:b|tool:1", "web:a|tool:2"]);
  list = applySlips(list, [decision(t1)]); // a second decision for a slip that is gone does nothing
  assert.deepEqual(ids(list), ["web:b|tool:1", "web:a|tool:2"]);
});

test("test_a_reset_takes_down_every_slip_of_its_channel", () => {
  const list = applySlips(
    [tool("web:a", "tool:1"), change("web:a", 1), gate("F", "plan")],
    [{ type: "reset", channel: "web:a" }],
  );
  assert.deepEqual(ids(list), ["F|gate:plan:"]);
});

test("test_only_a_message_about_slips_makes_the_page_ask_the_server_for_them_again", () => {
  const trace: ChannelMsg = {
    type: "trace",
    channel: "web:a",
    role: "software-engineer",
    kind: "text",
    text: "x",
  };
  assert.equal(touchesSlips([trace]), false);
  assert.equal(touchesSlips([trace, tool("web:a", "tool:1")]), true);
  assert.equal(touchesSlips([decision(tool("web:a", "tool:1"))]), true);
  assert.equal(
    touchesSlips([{ type: "state", channel: "F", state: "halted", cost_usd: 0, chat: null }]),
    true,
  ); // a halted feature loses its gates with no decision
});

test("test_the_list_comes_from_get_api_slips_and_a_failed_request_gives_none", async () => {
  const urls: string[] = [];
  const get = (body: unknown, status = 200) =>
    (async (url: string | URL | Request) => {
      urls.push(String(url));
      return new Response(JSON.stringify(body), { status });
    }) as typeof fetch;
  const a = tool("web:a", "tool:1");
  assert.deepEqual(await fetchSlips(get({ slips: [a] })), [a]);
  assert.deepEqual(urls, ["/api/slips"]);
  assert.equal(await fetchSlips(get({ error: "no" }, 500)), null);
  assert.equal(await fetchSlips(get({})), null);
});

test("test_the_open_chat_shows_its_tool_calls_then_its_change_then_every_gate_and_not_another_chats_slips", () => {
  const list = [
    gate("F", "plan"),
    change("web:a", 1),
    tool("web:b", "tool:9"),
    tool("web:a", "tool:1"),
    change("web:b", 2),
    gate("G", "spec"),
  ];
  assert.deepEqual(ids(shown(list, "web:a")), [
    "web:a|tool:1",
    "web:a|change:1",
    "F|gate:plan:",
    "G|gate:spec:",
  ]);
  assert.deepEqual(ids(shown(list, "web:c")), ["F|gate:plan:", "G|gate:spec:"]); // a gate shows whichever chat is open
});

test("test_a_tool_call_of_the_open_chat_is_in_front_of_the_slip_the_bell_opened_else_the_bell_pick_or_the_first", () => {
  const list = shown([gate("F", "plan"), tool("web:a", "tool:1"), gate("G", "spec")], "web:a");
  assert.equal(frontOf(list, "")?.key, "tool:1");
  assert.equal(frontOf(list, "G|gate:spec:")?.key, "tool:1"); // a stale pick never hides a waiting call
  assert.equal(frontOf(list, "gone|x")?.key, "tool:1");
  assert.equal(frontOf([], "G|gate:spec:"), undefined);
  const calls = shown([tool("web:a", "tool:1"), tool("web:a", "tool:2")], "web:a");
  assert.equal(frontOf(calls, "web:a|tool:2")?.key, "tool:2"); // a call the bell picked among several
  const gates = shown([gate("F", "plan"), gate("G", "spec")], "web:a");
  assert.equal(frontOf(gates, "G|gate:spec:")?.channel, "G"); // no call waits: the bell's pick comes first
  assert.equal(frontOf(gates, "")?.channel, "F");
});

test("test_a_card_being_answered_keeps_the_dock_when_a_tool_call_comes_up_and_the_call_takes_it_once_the_card_is_done", () => {
  const gateCard = gate("F", "plan");
  const before = shown([gateCard], "web:a");
  assert.equal(frontOf(before, "", "F|gate:plan:")?.channel, "F");
  // a tool call comes up while the human types the reject reason: the card stays, its text and focus with it
  const list = shown([gateCard, tool("web:a", "tool:1")], "web:a");
  assert.equal(frontOf(list, "", "F|gate:plan:")?.kind, "gate");
  assert.equal(frontOf(list, "G|x", "F|gate:plan:")?.kind, "gate");
  // not answering any more, or that card is gone from the list: the call takes the dock
  assert.equal(frontOf(list, "", "")?.kind, "tool");
  assert.equal(frontOf(list, "", "gone|x")?.kind, "tool");
  assert.equal(
    frontOf(shown([tool("web:a", "tool:1")], "web:a"), "", "F|gate:plan:")?.kind,
    "tool",
  );
});
test("test_the_bells_pick_is_dropped_once_its_slip_is_gone_and_a_tool_call_takes_no_focus", () => {
  const asks = [gate("F", "plan"), tool("web:a", "tool:1")];
  assert.equal(keepFront(asks, "F|gate:plan:"), "F|gate:plan:");
  assert.equal(keepFront(asks.slice(1), "F|gate:plan:"), ""); // answered
  assert.equal(keepFront(asks, ""), "");
  assert.equal(takesFocus("gate", false), true);
  assert.equal(takesFocus("change", false), true);
  assert.equal(takesFocus("tool", false), false); // the composer's keys answer it
  assert.equal(takesFocus("gate", true), false); // the human is typing
});

test("test_a_slip_is_titled_by_its_kind_and_a_gate_by_its_gate", () => {
  assert.equal(slipTitle(gate("F", "plan")), "Plan ready");
  assert.equal(slipTitle(gate("F", "weird")), "Your decision is needed");
  assert.equal(slipTitle(change("web:a", 1)), "Keep these changes?");
  assert.equal(slipTitle(tool("web:a", "tool:1")), "Allow this tool call?");
  assert.match(
    slipSays(tool("web:a", "tool:1")),
    /Allow this tool call\? - A Bash call is waiting/,
  );
  assert.match(slipSays(change("web:a", 1)), /Keep these changes\? - Changes are waiting/);
  assert.equal(
    slipSays(gate("F", "plan"), "Login"),
    "Plan ready - Login: the plan gate is waiting for you",
  );
});

test("test_a_tool_slip_offers_approve_approve_the_tool_for_this_chat_and_deny", () => {
  assert.deepEqual(choices(tool("web:a", "tool:1")), [
    { label: "Approve", approve: true },
    { label: "Approve Bash for this chat", approve: true, scope: "chat" },
    { label: "Deny", approve: false },
  ]);
  assert.deepEqual(
    choices(change("web:a", 1)).map((c) => c.label),
    ["Approve", "Reject"],
  );
  assert.deepEqual(
    choices(gate("F", "plan"), true).map((c) => c.label),
    ["Approve edited", "Reject"],
  );
});

test("test_a_denied_call_may_say_nothing_but_a_reject_must_say_what_to_change", () => {
  assert.equal(reasonRequired(tool("web:a", "tool:1")), false);
  assert.equal(reasonRequired(change("web:a", 1)), true);
  assert.equal(reasonRequired(gate("F", "plan")), true);
});

test("test_an_answer_goes_to_the_channel_and_key_of_its_slip", () => {
  assert.deepEqual(answerBody(change("web:a", 3), { approved: false, reason: "smaller" }), {
    channel: "web:a",
    key: "change:3",
    approved: false,
    reason: "smaller",
    output: undefined,
    scope: undefined,
  });
  const t = answerBody(tool("web:a", "tool:1"), { approved: true, reason: "", scope: "chat" });
  assert.equal(t.scope, "chat");
  assert.equal(t.reason, undefined); // an empty reason is not sent
  const g = answerBody(gate("F", "plan"), { approved: true, reason: "", output: { tasks: [] } });
  assert.deepEqual([g.channel, g.key, g.output], ["F", "gate:plan:", { tasks: [] }]);
});

test("test_a_slips_data_is_read_as_its_kind_and_no_other", () => {
  assert.equal(toolOf(tool("web:a", "tool:1"))?.tool, "Bash");
  assert.equal(toolOf(change("web:a", 1)), null);
  assert.equal(changeOf(change("web:a", 1))?.files[0].file, "a.ts");
  assert.equal(changeOf(tool("web:a", "tool:1")), null);
  assert.equal(changeOf(gate("F", "plan")), null);
});

test("test_a_calls_detail_shows_as_one_line_and_says_when_there_is_more", () => {
  assert.deepEqual(oneLine("npm test"), { line: "npm test", more: false });
  assert.deepEqual(oneLine("\n  ls\nrm -rf x"), { line: "ls", more: true });
  const cut = oneLine("x".repeat(300), 10);
  assert.deepEqual([cut.line, cut.more], [`${"x".repeat(9)}…`, true]);
});

test("test_the_checks_of_a_change_read_in_words", () => {
  assert.equal(checkLine({ name: "tests", ok: true }), "tests: passed");
  assert.equal(checkLine({ name: "lint", ok: false }), "lint: failed");
  assert.equal(checkLine({ name: "build", ok: null }), "build: not run");
  const d = changeOf(change("web:a", 1, { rounds: 2 }));
  assert.equal(d && checksNote(d), "Checks, round 2:");
  const none = changeOf(change("web:a", 1, { rounds: 0, checks: [] }));
  assert.equal(none && checksNote(none), "No checks ran on it.");
});

test("test_no_checks_ran_is_said_only_when_no_round_ran", () => {
  const ran = changeOf(change("web:a", 1, { rounds: 1, checks: [] }));
  assert.equal(ran && checksNote(ran), "Checks, round 1: none declared.");
  const none = changeOf(change("web:a", 1, { rounds: 0, checks: [] }));
  assert.equal(none && checksNote(none), "No checks ran on it.");
});

test("test_a_slips_head_names_the_feature_only_for_a_gate_of_another_chats_feature", () => {
  const own = ["F1"];
  assert.equal(headFeature(gate("F1", "plan"), own), undefined); // this chat's feature
  assert.equal(headFeature(gate("F2", "plan"), own), "F2"); // docked from another chat
  assert.equal(headFeature(change("web:a", 1), own), undefined);
  assert.equal(headFeature(change("web:a", 1), []), undefined);
});

test("test_the_bell_has_one_row_for_each_slip_waiting_and_opens_the_chat_that_holds_it", () => {
  const rows = bellRows({
    features: [
      feature("F", { title: "Login", chat: "web:z", waiting: { gate: "plan", task_id: null } }),
    ],
    slips: [
      gate("F", "plan"),
      tool("web:a", "tool:1"),
      tool("web:a", "tool:2", { tool: "Edit", detail: "src/a.ts" }),
      change("web:b", 4),
    ],
    notes: [],
    conns: null,
    seen: 0,
    acked: [],
  }).need;
  assert.deepEqual(
    rows.map((r) => [r.key, r.head, r.when]),
    [
      ["F|gate:plan:", "Plan ready", "gate"],
      ["web:a|tool:1", "Allow this tool call?", "tool"],
      ["web:a|tool:2", "Allow this tool call?", "tool"],
      ["web:b|change:4", "Keep these changes?", "change"],
    ],
  );
  assert.deepEqual(
    rows.map((r) => r.open),
    [
      { kind: "slip", id: "F|gate:plan:", chat: "web:z" },
      { kind: "slip", id: "web:a|tool:1", chat: "web:a" },
      { kind: "slip", id: "web:a|tool:2", chat: "web:a" },
      { kind: "slip", id: "web:b|change:4", chat: "web:b" },
    ],
  );
  assert.equal(rows[0].sub, "Login · F");
  assert.equal(rows[1].sub, "npm test");
});

test("test_a_feature_waiting_with_no_slip_in_the_list_is_not_in_the_bell", () => {
  const rows = bellRows({
    features: [feature("F", { waiting: { gate: "plan", task_id: null } })],
    slips: [],
    notes: [],
    conns: null,
    seen: 0,
    acked: [],
  });
  assert.deepEqual(rows.need, []);
});

test("test_a_tool_slip_is_no_line_of_the_transcript_and_a_change_slip_put_up_again_is_not_a_second_line", () => {
  const t = tool("web:a", "tool:1");
  assert.deepEqual(applyBatch([], [t]), []);
  const c = { ...change("web:a", 1), id: 7 };
  const once = applyBatch([], [c]);
  assert.equal(once.length, 1);
  assert.equal(applyBatch(once, [{ ...c, id: undefined }]).length, 1); // as it was
  assert.equal(applyBatch(once, [{ ...c, text: "Change #1: 2 files" }]).length, 2); // it changed
  // a gate asked again with the same words is a new line
  const g = gate("F", "plan");
  assert.equal(applyBatch(applyBatch([], [g]), [g]).length, 2);
});
