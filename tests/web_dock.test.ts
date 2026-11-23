import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChannelMsg, Chat } from "../src/wire.ts";
import { lobbyBody } from "../web/src/api.ts";
import {
  abort,
  afterEnd,
  applyTurns,
  begin,
  claim,
  clock,
  contextOf,
  contextPct,
  contextTip,
  dropRead,
  dropSteer,
  EMPTY_QUEUE,
  enqueue,
  gather,
  giveBack,
  lastQueued,
  latestTodos,
  loadQueues,
  money,
  NO_TURNS,
  pull,
  type Queue,
  type Queued,
  reached,
  readItems,
  release,
  remove,
  repoName,
  restore,
  resume,
  resync,
  saveQueue,
  seed,
  sendNext,
  sendSteer,
  sentLines,
  showProgress,
  taking,
  tokens,
} from "../web/src/dock.ts";
import type { Trace } from "../web/src/types.ts";

const card = (id: string, text = id, images: Queued["images"] = []): Queued => ({
  id,
  text,
  images,
});
const queue = (...ids: string[]): Queue => ({
  follow: ids.map((i) => card(i)),
  steer: [],
  paused: null,
});
const turn = (
  chat: string,
  running: boolean,
  ended?: "done" | "stopped" | "failed",
): ChannelMsg => ({
  type: "turn",
  feature_id: chat,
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
  ({ type: "trace", feature_id: "", role: "software-engineer", kind, text: "", ...extra }) as Trace;

/** A Storage that holds strings in a Map; `full` makes every write throw, as a full quota does. */
function store(initial: Record<string, string> = {}, full = false) {
  const m = new Map(Object.entries(initial));
  return {
    get length() {
      return m.size;
    },
    key: (i: number) => [...m.keys()][i] ?? null,
    getItem: (k: string) => m.get(k) ?? null,
    setItem(k: string, v: string) {
      if (full) throw new DOMException("full", "QuotaExceededError");
      m.set(k, v);
    },
    removeItem: (k: string) => void m.delete(k),
  };
}

test("test_turn_messages_mark_a_chat_running_and_keep_how_its_last_turn_ended", () => {
  let t = applyTurns(NO_TURNS, [turn("a", true), turn("b", true)]);
  assert.deepEqual([...t.running], ["a", "b"]);
  t = applyTurns(t, [turn("a", false, "stopped"), { type: "human", feature_id: "a", text: "x" }]);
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

test("test_a_reconnect_takes_the_servers_list_and_ends_the_chats_that_stopped_unseen_as_failed", () => {
  const t = applyTurns(NO_TURNS, [turn("a", true), turn("b", true)]);
  const r = resync(t, [chat("b", true), chat("c", true)]);
  assert.deepEqual([...r.running].sort(), ["b", "c"]);
  assert.deepEqual(r.ended.a, { ended: "failed", n: 1 });
  assert.equal(r.ended.b, undefined);
});

test("test_enqueue_adds_last_and_remove_and_pull_take_a_card_out", () => {
  const q = enqueue(queue("a", "b"), card("c"));
  assert.deepEqual(
    q.follow.map((i) => i.id),
    ["a", "b", "c"],
  );
  const [got, rest] = pull(q, "b");
  assert.equal(got?.id, "b");
  assert.deepEqual(
    rest.follow.map((i) => i.id),
    ["a", "c"],
  );
  assert.equal(pull(q, "zz")[0], undefined);
  assert.deepEqual(remove(q, "a").follow.length, 2);
});

test("test_a_turn_that_is_done_sends_the_first_card_once_and_the_rest_wait", () => {
  const first = afterEnd(queue("a", "b"), "done");
  assert.equal(first.send?.id, "a");
  assert.deepEqual(
    first.queue.follow.map((i) => i.id),
    ["b"],
  );
  assert.equal(first.queue.paused, null);
  const second = afterEnd(first.queue, "done"); // the next end sends the next card
  assert.equal(second.send?.id, "b");
  assert.equal(afterEnd(second.queue, "done").send, null);
});

test("test_a_turn_that_stopped_or_failed_pauses_the_queue_and_sends_nothing", () => {
  for (const how of ["stopped", "failed"] as const) {
    const out = afterEnd(queue("a"), how);
    assert.equal(out.send, null);
    assert.equal(out.queue.paused, how);
    assert.equal(out.queue.follow.length, 1);
    // paused: a turn that ends well does not send either, until the human acts
    assert.equal(afterEnd(out.queue, "done").send, null);
    const [item, rest] = pull(out.queue, "a");
    assert.equal(item?.id, "a");
    assert.equal(rest.paused, null); // an empty queue waits for nothing
    assert.equal(afterEnd(resume(out.queue), "done").send?.id, "a");
  }
  assert.equal(afterEnd(EMPTY_QUEUE, "stopped").queue.paused, null);
});

test("test_a_paused_queue_stays_paused_while_a_card_is_added", () => {
  const q = enqueue(afterEnd(queue("a"), "stopped").queue, card("b"));
  assert.equal(q.paused, "stopped");
});

test("test_stored_cards_are_read_back_and_what_is_not_a_card_is_dropped", () => {
  const img = { media_type: "image/png", data: "AAAA", name: "a.png" };
  const raw = JSON.stringify([
    card("a", "hi", [img]),
    { id: 3 },
    "x",
    { id: "b", text: "t", images: [1, img] },
  ]);
  assert.deepEqual(
    readItems(raw).map((i) => [i.id, i.images.length]),
    [
      ["a", 1],
      ["b", 1],
    ],
  );
  assert.deepEqual(readItems("{broken"), []);
  assert.deepEqual(readItems(null), []);
  assert.deepEqual(readItems('{"a":1}'), []);
});

test("test_saved_queues_load_for_every_chat_and_wait_for_the_human", () => {
  const s = store({ other: "1" });
  saveQueue(s, "", queue("a"));
  saveQueue(s, "web:1f", queue("b", "c"));
  saveQueue(s, "web:2e", queue("d"));
  saveQueue(s, "web:2e", EMPTY_QUEUE); // an empty queue is removed
  const loaded = loadQueues(s);
  assert.deepEqual(Object.keys(loaded).sort(), ["", "web:1f"]);
  assert.equal(loaded["web:1f"].follow.length, 2);
  assert.equal(loaded["web:1f"].paused, "reload");
});

test("test_a_full_store_is_no_error", () => {
  assert.doesNotThrow(() => saveQueue(store({}, true), "x", queue("a")));
});

test("test_a_card_is_claimed_by_one_tab_and_old_claims_are_swept", () => {
  const s = store();
  assert.equal(claim(s, "a", 1000), true);
  assert.equal(claim(s, "a", 2000), false); // the other tab came second
  assert.equal(claim(s, "b", 1000 + 61_000), true);
  assert.equal(s.getItem("queue-sent:a"), null); // swept
  assert.equal(claim(store({}, true), "a"), true); // an unwritable store cannot coordinate: send
});

test("test_the_lines_sent_in_a_chat_oldest_first_without_a_line_twice_in_a_row", () => {
  const h = (feature_id: string, text: string): ChannelMsg => ({ type: "human", feature_id, text });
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
    use(list("completed"), { feature_id: "other" }),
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
    res({ context_tokens: 9 }, { feature_id: "other" }),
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

test("test_a_card_the_server_refused_goes_back_first_and_the_queue_waits", () => {
  const [item, rest] = pull(queue("a", "b"), "a");
  const back = restore(rest, item as Queued);
  assert.deepEqual(
    back.follow.map((i) => i.id),
    ["a", "b"],
  );
  assert.equal(back.paused, "refused");
  assert.equal(afterEnd(back, "done").send, null); // a turn that ends does not send it on its own
  assert.equal(restore(EMPTY_QUEUE, card("x")).follow.length, 1);
});

test("test_a_refused_card_may_be_sent_again_once_its_claim_is_released", () => {
  const s = store();
  assert.equal(claim(s, "a"), true);
  assert.equal(claim(s, "a"), false);
  release(s, "a");
  assert.equal(claim(s, "a"), true);
  assert.doesNotThrow(() => release(store({}, true), "a"));
});

test("test_send_next_sends_the_first_card_when_idle_and_only_resumes_while_the_turn_runs", () => {
  const paused = afterEnd(queue("a", "b"), "stopped").queue;
  const idle = sendNext(paused, false);
  assert.equal(idle.send?.id, "a");
  assert.deepEqual(
    idle.queue.follow.map((i) => i.id),
    ["b"],
  );
  assert.equal(idle.queue.paused, null);
  const busy = sendNext(paused, true);
  assert.equal(busy.send, null); // never told into the running turn
  assert.equal(busy.queue.follow.length, 2);
  assert.equal(busy.queue.paused, null);
  assert.equal(afterEnd(busy.queue, "done").send?.id, "a"); // it goes when that turn ends
  assert.equal(sendNext(EMPTY_QUEUE, false).send, null);
});

const steers = (...ids: string[]): Queue => ids.reduce((q, id) => sendSteer(q, card(id)), queue());

test("test_a_steer_card_shows_until_the_developer_read_it_and_is_not_stored", () => {
  const q = sendSteer(queue("f"), card("s1"));
  assert.deepEqual(
    q.steer.map((s) => [s.id, s.reached]),
    [["s1", false]],
  );
  const s = store();
  saveQueue(s, "c", q);
  const kept = JSON.parse(s.getItem("queue:c") as string) as Queued[];
  assert.deepEqual(
    kept.map((i) => i.id),
    ["f"],
  ); // the follow-up only
  saveQueue(s, "d", steers("s1")); // a steer alone leaves nothing to store
  assert.equal(s.getItem("queue:d"), null);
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
  const q = { ...steers("s1"), follow: [card("f")] };
  const done = afterEnd(q, "done");
  assert.equal(done.queue.steer.length, 1); // the server runs it as the next turn and says `delivered`
  assert.equal(done.send?.id, "f");
  for (const how of ["stopped", "failed"] as const) {
    const out = afterEnd(q, how);
    assert.equal(out.queue.steer.length, 0);
    assert.equal(out.queue.follow.length, 1);
    assert.equal(out.queue.paused, how);
  }
});

test("test_alt_up_takes_the_last_follow_up_first_then_the_last_steer_that_can_still_be_withdrawn", () => {
  const q = { ...steers("s1", "s2"), follow: [card("f1"), card("f2")] };
  assert.deepEqual(lastQueued(q), { kind: "follow", item: card("f2") });
  const rest = remove(remove(q, "f2"), "f1");
  assert.equal(lastQueued(rest)?.kind, "steer");
  assert.equal(lastQueued(rest)?.item.id, "s2");
  // a withdraw that found s2 with the developer: it stays, shown as reached, and Alt+Up goes to s1
  const reach = reached(rest, "s2");
  assert.equal(reach.steer[1].reached, true);
  assert.equal(lastQueued(reach)?.item.id, "s1");
  assert.equal(lastQueued(reached(reach, "s1")), null);
  assert.equal(lastQueued(EMPTY_QUEUE), null);
});

test("test_esc_gives_back_the_steers_of_back_with_their_images_then_every_follow_up", () => {
  const img = { media_type: "image/png", data: "AAAA", name: "a.png" };
  const snap: Queue = {
    follow: [card("f1"), card("f2", "later", [img])],
    steer: [
      { ...card("s1", "one", [img]), reached: false, taking: false },
      { ...card("s2", "two"), reached: false, taking: false },
    ],
    paused: null,
  };
  // the server gave back only s1 (the developer read s2); the live queue lost its steers already (a turn end)
  const live: Queue = { ...snap, steer: [], paused: "stopped" };
  const out = giveBack(live, snap, [{ id: "s1", text: "one" }]);
  assert.deepEqual(
    out.drafts.map((d) => [d.id, d.text, d.images.length]),
    [
      ["s1", "one", 1],
      ["f1", "f1", 0],
      ["f2", "later", 1],
    ],
  );
  assert.equal(out.queue.follow.length, 0);
  assert.equal(out.queue.paused, null);
  // a follow-up typed while Stop was on its way stays queued
  const typed = giveBack({ ...live, follow: [...live.follow, card("f3")] }, snap, []);
  assert.deepEqual(
    typed.queue.follow.map((f) => f.id),
    ["f3"],
  );
  assert.deepEqual(gather(out.drafts), { text: "one\n\nf1\n\nlater", images: [img, img] });
  // a steer the page does not know (it reloaded) still comes back, without images
  assert.deepEqual(giveBack(EMPTY_QUEUE, EMPTY_QUEUE, [{ id: "x", text: "t" }]).drafts, [
    { id: "x", text: "t", images: [] },
  ]);
});

test("test_a_queue_stored_before_steering_loads_as_follow_ups", () => {
  const old = JSON.stringify([card("a", "first"), card("b", "second")]); // what `queue:<chat>` held
  const loaded = loadQueues(store({ "queue:web:9": old }));
  assert.deepEqual(
    loaded["web:9"].follow.map((i) => i.text),
    ["first", "second"],
  );
  assert.deepEqual(loaded["web:9"].steer, []);
  assert.equal(loaded["web:9"].paused, "reload");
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
  const taken = taking(q, "s2", true);
  assert.equal(lastQueued(taken)?.item.id, "s1"); // not s2 again: its withdraw is on its way
  assert.equal(lastQueued(taking(taken, "s1", true)), null);
  assert.equal(lastQueued(taking(taken, "s2", false))?.item.id, "s2"); // no answer: it can be tried again
  const found = reached(taken, "s2"); // the withdraw found it with the developer
  assert.deepEqual(
    found.steer.map((s) => [s.reached, s.taking]),
    [
      [false, false],
      [true, false],
    ],
  );
});
