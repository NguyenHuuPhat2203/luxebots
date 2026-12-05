import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChannelMsg, Chat, QueueCard, QueueView } from "../../src/core/wire.ts";
import { lobbyBody } from "../../web/src/api.ts";
import {
  abort,
  applyQueue,
  applyTurns,
  begin,
  clock,
  contextOf,
  contextPct,
  contextTip,
  dropOldQueues,
  dropRead,
  dropSteer,
  EMPTY_QUEUE,
  endSteers,
  gather,
  giveBack,
  lastQueued,
  latestTodos,
  mergeQueues,
  NO_TURNS,
  type Queue,
  type Queued,
  queuedOf,
  reached,
  released,
  repoName,
  resync,
  seed,
  sendSteer,
  sentLines,
  shownQueue,
  showProgress,
  taking,
} from "../../web/src/dock.ts";
import { money, tokens } from "../../web/src/fmt.ts";
import type { Trace } from "../../web/src/types.ts";

const card = (id: string, text = id, images: Queued["images"] = []): Queued => ({
  id,
  text,
  images,
});
/** A follow-up card of the server's queue. */
const cardOf = (id: string, text = id, images = 0): QueueCard => ({ id, text, images });
const turn = (
  chat: string,
  running: boolean,
  ended?: "done" | "stopped" | "failed",
): ChannelMsg => ({
  type: "turn",
  channel: chat,
  running,
  ended,
});
const chat = (id: string, running: boolean): Chat => ({
  id,
  title: id,
  updated: 0,
  cost_usd: 0,
  source: null,
  running,
});
const trace = (kind: Trace["kind"], extra: Record<string, unknown> = {}): Trace =>
  ({ type: "trace", channel: "", role: "software-engineer", kind, text: "", ...extra }) as Trace;

test("test_turn_messages_mark_a_chat_running_and_keep_how_its_last_turn_ended", () => {
  let t = applyTurns(NO_TURNS, [turn("a", true), turn("b", true)]);
  assert.deepEqual([...t.running], ["a", "b"]);
  t = applyTurns(t, [turn("a", false, "stopped"), { type: "human", channel: "a", text: "x" }]);
  assert.deepEqual([...t.running], ["b"]);
  assert.deepEqual(t.ended.a, { ended: "stopped", n: 1 });
  t = applyTurns(t, [turn("a", true), turn("a", false)]); // no `ended` is a turn that was done
  assert.deepEqual(t.ended.a, { ended: "done", n: 2 });
  assert.equal(applyTurns(t, []), t);
});

test("test_begin_and_abort_make_a_chat_busy_before_the_server_says_so_and_take_it_back", () => {
  const t = begin(NO_TURNS, "a");
  assert.ok(t.running.has("a"));
  const back = abort(t, "a");
  assert.ok(!back.running.has("a"));
  assert.deepEqual(back.ended, {}); // a refused send is no turn that ended
  // the stream's word on a begun chat stands: a later chat list that says idle does not undo it
  assert.ok(seed(t, [chat("a", false)]).running.has("a"));
});

test("test_the_chat_list_seeds_only_the_chats_the_stream_has_not_spoken_of", () => {
  const spoken = applyTurns(NO_TURNS, [turn("a", false, "done")]);
  const t = seed(spoken, [chat("a", true), chat("b", true), chat("c", false)]);
  assert.deepEqual([...t.running], ["b"]);
  assert.equal(seed(t, [chat("b", true)]), t); // nothing changed: the same object
});

test("test_a_reconnect_takes_the_servers_list_and_ends_the_chats_that_stopped_unseen_as_unseen", () => {
  const t = applyTurns(NO_TURNS, [turn("a", true), turn("b", true)]);
  const r = resync(t, [chat("b", true), chat("c", true)]);
  assert.deepEqual([...r.running].sort(), ["b", "c"]);
  assert.deepEqual(r.ended.a, { ended: "unseen", n: 1 });
  assert.equal(r.ended.b, undefined);
});

test("test_an_unseen_end_takes_the_steers_like_a_failure", () => {
  const q = sendSteer(EMPTY_QUEUE, card("s"));
  assert.deepEqual(endSteers(q, "unseen").steer, []);
  assert.equal(endSteers(q, "done"), q);
});

test("test_a_queue_list_that_started_before_a_queue_message_keeps_that_chats_view", () => {
  const view = (text: string): QueueView => ({
    cards: [{ id: text, text, images: 0 }],
    paused: null,
  });
  const fresh = { a: view("old-a"), b: view("old-b"), c: view("c") };
  const current = { a: view("new-a") }; // b was emptied by a message that came after the request began
  const r = mergeQueues(fresh, current, new Set(["a", "b"]));
  assert.deepEqual(r, { a: view("new-a"), c: view("c") });
  assert.deepEqual(mergeQueues(fresh, current, new Set()), fresh);
});

