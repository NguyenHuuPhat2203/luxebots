import assert from "node:assert/strict";
import { test } from "node:test";
import type { Chat, FeatureSummary, SlipMessage } from "../../src/core/wire.ts";
import {
  type ChatStanding,
  chatName,
  exportHref,
  forkable,
  groupChats,
  sourceLabel,
  standings,
  unasked,
  waitingSlips,
} from "../../ui/src/chat_list.ts";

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
  costUsd: 0,
  source: "web",
  running: false,
  ...extra,
});
const none = new Set<string>();
const WAITS: ChatStanding = { say: "Plan is ready", who: "tech-lead", waiting: true, works: false };
const group = (
  chats: Chat[],
  p: { selected?: string; fresh?: boolean; waiting?: Set<string>; running?: Set<string> } = {},
) =>
  groupChats({
    chats,
    selected: p.selected ?? chats[0]?.id ?? "",
    fresh: p.fresh ?? false,
    standings: new Map([...(p.waiting ?? none)].map((id) => [id, WAITS])),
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
  costUsd: 0,
  fixRound: 0,
  model: "",
  effort: "",
  urgent: false,
  tasks: [],
  sessions: {},
  branch: null,
  pr: null,
  ...extra,
});
const tool = (chat: string, key = "t1"): SlipMessage => ({
  type: "ask",
  kind: "tool",
  key,
  channel: chat,
  gate: null,
  taskId: null,
  text: "Allow Bash?",
  data: { tool: "Bash", tier: "exec", detail: "npm test" },
});
const gate = (channel: string, name = "spec"): SlipMessage => ({
  type: "ask",
  kind: "gate",
  key: `gate:${name}:`,
  channel,
  gate: name,
  taskId: null,
  text: `the ${name}`,
});

test("test_chats_group_by_day_then_needs_you_and_running_come_first", () => {
  // chats group by the day of their last line newest first
  {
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
  }
  // a chat with no dated line is earlier
  {
    const { sections } = group([chat("none", 0)]);
    assert.deepEqual(
      sections.map((s) => s.label),
      ["Earlier"],
    );
  }
  // a chat with a slip waiting is under needs you whatever the day and a running one under running
  {
    const { sections } = group(
      [chat("a", at(0)), chat("b", at(5)), chat("c", at(3)), chat("d", at(0, 12))],
      { waiting: new Set(["b", "d"]), running: new Set(["c", "d"]) },
    );
    assert.deepEqual(
      sections.map((s) => [s.label, ids(s)]),
      [
        ["Needs you", ["d", "b"]], // a waiting chat that also runs is listed once, under Needs you
        ["Working", ["c"]],
        ["Today", ["a"]],
      ],
    );
    const d = sections[0].rows[0];
    assert.equal(d.waiting, true);
    assert.equal(d.running, true); // the row still shows that it runs
  }
  // running is what the server says or this page knows
  {
    const { sections } = group([chat("a", at(0), { running: true }), chat("b", at(0, 7))], {
      running: new Set(["b"]),
    });
    assert.deepEqual(
      sections.map((s) => [s.label, ids(s)]),
      [["Working", ["a", "b"]]],
    );
  }
  // the day boundaries are local midnights, to the second, and a tie keeps the order the server gave
  const midnight = new Date(2026, 10, 24, 0, 0, 0).getTime() / 1000;
  const yesterdayMidnight = new Date(2026, 10, 23, 0, 0, 0).getTime() / 1000;
  const edge = group([
    chat("t0", midnight),
    chat("y1", midnight - 1),
    chat("y0", yesterdayMidnight),
    chat("e1", yesterdayMidnight - 1),
    chat("tie-a", midnight + 5),
    chat("tie-b", midnight + 5),
  ]);
  assert.deepEqual(
    edge.sections.map((s) => [s.key, ids(s)]),
    [
      ["today", ["tie-a", "tie-b", "t0"]],
      ["yesterday", ["y1", "y0"]],
      ["earlier", ["e1"]],
    ],
  );
  // no chat at all: the open one only; a chat that is waiting and a chat that is not, with no title
  assert.deepEqual(group([], { selected: "web:x" }).sections.map(ids), [["web:x"]]);
  assert.deepEqual(group([], { selected: "" }).sections[0].rows[0].name, "New task");
  assert.equal(
    group([chat("é", at(0), { title: "Sửa lỗi đăng nhập" })]).sections[0].rows[0].name,
    "Sửa lỗi đăng nhập",
  );
});

test("test_inbox_routines_and_an_unknown_open_chat_sit_where_they_belong", () => {
  // inbox and routines are pinned last in that order and in no group
  {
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
  }
  // the open chat the server does not know yet is a new task in today
  {
    const { sections } = group([chat("a", at(1))], { selected: "web:abcd1234" });
    assert.deepEqual(
      sections.map((s) => [s.label, ids(s)]),
      [
        ["Today", ["web:abcd1234"]],
        ["Yesterday", ["a"]],
      ],
    );
    assert.equal(sections[0].rows[0].name, "New task");
    assert.equal(sections[0].rows[0].selected, true);
    assert.equal(group([chat("a", at(1))], { selected: "a" }).sections.length, 1); // a known one adds nothing
  }
});

