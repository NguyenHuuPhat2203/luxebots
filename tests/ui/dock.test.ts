import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChannelMessage, Chat, QueueCard, QueueView } from "../../src/core/wire.ts";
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
} from "../../ui/src/dock.ts";
import { money, tokens } from "../../ui/src/format.ts";
import type { TraceMessage } from "../../ui/src/types.ts";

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
): ChannelMessage => ({
  type: "turn",
  channel: chat,
  running,
  ended,
});
const chat = (id: string, running: boolean): Chat => ({
  id,
  title: id,
  updated: 0,
  costUsd: 0,
  source: null,
  running,
});
const trace = (kind: TraceMessage["kind"], extra: Record<string, unknown> = {}): TraceMessage =>
  ({
    type: "trace",
    channel: "",
    role: "software-engineer",
    kind,
    text: "",
    ...extra,
  }) as TraceMessage;

test("test_turn_messages_mark_chats_running_and_a_reconnect_or_an_unseen_end_settles_them", () => {
  // turn messages mark a chat running and keep how its last turn ended
  {
    let t = applyTurns(NO_TURNS, [turn("a", true), turn("b", true)]);
    assert.deepEqual([...t.running], ["a", "b"]);
    t = applyTurns(t, [turn("a", false, "stopped"), { type: "human", channel: "a", text: "x" }]);
    assert.deepEqual([...t.running], ["b"]);
    assert.deepEqual(t.ended.a, { ended: "stopped", n: 1 });
    t = applyTurns(t, [turn("a", true), turn("a", false)]); // no `ended` is a turn that was done
    assert.deepEqual(t.ended.a, { ended: "done", n: 2 });
    assert.equal(applyTurns(t, []), t);
  }
  // begin and abort make a chat busy before the server says so and take it back
  {
    const t = begin(NO_TURNS, "a");
    assert.ok(t.running.has("a"));
    const back = abort(t, "a");
    assert.ok(!back.running.has("a"));
    assert.deepEqual(back.ended, {}); // a refused send is no turn that ended
    // the stream's word on a begun chat stands: a later chat list that says idle does not undo it
    assert.ok(seed(t, [chat("a", false)]).running.has("a"));
  }
  // the chat list seeds only the chats the stream has not spoken of
  {
    const spoken = applyTurns(NO_TURNS, [turn("a", false, "done")]);
    const t = seed(spoken, [chat("a", true), chat("b", true), chat("c", false)]);
    assert.deepEqual([...t.running], ["b"]);
    assert.equal(seed(t, [chat("b", true)]), t); // nothing changed: the same object
  }
  // a reconnect takes the servers list and ends the chats that stopped unseen as unseen
  {
    const t = applyTurns(NO_TURNS, [turn("a", true), turn("b", true)]);
    const r = resync(t, [chat("b", true), chat("c", true)]);
    assert.deepEqual([...r.running].sort(), ["b", "c"]);
    assert.deepEqual(r.ended.a, { ended: "unseen", n: 1 });
    assert.equal(r.ended.b, undefined);
  }
  // an unseen end takes the steers like a failure
  {
    const q = sendSteer(EMPTY_QUEUE, card("s"));
    assert.deepEqual(endSteers(q, "unseen").steer, []);
    assert.equal(endSteers(q, "done"), q);
  }
  // edges: an empty batch, lines that are no turn, a chat that ends with no turn begun, and a list with nothing in it
  assert.equal(applyTurns(NO_TURNS, [{ type: "human", channel: "a", text: "x" }]).running.size, 0);
  const lone = applyTurns(NO_TURNS, [turn("z", false, "failed")]);
  assert.deepEqual(lone.ended.z, { ended: "failed", n: 1 });
  assert.equal(lone.known.has("z"), true);
  assert.equal(seed(NO_TURNS, []), NO_TURNS);
  // a reconnect with no chat running ends every chat that ran, once each; one that was idle ends nothing
  const busy = applyTurns(NO_TURNS, [turn("a", true), turn("b", false, "done")]);
  const gone = resync(busy, []);
  assert.deepEqual([...gone.running], []);
  assert.deepEqual(gone.ended.a, { ended: "unseen", n: 1 });
  assert.deepEqual(gone.ended.b, { ended: "done", n: 1 }); // untouched
  assert.deepEqual(resync(gone, []).ended, gone.ended); // nothing ran: no second end
  assert.deepEqual(resync(NO_TURNS, [chat("x", false)]).running.size, 0); // nothing ran and nothing runs
  // an unseen end counts after a done one
  const twice = resync(
    applyTurns(NO_TURNS, [turn("a", true), turn("a", false), turn("a", true)]),
    [],
  );
  assert.deepEqual(twice.ended.a, { ended: "unseen", n: 2 });
});