test("test_the_lines_sent_in_a_chat_oldest_first_without_a_line_twice_in_a_row", () => {
  const h = (channel: string, text: string): ChannelMsg => ({ type: "human", channel, text });
  const msgs = [
    h("a", "one"),
    h("b", "other"),
    h("a", "two"),
    h("a", "two"),
    trace("text"),
    h("a", "one"),
  ];
  assert.deepEqual(sentLines(msgs, "a"), ["one", "two", "one"]);
  assert.deepEqual(sentLines(msgs, "a", 2), ["two", "one"]);
  const pics: ChannelMsg[] = [
    h("a", "one"),
    { type: "human", channel: "a", text: "", images: 2 },
    h("a", "two"),
  ];
  assert.deepEqual(sentLines(pics, "a"), ["one", "two"]); // a line of images only has no words to bring back
});

test("test_the_latest_top_level_todo_list_and_when_the_panel_shows", () => {
  const list = (...s: string[]) => ({
    todos: s.map((status, i) => ({ content: `c${i}`, activeForm: `doing ${i}`, status })),
  });
  const use = (input: unknown, extra: Record<string, unknown> = {}) =>
    trace("tool_use", { tool: "TodoWrite", input, ...extra });
  const msgs: ChannelMsg[] = [
    use(list("pending")),
    use(list("completed", "in_progress", "pending", "weird")),
    use(list("completed"), { parent: "agent" }), // a subagent's: not the chat's
    use(list("completed"), { channel: "other" }),
    trace("tool_use", { tool: "Read" }),
  ];
  const todos = latestTodos(msgs, "");
  assert.deepEqual(
    todos?.map((t) => t.status),
    ["completed", "in_progress", "pending", "pending"],
  );
  assert.equal(todos?.[1].activeForm, "doing 1");
  assert.equal(latestTodos([], ""), null);
  assert.equal(latestTodos([use({ todos: "no" })], ""), null);
  const done = latestTodos([use(list("completed", "completed"))], "");
  assert.equal(showProgress(todos, false), true); // items open
  assert.equal(showProgress(done, true), true); // the turn runs
  assert.equal(showProgress(done, false), false); // all done and over
  assert.equal(showProgress(null, true), false);
  assert.equal(showProgress([], true), false);
});

test("test_the_clock_reads_minutes_and_seconds", () => {
  assert.equal(clock(0), "0:00");
  assert.equal(clock(42.9), "0:42");
  assert.equal(clock(125), "2:05");
  assert.equal(clock(-3), "0:00");
});

test("test_context_comes_from_the_latest_developer_result_with_its_window", () => {
  const res = (input: object, extra: Record<string, unknown> = {}) =>
    trace("result", { input, ...extra });
  const msgs: ChannelMsg[] = [
    res({ context_tokens: 1000, context_window: 200_000 }),
    res({ context_tokens: 84_200, context_window: 200_000 }),
    res({ context_tokens: 5 }, { role: "quality-assurance" }),
    res({ context_tokens: 7 }, { parent: "x" }),
    res({ context_tokens: 9 }, { channel: "other" }),
    res({ cost_usd: 1 }),
  ];
  const c = contextOf(msgs, "");
  assert.deepEqual(c, { used: 84_200, window: 200_000 });
  assert.equal(c && contextPct(c), 42);
  assert.equal(c && contextTip(c), "84k of 200k tokens");
  const bare = contextOf([res({ context_tokens: 84_200 })], "");
  assert.deepEqual(bare, { used: 84_200, window: undefined });
  assert.equal(bare && contextPct(bare), undefined);
  assert.equal(bare && contextTip(bare), "84k tokens");
  assert.equal(contextOf([], ""), null);
});

test("test_numbers_read_short", () => {
  assert.deepEqual([950, 1500, 1000, 9999, 10_000, 84_200, 200_000, 1_200_000].map(tokens), [
    "950",
    "1.5k",
    "1k",
    "10k",
    "10k",
    "84k",
    "200k",
    "1.2M",
  ]);
  assert.equal(money(0.042), "$0.042");
  assert.equal(money(1.2), "$1.20");
  assert.equal(money(0.5, 2), "$0.50");
  assert.equal(repoName("D:\\Work\\my-repo\\"), "my-repo");
  assert.equal(repoName("/home/me/repo"), "repo");
});

