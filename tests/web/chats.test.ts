import assert from "node:assert/strict";
import { test } from "node:test";
import type { Chat, FeatureSummary, SlipMsg } from "../../src/core/wire.ts";
import {
  chatName,
  exportHref,
  forkable,
  groupChats,
  sourceLabel,
  waitingChats,
  waitingSlips,
} from "../../web/src/chats.ts";

// 2026-11-24 15:00 local time
const NOW = new Date(2026, 10, 24, 15, 0, 0).getTime() / 1000;
const at = (daysAgo: number, hour = 9) => {
  const d = new Date(2026, 10, 24 - daysAgo, hour, 0, 0);
  return d.getTime() / 1000;
};
const chat = (id: string, updated: number, extra: Partial<Chat> = {}): Chat => ({
  id,
  title: id,
  updated,
  cost_usd: 0,
  source: "web",
  running: false,
  ...extra,
});
const none = new Set<string>();
const group = (
  chats: Chat[],
  p: { selected?: string; waiting?: Set<string>; running?: Set<string> } = {},
) =>
  groupChats({
    chats,
    selected: p.selected ?? chats[0]?.id ?? "",
    waiting: p.waiting ?? none,
    running: p.running ?? none,
    now: NOW,
  });
const ids = (s: { rows: { id: string }[] }) => s.rows.map((r) => r.id);
const feature = (id: string, extra: Partial<FeatureSummary> = {}): FeatureSummary => ({
  id,
  title: "",
  state: "running",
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
const tool = (chat: string, key = "t1"): SlipMsg => ({
  type: "ask",
  kind: "tool",
  key,
  channel: chat,
  gate: null,
  task_id: null,
  text: "Allow Bash?",
  data: { tool: "Bash", tier: "exec", detail: "npm test" },
});
const gate = (channel: string, name = "spec"): SlipMsg => ({
  type: "ask",
  kind: "gate",
  key: `gate:${name}:`,
  channel,
  gate: name,
  task_id: null,
  text: `the ${name}`,
});

test("test_chats_group_by_the_day_of_their_last_line_newest_first", () => {
  const { sections } = group([
    chat("old", at(9)),
    chat("a", at(0, 8)),
    chat("y", at(1, 20)),
    chat("b", at(0, 14)),
    chat("last-week", at(2, 0)),
  ]);
  assert.deepEqual(
    sections.map((s) => [s.label, ids(s)]),
    [
      ["Today", ["b", "a"]],
      ["Yesterday", ["y"]],
      ["Earlier", ["last-week", "old"]],
    ],
  );
});

test("test_a_chat_with_no_dated_line_is_earlier", () => {
  const { sections } = group([chat("none", 0)]);
  assert.deepEqual(
    sections.map((s) => s.label),
    ["Earlier"],
  );
});

test("test_a_chat_with_a_slip_waiting_is_under_needs_you_whatever_the_day_and_a_running_one_under_running", () => {
  const { sections } = group(
    [chat("a", at(0)), chat("b", at(5)), chat("c", at(3)), chat("d", at(0, 12))],
    { waiting: new Set(["b", "d"]), running: new Set(["c", "d"]) },
  );
  assert.deepEqual(
    sections.map((s) => [s.label, ids(s)]),
    [
      ["Needs you", ["d", "b"]], // a waiting chat that also runs is listed once, under Needs you
      ["Running", ["c"]],
      ["Today", ["a"]],
    ],
  );
  const d = sections[0].rows[0];
  assert.equal(d.waiting, true);
  assert.equal(d.running, true); // the row still shows that it runs
});

test("test_running_is_what_the_server_says_or_this_page_knows", () => {
  const { sections } = group([chat("a", at(0), { running: true }), chat("b", at(0, 7))], {
    running: new Set(["b"]),
  });
  assert.deepEqual(
    sections.map((s) => [s.label, ids(s)]),
    [["Running", ["a", "b"]]],
  );
});

test("test_inbox_and_routines_are_pinned_last_in_that_order_and_in_no_group", () => {
  const { sections, pinned } = group([
    chat("web:routines", at(0, 13)),
    chat("a", at(0, 8)),
    chat("web:inbox", at(0, 12)),
  ]);
  assert.deepEqual(sections.map(ids), [["a"]]);
  assert.deepEqual(
    pinned.map((r) => [r.id, r.name]),
    [
      ["web:inbox", "Inbox"],
      ["web:routines", "Routines"],
    ],
  );
});

test("test_the_open_chat_the_server_does_not_know_yet_is_a_new_chat_in_today", () => {
  const { sections } = group([chat("a", at(1))], { selected: "web:abcd1234" });
  assert.deepEqual(
    sections.map((s) => [s.label, ids(s)]),
    [
      ["Today", ["web:abcd1234"]],
      ["Yesterday", ["a"]],
    ],
  );
  assert.equal(sections[0].rows[0].name, "New chat");
  assert.equal(sections[0].rows[0].selected, true);
  assert.equal(group([chat("a", at(1))], { selected: "a" }).sections.length, 1); // a known one adds nothing
});

test("test_a_chat_is_named_by_its_first_line_or_its_feed_or_untitled", () => {
  assert.equal(chatName({ id: "web:1", title: "fix the bug" }), "fix the bug");
  assert.equal(chatName({ id: "web:1", title: "" }), "Untitled");
  assert.equal(chatName({ id: "", title: "" }), "Web");
  assert.equal(chatName({ id: "web:inbox", title: "ignored" }), "Inbox");
  assert.equal(chatName({ id: "web:routines", title: "" }), "Routines");
});

test("test_the_source_is_named_unless_it_is_the_web_and_the_terminal_is_called_terminal", () => {
  assert.equal(sourceLabel("web"), "");
  assert.equal(sourceLabel(null), "");
  assert.equal(sourceLabel(""), "");
  assert.equal(sourceLabel("vscode"), "VS Code");
  assert.equal(sourceLabel("telegram"), "Telegram");
  assert.equal(sourceLabel("discord"), "Discord");
  assert.equal(sourceLabel("slack"), "Slack");
  assert.equal(sourceLabel("tui"), "Terminal");
  const row = group([chat("tui:0a1b2c3d", at(0), { source: "tui" })]).sections[0].rows[0];
  assert.equal(row.source, "Terminal");
});

test("test_a_slip_waits_in_the_chat_it_names_and_a_gate_in_the_chat_its_feature_answers_to", () => {
  const features = [feature("f1", { chat: "web:a" }), feature("f2")];
  const w = waitingChats([tool("web:b"), gate("f1"), gate("f2")], features);
  assert.deepEqual([...w].sort(), ["web:a", "web:b"]); // f2 answers to no chat
});

test("test_every_slip_of_the_project_is_listed_for_the_work_pane_with_the_chat_it_opens", () => {
  const features = [
    feature("f1", { title: "Add login", chat: "web:a" }),
    feature("f2", { title: "Orphan" }),
  ];
  const chats = [{ id: "web:b", title: "run the tests" }];
  const needs = waitingSlips([tool("web:b"), gate("f1", "plan"), gate("f2")], features, chats);
  assert.deepEqual(
    needs.map((n) => [n.head, n.sub, n.chat]),
    [
      ["Allow this tool call?", "run the tests", "web:b"],
      ["Plan ready", "Add login · f1", "web:a"],
      ["Spec ready", "Orphan · f2", null],
    ],
  );
  assert.equal(new Set(needs.map((n) => n.id)).size, 3);
  assert.deepEqual(waitingSlips([], features, chats), []);
});

test("test_only_the_webs_and_the_terminals_own_chats_can_be_forked", () => {
  for (const id of ["", "web:1a2b3c4d", "tui:1a2b3c4d"]) assert.equal(forkable(id), true, id);
  for (const id of [
    "vscode:1a2b3c4d",
    "telegram:7",
    "discord:9",
    "slack:D1",
    "3fa85f64",
    "inbox",
  ]) {
    assert.equal(forkable(id), false, id);
  }
});

test("test_the_export_link_names_the_chat_in_a_form_the_server_reads_and_raw_only_when_asked", () => {
  assert.equal(
    exportHref("web:ab12", "md", false),
    "/api/export?channel=web%3Aab12&format=md&raw=0",
  );
  assert.equal(exportHref("", "html", true), "/api/export?channel=&format=html&raw=1");
  assert.equal(
    exportHref("telegram:1-2&x=y", "md", false),
    "/api/export?channel=telegram%3A1-2%26x%3Dy&format=md&raw=0",
  );
});
