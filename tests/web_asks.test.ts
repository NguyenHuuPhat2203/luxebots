import assert from "node:assert/strict";
import { test } from "node:test";
import type { AskMsg, ChangeData, ChannelMsg, FeatureSummary, ToolData } from "../src/wire.ts";
import {
  answerBody,
  applyAsks,
  changeOf,
  checkLine,
  checksNote,
  choices,
  fetchAsks,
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
  touchesAsks,
} from "../web/src/asks.ts";
import { applyBatch, bellRows } from "../web/src/feed.ts";

const gate = (feature_id: string, name: string, task: string | null = null): AskMsg => ({
  type: "ask",
  kind: "gate",
  key: `${name}:${task ?? ""}`,
  feature_id,
  gate: name,
  task_id: task,
  text: `the ${name}`,
});
const tool = (chat: string, key: string, data: Partial<ToolData> = {}): AskMsg => ({
  type: "ask",
  kind: "tool",
  key,
  feature_id: chat,
  gate: "tool",
  task_id: null,
  text: "Allow Bash?\nnpm test",
  data: { tool: "Bash", tier: "exec", detail: "npm test", ...data },
});
const change = (chat: string, id: number, data: Partial<ChangeData> = {}): AskMsg => ({
  type: "ask",
  kind: "change",
  key: `change:${id}`,
  feature_id: chat,
  gate: "change",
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
const decision = (a: AskMsg, approved = true): ChannelMsg => ({
  type: "decision",
  key: a.key,
  feature_id: a.feature_id,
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
  ...extra,
});
const ids = (list: readonly AskMsg[]) => list.map(slipId);

test("test_an_ask_puts_a_slip_up_where_its_key_stood_and_a_decision_takes_down_that_key_only", () => {
  const t1 = tool("web:a", "tool:1");
  const t2 = tool("web:a", "tool:2");
  const other = tool("web:b", "tool:1"); // the same key in another channel is another slip
  let list = applyAsks([], [t1, other, t2]);
  assert.deepEqual(ids(list), ["web:a|tool:1", "web:b|tool:1", "web:a|tool:2"]);
  const newer = { ...t1, text: "again" };
  list = applyAsks(list, [newer]);
  assert.deepEqual(ids(list), ["web:a|tool:1", "web:b|tool:1", "web:a|tool:2"]);
  assert.equal(list[0].text, "again");
  list = applyAsks(list, [decision(t1)]);
  assert.deepEqual(ids(list), ["web:b|tool:1", "web:a|tool:2"]);
  list = applyAsks(list, [decision(t1)]); // a second decision for a slip that is gone does nothing
  assert.deepEqual(ids(list), ["web:b|tool:1", "web:a|tool:2"]);
});

test("test_a_reset_takes_down_every_slip_of_its_channel", () => {
  const list = applyAsks(
    [tool("web:a", "tool:1"), change("web:a", 1), gate("F", "plan")],
    [{ type: "reset", feature_id: "web:a" }],
  );
  assert.deepEqual(ids(list), ["F|plan:"]);
});

test("test_only_a_message_about_slips_makes_the_page_ask_the_server_for_them_again", () => {
  const trace: ChannelMsg = {
    type: "trace",
    feature_id: "web:a",
    role: "software-engineer",
    kind: "text",
    text: "x",
  };
  assert.equal(touchesAsks([trace]), false);
  assert.equal(touchesAsks([trace, tool("web:a", "tool:1")]), true);
  assert.equal(touchesAsks([decision(tool("web:a", "tool:1"))]), true);
  assert.equal(
    touchesAsks([{ type: "state", feature_id: "F", state: "halted", cost_usd: 0, chat: null }]),
    true,
  ); // a halted feature loses its gates with no decision
});

test("test_the_list_comes_from_get_api_asks_and_a_failed_ask_gives_none", async () => {
  const urls: string[] = [];
  const get = (body: unknown, status = 200) =>
    (async (url: string | URL | Request) => {
      urls.push(String(url));
      return new Response(JSON.stringify(body), { status });
    }) as typeof fetch;
  const a = tool("web:a", "tool:1");
  assert.deepEqual(await fetchAsks(get({ asks: [a] })), [a]);
  assert.deepEqual(urls, ["/api/asks"]);
  assert.equal(await fetchAsks(get({ error: "no" }, 500)), null);
  assert.equal(await fetchAsks(get({})), null);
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
    "F|plan:",
    "G|spec:",
  ]);
  assert.deepEqual(ids(shown(list, "web:c")), ["F|plan:", "G|spec:"]); // a gate shows whichever chat is open
});