test("test_a_line_goes_to_the_lobby_with_its_images_and_without_their_names", () => {
  const pick = { model: "auto", effort: "high" };
  assert.deepEqual(lobbyBody("hi", "web:1", pick), {
    text: "hi",
    chat: "web:1",
    model: "auto",
    effort: "high",
  });
  const img = { media_type: "image/png", data: "AAAA", name: "a.png" };
  assert.deepEqual(lobbyBody("hi", "", pick, [img]).images, [
    { media_type: "image/png", data: "AAAA" },
  ]);
});

const steers = (...ids: string[]): Queue =>
  ids.reduce((q, id) => sendSteer(q, card(id)), EMPTY_QUEUE);
/** The id Alt+Up takes back when only steers are left. */
const steerOf = (q: Queue) => {
  const last = lastQueued(q);
  return last?.kind === "steer" ? last.item.id : null;
};

test("test_a_steer_card_shows_until_the_developer_read_it", () => {
  const q = sendSteer(EMPTY_QUEUE, card("s1"));
  assert.deepEqual(
    q.steer.map((s) => [s.id, s.reached]),
    [["s1", false]],
  );
  const read = dropRead(steers("s1", "s2"), (id) => id === "s1");
  assert.deepEqual(
    read.steer.map((x) => x.id),
    ["s2"],
  );
  assert.equal(
    dropRead(read, () => false),
    read,
  ); // nothing read: the same queue
  assert.equal(dropSteer(read, "s2").steer.length, 0);
});

test("test_a_turn_that_ends_well_keeps_the_waiting_steers_and_one_that_stopped_or_failed_drops_them", () => {
  const q = { ...steers("s1"), follow: [cardOf("f")], paused: null };
  const done = endSteers(q, "done");
  assert.equal(done.steer.length, 1); // the server runs it as the next turn and says `delivered`
  for (const how of ["stopped", "failed"] as const) {
    const out = endSteers(q, how);
    assert.equal(out.steer.length, 0);
    assert.equal(out.follow.length, 1); // the follow-ups are the server's: this does not touch them
  }
});

test("test_alt_up_takes_the_last_follow_up_first_then_the_last_steer_that_can_still_be_withdrawn", () => {
  const q = { ...steers("s1", "s2"), follow: [cardOf("f1"), cardOf("f2")] };
  assert.deepEqual(lastQueued(q), { kind: "follow", id: "f2" });
  const rest = { ...q, follow: [] };
  assert.equal(steerOf(rest), "s2");
  // a withdraw that found s2 with the developer: it stays, shown as reached, and Alt+Up goes to s1
  const reach = reached(rest, "s2");
  assert.equal(reach.steer[1].reached, true);
  assert.equal(steerOf(reach), "s1");
  assert.equal(lastQueued(reached(reach, "s1")), null);
  assert.equal(lastQueued(EMPTY_QUEUE), null);
});

test("test_esc_gives_back_the_steers_of_back_with_their_images_then_every_follow_up_whole", () => {
  const img = { media_type: "image/png", data: "AAAA", name: "a.png" };
  const snap: Queue = {
    follow: [],
    steer: [
      { ...card("s1", "one", [img]), reached: false, taking: false },
      { ...card("s2", "two"), reached: false, taking: false },
    ],
    paused: null,
  };
  // the server gave back only s1 (the developer read s2), and its follow-ups with their images
  const wire = { media_type: "image/png", data: "AAAA" };
  const follow = [
    { id: "f1", text: "f1", images: [] },
    { id: "f2", text: "later", images: [wire] },
  ];
  const live: Queue = { ...snap, steer: [] }; // the live queue lost its steers already (a turn end)
  const out = giveBack(live, snap, [{ id: "s1", text: "one", images: [] }], follow);
  assert.deepEqual(
    out.drafts.map((d) => [d.id, d.text, d.images.length]),
    [
      ["s1", "one", 1], // the server sent none: this tab's own card has them
      ["f1", "f1", 0],
      ["f2", "later", 1],
    ],
  );
  assert.deepEqual(gather(out.drafts), {
    text: "one\n\nf1\n\nlater",
    images: [img, { ...wire, name: "image" }],
  });
  // the steers of `back` leave the live queue; the others stay
  assert.deepEqual(
    giveBack(snap, snap, [{ id: "s1", text: "one", images: [] }], []).queue.steer.map((s) => s.id),
    ["s2"],
  );
  // a steer the page does not know (another tab sent it, or it reloaded) comes back with the server's images
  assert.deepEqual(
    giveBack(EMPTY_QUEUE, EMPTY_QUEUE, [{ id: "x", text: "", images: [wire] }], []).drafts,
    [{ id: "x", text: "", images: [{ ...wire, name: "image" }] }],
  );
  assert.deepEqual(
    giveBack(EMPTY_QUEUE, EMPTY_QUEUE, [{ id: "y", text: "t", images: [] }], []).drafts,
    [{ id: "y", text: "t", images: [] }],
  );
});