test("test_a_chat_is_named_labelled_forked_and_exported_by_its_id", () => {
  assert.equal(chatName({ id: "web:1", title: "fix the bug" }), "fix the bug");
  assert.equal(chatName({ id: "web:1", title: "" }), "Untitled");
  assert.equal(chatName({ id: "", title: "" }), "Web");
  assert.equal(chatName({ id: "web:inbox", title: "ignored" }), "Inbox");
  assert.equal(chatName({ id: "web:routines", title: "" }), "Routines");
  // the source is named unless it is the web and the terminal is called terminal
  {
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
  }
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
  assert.equal(
    exportHref("web:ab12", "md", false),
    "/api/export?channel=web%3Aab12&format=md&raw=0",
  );
  assert.equal(exportHref("", "html", true), "/api/export?channel=&format=html&raw=1");
  assert.equal(
    exportHref("telegram:1-2&x=y", "md", false),
    "/api/export?channel=telegram%3A1-2%26x%3Dy&format=md&raw=0",
  );
  // edges: a feed name beats any title, an odd source is shown as it came, an id with other prefixes cannot be forked
  assert.equal(chatName({ id: "web:inbox", title: "" }), "Inbox");
  assert.equal(chatName({ id: "web:1", title: "Sửa lỗi 😀" }), "Sửa lỗi 😀");
  assert.equal(sourceLabel("matrix"), "matrix");
  for (const id of ["web", "tui", "Web:1", " web:1", "xweb:1"])
    assert.equal(forkable(id), false, id);
  assert.equal(
    exportHref("web:Tiếng Việt", "md", true),
    "/api/export?channel=web%3ATi%E1%BA%BFng%20Vi%E1%BB%87t&format=md&raw=1",
  );
});

test("test_the_slips_of_a_project_wait_in_the_chats_they_name_and_are_listed_for_the_work_pane", () => {
  // a slip waits in the chat it names and a gate in the chat its feature answers to
  {
    const features = [feature("f1", { chat: "web:a" }), feature("f2")];
    const w = standings([tool("web:b"), gate("f1"), gate("f2")], features);
    assert.deepEqual([...w.keys()].sort(), ["web:a", "web:b"]); // f2 answers to no chat
    assert.deepEqual(w.get("web:a"), {
      say: "Requirements are ready",
      who: "business-analyst",
      waiting: true,
      works: false,
    });
  }
  // with no slip a chat stands as its feature does: one at work before one that ended after it
  {
    const tasks = [{ id: "t1", role: "ui-engineer", dependsOn: [], status: "running" as const }];
    const s = standings(
      [],
      [
        feature("f1", { chat: "web:a", state: "executing", tasks }),
        feature("f2", { chat: "web:a", state: "declined" }),
        feature("f3", { chat: "web:b", state: "halted" }),
      ],
    );
    assert.deepEqual(
      [...s.values()].map((x) => [x.say, x.who, x.works]),
      [
        ["Writing code", "ui-engineer", true],
        ["Stopped", "tech-lead", false],
      ],
    );
    const { sections } = groupChats({
      chats: [
        chat("web:a", at(3)),
        chat("web:b", at(0), { source: "slack" }),
        chat("web:c", at(0)),
      ],
      selected: "web:n",
      fresh: true,
      standings: s,
      running: new Set(["web:c"]),
      now: NOW,
    });
    // a feature at work puts its chat under Working; a new task nothing was said in has no row
    assert.deepEqual(
      sections.map((x) => [x.label, x.rows.map((r) => [r.id, r.say])]),
      [
        [
          "Working",
          [
            ["web:c", "Working"],
            ["web:a", "Writing code"],
          ],
        ],
        ["Today", [["web:b", "Stopped, from Slack"]]],
      ],
    );
  }
  // every slip of the project is listed for the work pane with the chat it opens
  {
    const features = [
      feature("f1", { title: "Add login", chat: "web:a" }),
      feature("f2", { title: "Orphan" }),
    ];
    const chats = [{ id: "web:b", title: "run the tests" }];
    const needs = waitingSlips([tool("web:b"), gate("f1", "plan"), gate("f2")], features, chats);
    assert.deepEqual(
      needs.map((n) => [n.head, n.sub, n.chat]),
      [
        ["Allow this step?", "run the tests", "web:b"],
        ["The plan is ready for you", "Add login", "web:a"],
        ["The requirements are ready for you", "Orphan", null],
      ],
    );
    assert.equal(new Set(needs.map((n) => n.id)).size, 3);
    assert.deepEqual(waitingSlips([], features, chats), []);
  }
  // a slip of a chat the list does not know is named like an untitled chat; no slips, no chats, no features
  const unknown = waitingSlips([tool("web:zzz")], [], []);
  assert.deepEqual([unknown[0].sub, unknown[0].chat], ["Untitled", "web:zzz"]);
  assert.deepEqual(
    waitingSlips([tool("web:b")], [], [{ id: "web:b", title: "" }])[0].sub,
    "Untitled",
  );
  // a tool slip with no channel names no chat at all
  assert.equal(waitingSlips([tool("")], [], [])[0].sub, "");
  assert.equal(standings([], []).size, 0);
  assert.equal(standings([tool("web:b"), tool("web:b", "t2")], []).size, 1); // one chat, once
  // a gate whose feature has no title is named by its id alone
  assert.equal(waitingSlips([gate("f9")], [feature("f9", { chat: "web:a" })], [])[0].sub, "f9");
});

test("a chat is still to be started until its human asks for something: a command does not start it", () => {
  const notice = { type: "notify" };
  const human = { type: "human" };
  const cases: [Pick<Chat, "title" | "source"> | undefined, object[], boolean][] = [
    [undefined, [], true],
    [{ title: "", source: "web" }, [notice], true],
    [{ title: "", source: "web" }, [notice, human], false], // the list is older than the line
    [{ title: "Fix it", source: "web" }, [], false], // its lines are not here yet
    [{ title: "", source: "slack" }, [notice], false],
  ];
  for (const [known, lines, expected] of cases) {
    assert.equal(unasked(known, lines), expected, JSON.stringify([known, lines]));
  }
});