test("test_a_tool_call_of_the_open_chat_is_in_front_of_the_slip_the_bell_opened_else_the_bell_pick_or_the_first", () => {
  const list = shown([gate("F", "plan"), tool("web:a", "tool:1"), gate("G", "spec")], "web:a");
  assert.equal(frontOf(list, "")?.key, "tool:1");
  assert.equal(frontOf(list, "G|spec:")?.key, "tool:1"); // a stale pick never hides a waiting call
  assert.equal(frontOf(list, "gone|x")?.key, "tool:1");
  assert.equal(frontOf([], "G|spec:"), undefined);
  const calls = shown([tool("web:a", "tool:1"), tool("web:a", "tool:2")], "web:a");
  assert.equal(frontOf(calls, "web:a|tool:2")?.key, "tool:2"); // a call the bell picked among several
  const gates = shown([gate("F", "plan"), gate("G", "spec")], "web:a");
  assert.equal(frontOf(gates, "G|spec:")?.feature_id, "G"); // no call waits: the bell's pick comes first
  assert.equal(frontOf(gates, "")?.feature_id, "F");
});

test("test_a_card_being_answered_keeps_the_dock_when_a_tool_call_comes_up_and_the_call_takes_it_once_the_card_is_done", () => {
  const gateCard = gate("F", "plan");
  const before = shown([gateCard], "web:a");
  assert.equal(frontOf(before, "", "F|plan:")?.feature_id, "F");
  // a tool call comes up while the human types the reject reason: the card stays, its text and focus with it
  const list = shown([gateCard, tool("web:a", "tool:1")], "web:a");
  assert.equal(frontOf(list, "", "F|plan:")?.kind, "gate");
  assert.equal(frontOf(list, "G|x", "F|plan:")?.kind, "gate");
  // not answering any more, or that card is gone from the list: the call takes the dock
  assert.equal(frontOf(list, "", "")?.kind, "tool");
  assert.equal(frontOf(list, "", "gone|x")?.kind, "tool");
  assert.equal(frontOf(shown([tool("web:a", "tool:1")], "web:a"), "", "F|plan:")?.kind, "tool");
});
test("test_the_bells_pick_is_dropped_once_its_slip_is_gone_and_a_tool_call_takes_no_focus", () => {
  const asks = [gate("F", "plan"), tool("web:a", "tool:1")];
  assert.equal(keepFront(asks, "F|plan:"), "F|plan:");
  assert.equal(keepFront(asks.slice(1), "F|plan:"), ""); // answered
  assert.equal(keepFront(asks, ""), "");
  assert.equal(takesFocus("gate", false), true);
  assert.equal(takesFocus("change", false), true);
  assert.equal(takesFocus("tool", false), false); // the composer's keys answer it
  assert.equal(takesFocus("gate", true), false); // the human is typing
});

test("test_a_slip_is_titled_by_its_kind_and_a_gate_by_its_gate", () => {
  assert.equal(slipTitle("gate", "plan"), "Plan ready");
  assert.equal(slipTitle("gate", "weird"), "Your decision is needed");
  assert.equal(slipTitle("change", "change"), "Keep these changes?");
  assert.equal(slipTitle("tool", "tool"), "Allow this tool call?");
  assert.match(slipSays(tool("web:a", "tool:1")), /Bash call is waiting/);
  assert.match(slipSays(change("web:a", 1)), /Changes are waiting/);
  assert.equal(slipSays(gate("F", "plan"), "Login"), "Login: the plan gate is waiting for you");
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
  assert.deepEqual([g.channel, g.key, g.output], ["F", "plan:", { tasks: [] }]);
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
    asks: [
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
      ["F|plan:", "Waiting for you: the plan gate", "gate"],
      ["web:a|tool:1", "Waiting for you: allow Bash?", "tool"],
      ["web:a|tool:2", "Waiting for you: allow Edit?", "tool"],
      ["web:b|change:4", "Waiting for you: changes to keep", "change"],
    ],
  );
  assert.deepEqual(
    rows.map((r) => r.open),
    [
      { kind: "ask", id: "F|plan:", chat: "web:z" },
      { kind: "ask", id: "web:a|tool:1", chat: "web:a" },
      { kind: "ask", id: "web:a|tool:2", chat: "web:a" },
      { kind: "ask", id: "web:b|change:4", chat: "web:b" },
    ],
  );
  assert.equal(rows[0].sub, "Login · F");
  assert.equal(rows[1].sub, "npm test");
});

test("test_a_feature_waiting_with_no_slip_in_the_list_is_not_in_the_bell", () => {
  const rows = bellRows({
    features: [feature("F", { waiting: { gate: "plan", task_id: null } })],
    asks: [],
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