test("test_the_servers_queue_views_are_merged_replaced_and_shown_with_this_tabs_steers", () => {
  // a queue list that started before a queue message keeps that chats view
  {
    const view = (text: string): QueueView => ({
      cards: [{ id: text, text, images: 0 }],
      paused: null,
    });
    const fresh = { a: view("old-a"), b: view("old-b"), c: view("c") };
    const current = { a: view("new-a") }; // b was emptied by a message that came after the request began
    const r = mergeQueues(fresh, current, new Set(["a", "b"]));
    assert.deepEqual(r, { a: view("new-a"), c: view("c") });
    assert.deepEqual(mergeQueues(fresh, current, new Set()), fresh);
  }
  // a queue message replaces that chats view and an empty one removes it
  {
    const msg = (chat: string, ids: string[], paused: QueueView["paused"] = null) =>
      ({
        type: "queue",
        channel: chat,
        cards: ids.map((i) => cardOf(i)),
        paused,
      }) as Extract<ChannelMessage, { type: "queue" }>;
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
  }
  // the tab shows the servers follow ups and pause with its own steers
  {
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
  }
  // the queues and claims an older page stored are removed and nothing else
  {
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
  }
  // edges: an empty store, only keys of other apps, and merging nothing
  const empty = new Map<string, string>();
  dropOldQueues({ length: 0, key: () => null, removeItem: (k) => void empty.delete(k) });
  dropOldQueues({
    length: 1,
    key: () => "chat",
    removeItem: () => assert.fail("only queue keys go"),
  });
  const others = new Map([
    ["queued", "1"],
    ["my-queue:x", "1"],
    ["queue", "1"],
  ]);
  dropOldQueues({
    get length() {
      return others.size;
    },
    key: (i) => [...others.keys()][i] ?? null,
    removeItem: (k) => void others.delete(k),
  });
  assert.deepEqual([...others.keys()], ["queued", "my-queue:x", "queue"]); // only `queue:` and `queue-sent:` go
  assert.deepEqual(mergeQueues({}, {}, new Set()), {});
  assert.deepEqual(mergeQueues({}, { a: { cards: [], paused: null } }, new Set(["a"])), {
    a: { cards: [], paused: null },
  }); // the later message's view stands as it is
});