test("test_the_tab_shows_the_servers_follow_ups_and_pause_with_its_own_steers", () => {
  const view = { follow: [cardOf("f1"), cardOf("f2", "later", 2)], paused: "restart" } as const;
  const own = steers("s1", "s2");
  const shown = shownQueue(own, { cards: [...view.follow], paused: view.paused });
  assert.deepEqual(
    shown.follow.map((f) => [f.id, f.images]),
    [
      ["f1", 0],
      ["f2", 2],
    ],
  );
  assert.equal(shown.paused, "restart");
  assert.deepEqual(
    shown.steer.map((s) => s.id),
    ["s1", "s2"],
  ); // the steers are this tab's, whatever the server says
  // another tab sees the same follow-ups and none of these steers
  const other = shownQueue(undefined, { cards: [...view.follow], paused: view.paused });
  assert.deepEqual(other.follow, shown.follow);
  assert.deepEqual(other.steer, []);
  // a chat the server holds nothing for shows an empty queue that waits for nothing
  assert.deepEqual(shownQueue(undefined, undefined), EMPTY_QUEUE);
});

test("test_a_queue_message_replaces_that_chats_view_and_an_empty_one_removes_it", () => {
  const msg = (chat: string, ids: string[], paused: QueueView["paused"] = null) =>
    ({
      type: "queue",
      channel: chat,
      cards: ids.map((i) => cardOf(i)),
      paused,
    }) as Extract<ChannelMsg, { type: "queue" }>;
  let views = applyQueue({}, msg("a", ["x", "y"], "stopped"));
  views = applyQueue(views, msg("b", ["z"]));
  assert.deepEqual(Object.keys(views).sort(), ["a", "b"]);
  assert.equal(views.a.paused, "stopped");
  views = applyQueue(views, msg("a", ["y"])); // the next message replaces the view
  assert.deepEqual(
    views.a.cards.map((f) => f.id),
    ["y"],
  );
  assert.equal(views.a.paused, null);
  views = applyQueue(views, msg("a", [])); // an emptied queue is none
  assert.deepEqual(Object.keys(views), ["b"]);
});

test("test_a_follow_up_taken_from_the_server_comes_whole_with_its_images", () => {
  const wire = { media_type: "image/png", data: "AAAA" };
  assert.deepEqual(queuedOf({ id: "f", text: "later", images: [wire, wire] }), {
    id: "f",
    text: "later",
    images: [
      { ...wire, name: "image" },
      { ...wire, name: "image" },
    ],
  });
});

test("test_a_line_goes_to_the_lobby_as_a_steer_or_a_follow_up_with_its_id", () => {
  const pick = { model: "auto", effort: "high" };
  assert.deepEqual(lobbyBody("hi", "c", pick, [], { kind: "steer", id: "s1" }), {
    text: "hi",
    chat: "c",
    model: "auto",
    effort: "high",
    kind: "steer",
    id: "s1",
  });
  assert.equal(lobbyBody("hi", "c", pick, [], { kind: "follow_up", id: "f" }).kind, "follow_up");
  assert.equal("kind" in lobbyBody("hi", "c", pick), false); // a plain line carries neither
});

test("test_a_steer_being_taken_back_is_skipped_by_a_second_alt_up_until_the_request_fails", () => {
  const q = steers("s1", "s2");
  const taken = taking(q, "s2");
  assert.equal(steerOf(taken), "s1"); // not s2 again: its withdraw is on its way
  assert.equal(lastQueued(taking(taken, "s1")), null);
  assert.equal(steerOf(released(taken, "s2")), "s2"); // no answer: it can be tried again
  const found = reached(taken, "s2"); // the withdraw found it with the developer
  assert.deepEqual(
    found.steer.map((s) => [s.reached, s.taking]),
    [
      [false, false],
      [true, false],
    ],
  );
});

test("test_the_queues_and_claims_an_older_page_stored_are_removed_and_nothing_else", () => {
  const kept = new Map([
    ["queue:web:1f", '[{"id":"a"}]'],
    ["queue:", "[]"],
    ["queue-sent:a", "1"],
    ["chat", "web:1f"],
    ["view", "chat"],
  ]);
  const store = {
    get length() {
      return kept.size;
    },
    key: (i: number) => [...kept.keys()][i] ?? null,
    removeItem: (k: string) => void kept.delete(k),
  };
  dropOldQueues(store);
  assert.deepEqual([...kept.keys()], ["chat", "view"]);
});