test("test_what_the_dock_reads_off_the_lines_sent_todos_context_the_clock_and_numbers", () => {
  // the lines sent in a chat oldest first without a line twice in a row
  {
    const h = (channel: string, text: string): ChannelMessage => ({ type: "human", channel, text });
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
    const pics: ChannelMessage[] = [
      h("a", "one"),
      { type: "human", channel: "a", text: "", images: 2 },
      h("a", "two"),
    ];
    assert.deepEqual(sentLines(pics, "a"), ["one", "two"]); // a line of images only has no words to bring back
  }
  // the latest top level todo list and when the panel shows
  {
    const list = (...s: string[]) => ({
      todos: s.map((status, i) => ({ content: `c${i}`, activeForm: `doing ${i}`, status })),
    });
    const use = (input: unknown, extra: Record<string, unknown> = {}) =>
      trace("tool_use", { tool: "TodoWrite", input, ...extra });
    const msgs: ChannelMessage[] = [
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
  }
  assert.equal(clock(0), "0:00");
  assert.equal(clock(42.9), "0:42");
  assert.equal(clock(125), "2:05");
  assert.equal(clock(-3), "0:00");
  // context comes from the latest developer result with its window
  {
    const res = (input: object, extra: Record<string, unknown> = {}) =>
      trace("result", { input, ...extra });
    const msgs: ChannelMessage[] = [
      res({ contextTokens: 1000, contextWindow: 200_000 }),
      res({ contextTokens: 84_200, contextWindow: 200_000 }),
      res({ contextTokens: 5 }, { role: "quality-assurance" }),
      res({ contextTokens: 7 }, { parent: "x" }),
      res({ contextTokens: 9 }, { channel: "other" }),
      res({ costUsd: 1 }),
    ];
    const c = contextOf(msgs, "");
    assert.deepEqual(c, { used: 84_200, window: 200_000 });
    assert.equal(c && contextPct(c), 42);
    assert.equal(c && contextTip(c), "84k of 200k tokens");
    const bare = contextOf([res({ contextTokens: 84_200 })], "");
    assert.deepEqual(bare, { used: 84_200, window: undefined });
    assert.equal(bare && contextPct(bare), undefined);
    assert.equal(bare && contextTip(bare), "84k tokens");
    assert.equal(contextOf([], ""), null);
  }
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
  // edges: no line sent, a limit of one, Vietnamese lines, a repeat that is not back to back
  assert.deepEqual(sentLines([], "a"), []);
  const say = (text: string): ChannelMessage => ({ type: "human", channel: "a", text });
  assert.deepEqual(sentLines([say("một"), say("hai"), say("một")], "a", 1), ["một"]);
  assert.deepEqual(sentLines([say("Sửa lỗi")], "a"), ["Sửa lỗi"]);
  assert.deepEqual(sentLines([say("a"), say("b")], "a", 0), ["a", "b"]); // BUG?: a limit of 0 returns every line (slice(-0))
  // the clock: an hour, a fraction, a missing number
  assert.equal(clock(3600), "60:00");
  assert.equal(clock(59.99), "0:59");
  assert.equal(clock(Number.NaN), "NaN:NaN"); // BUG?: a NaN time reads "NaN:NaN"
  // the window: zero or negative is unknown, and a whole percent rounds
  assert.deepEqual(
    contextOf([trace("result", { input: { contextTokens: 5, contextWindow: 0 } })], ""),
    {
      used: 5,
      window: undefined,
    },
  );
  assert.equal(contextPct({ used: 1, window: 3 }), 33);
  assert.equal(contextPct({ used: 300_000, window: 200_000 }), 150);
  assert.equal(contextTip({ used: 950 }), "950 tokens");
  // the names a repo goes by
  for (const [path, want] of [
    ["", ""],
    ["repo", "repo"],
    ["/", ""],
    ["C:\\", "C:"],
    ["/a/b/", "b"],
    ["D:\\Work\\Dự án\\", "Dự án"],
    ["a//b", "b"],
  ] as const)
    assert.equal(repoName(path), want, path);
  // a todo list whose status is odd and a list that is all done and over
  assert.equal(
    showProgress([{ content: "a", activeForm: "a", status: "completed" }], false),
    false,
  );
  assert.deepEqual(
    latestTodos([trace("tool_use", { tool: "TodoWrite", input: { todos: [] } })], ""),
    [],
  ); // an empty list is a list
});

const steers = (...ids: string[]): Queue =>
  ids.reduce((q, id) => sendSteer(q, card(id)), EMPTY_QUEUE);
/** The id Alt+Up takes back when only steers are left. */
const steerOf = (q: Queue) => {
  const last = lastQueued(q);
  return last?.kind === "steer" ? last.item.id : null;
};

test("test_a_steer_shows_until_the_developer_read_it_and_alt_up_takes_back_the_last_one_that_can_be", () => {
  // a steer card shows until the developer read it
  {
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
  }
  // a turn that ends well keeps the waiting steers and one that stopped or failed drops them
  {
    const q = { ...steers("s1"), follow: [cardOf("f")], paused: null };
    const done = endSteers(q, "done");
    assert.equal(done.steer.length, 1); // the server runs it as the next turn and says `delivered`
    for (const how of ["stopped", "failed"] as const) {
      const out = endSteers(q, how);
      assert.equal(out.steer.length, 0);
      assert.equal(out.follow.length, 1); // the follow-ups are the server's: this does not touch them
    }
  }
  // alt up takes the last follow up first then the last steer that can still be withdrawn
  {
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
  }
  // a steer being taken back is skipped by a second alt up until the request fails
  {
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
  }
  // edges: nothing queued, ids that are not there, the same id sent twice, taking and reaching what is not there
  assert.equal(lastQueued(taking(EMPTY_QUEUE, "x")), null);
  assert.deepEqual(dropSteer(EMPTY_QUEUE, "x"), EMPTY_QUEUE);
  assert.deepEqual(
    reached(steers("s1"), "nope").steer.map((s) => s.reached),
    [false],
  );
  assert.deepEqual(
    released(steers("s1"), "nope").steer.map((s) => s.taking),
    [false],
  );
  assert.deepEqual(steers("s1", "s1").steer.length, 2); // the page never sends one id twice; the queue does not hide it
  assert.equal(dropSteer(steers("s1", "s1"), "s1").steer.length, 0); // and a withdraw takes both
  // a paused queue still gives its last follow-up back, and the pause is kept when the steers go
  const paused = { ...steers("s1"), follow: [cardOf("f")], paused: "stopped" as const };
  assert.deepEqual(lastQueued(paused), { kind: "follow", id: "f" });
  assert.equal(endSteers(paused, "stopped").paused, "stopped");
});

test("test_esc_gives_everything_back_to_the_composer_whole", () => {
  // esc gives back the steers of back with their images then every follow up whole
  {
    const img = { mediaType: "image/png", data: "AAAA", name: "a.png" };
    const snap: Queue = {
      follow: [],
      steer: [
        { ...card("s1", "one", [img]), reached: false, taking: false },
        { ...card("s2", "two"), reached: false, taking: false },
      ],
      paused: null,
    };
    // the server gave back only s1 (the developer read s2), and its follow-ups with their images
    const wire = { mediaType: "image/png", data: "AAAA" };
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
      giveBack(snap, snap, [{ id: "s1", text: "one", images: [] }], []).queue.steer.map(
        (s) => s.id,
      ),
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
  }
  // a PDF comes back with its name
  const paper = { mediaType: "application/pdf", data: "AA==", name: "paper.pdf" };
  assert.deepEqual(queuedOf({ id: "p", text: "", images: [paper] }).images, [paper]);
  // a follow up taken from the server comes whole with its images
  {
    const wire = { mediaType: "image/png", data: "AAAA" };
    assert.deepEqual(queuedOf({ id: "f", text: "later", images: [wire, wire] }), {
      id: "f",
      text: "later",
      images: [
        { ...wire, name: "image" },
        { ...wire, name: "image" },
      ],
    });
  }
  // edges: nothing to give back, a follow-up with several images, drafts with no words, and gathering nothing
  assert.deepEqual(giveBack(EMPTY_QUEUE, EMPTY_QUEUE, [], []), { queue: EMPTY_QUEUE, drafts: [] });
  assert.deepEqual(gather([]), { text: "", images: [] });
  assert.deepEqual(gather([card("a", ""), card("b", "Tiếng Việt"), card("c", "")]), {
    text: "Tiếng Việt",
    images: [],
  });
  const pic = { mediaType: "image/png", data: "AAAA" };
  assert.equal(queuedOf({ id: "f", text: "t", images: [pic, pic, pic] }).images.length, 3);
  assert.deepEqual(queuedOf({ id: "f", text: "", images: [] }), { id: "f", text: "", images: [] });
});
