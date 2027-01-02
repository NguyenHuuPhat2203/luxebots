import assert from "node:assert/strict";
import { test } from "node:test";
import type { ChannelMessage, ChatListing, QueueCard, QueueView } from "../../src/core/wire.ts";
import {
  abortTurn,
  applyQueue,
  applyTurns,
  beginTurn,
  contextOf,
  contextPct,
  contextTip,
  dropOldQueues,
  dropRead,
  dropSteer,
  EMPTY_QUEUE,
  endSteers,
  giveBack,
  joinDrafts,
  lastQueued,
  latestTodos,
  markSteerReached,
  markWithdrawFailed,
  markWithdrawing,
  mergeQueues,
  minutesSeconds,
  NO_TURNS,
  type Queue,
  type Queued,
  queuedOf,
  repoName,
  resyncTurns,
  seedTurns,
  sendSteer,
  sentLines,
  shownQueue,
  showProgress,
} from "../../ui/src/dock.ts";
import { byChannel, linesOf } from "../../ui/src/feed.ts";
import { money, tokens } from "../../ui/src/format.ts";
import type { TraceMessage } from "../../ui/src/types.ts";

const own = (lines: readonly ChannelMessage[], chat: string): ChannelMessage[] =>
  linesOf(byChannel(lines), chat);

const card = (id: string, text = id, images: Queued["images"] = []): Queued => ({
  id,
  text,
  images,
});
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
const chat = (id: string, running: boolean): ChatListing => ({
  id,
  title: id,
  updatedAt: 0,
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
  function turnMessagesMarkAChatRunningAndKeepHowItsLastTurnEnded(): void {
    let turns = applyTurns(NO_TURNS, [turn("a", true), turn("b", true)]);
    assert.deepEqual([...turns.running], ["a", "b"]);
    turns = applyTurns(turns, [
      turn("a", false, "stopped"),
      { type: "human", channel: "a", text: "x" },
    ]);
    assert.deepEqual([...turns.running], ["b"]);
    assert.deepEqual(turns.ended.a, { ended: "stopped", sequence: 1 });
    turns = applyTurns(turns, [turn("a", true), turn("a", false)]);
    assert.deepEqual(
      turns.ended.a,
      { ended: "done", sequence: 2 },
      "no `ended` is a turn that was done",
    );
    assert.equal(applyTurns(turns, []), turns);
  }
  turnMessagesMarkAChatRunningAndKeepHowItsLastTurnEnded();
  function beginAndAbortMakeAChatBusyBeforeTheServerSaysSoAndTakeItBack(): void {
    const turns = beginTurn(NO_TURNS, "a");
    assert.ok(turns.running.has("a"));
    const back = abortTurn(turns, "a");
    assert.ok(!back.running.has("a"));
    assert.deepEqual(back.ended, {}, "a refused send is no turn that ended");
    assert.ok(
      seedTurns(turns, [chat("a", false)]).running.has("a"),
      "the stream's word on a begun chat stands: a later chat list that says idle does not undo it",
    );
  }
  beginAndAbortMakeAChatBusyBeforeTheServerSaysSoAndTakeItBack();
  function theChatListSeedsOnlyTheChatsTheStreamHasNotSpokenOf(): void {
    const spoken = applyTurns(NO_TURNS, [turn("a", false, "done")]);
    const turns = seedTurns(spoken, [chat("a", true), chat("b", true), chat("c", false)]);
    assert.deepEqual([...turns.running], ["b"]);
    assert.equal(seedTurns(turns, [chat("b", true)]), turns, "nothing changed: the same object");
  }
  theChatListSeedsOnlyTheChatsTheStreamHasNotSpokenOf();
  function aReconnectTakesTheServersListAndEndsTheChatsThatStoppedUnseenAsUnseen(): void {
    const turns = applyTurns(NO_TURNS, [turn("a", true), turn("b", true)]);
    const settled = resyncTurns(turns, [chat("b", true), chat("c", true)]);
    assert.deepEqual([...settled.running].sort(), ["b", "c"]);
    assert.deepEqual(settled.ended.a, { ended: "unseen", sequence: 1 });
    assert.equal(settled.ended.b, undefined);
  }
  aReconnectTakesTheServersListAndEndsTheChatsThatStoppedUnseenAsUnseen();
  function anUnseenEndTakesTheSteersLikeAFailure(): void {
    const queue = sendSteer(EMPTY_QUEUE, card("s"));
    assert.deepEqual(endSteers(queue, "unseen").steer, []);
    assert.equal(endSteers(queue, "done"), queue);
  }
  anUnseenEndTakesTheSteersLikeAFailure();
  assert.equal(
    applyTurns(NO_TURNS, [{ type: "human", channel: "a", text: "x" }]).running.size,
    0,
    "edges: an empty batch, lines that are no turn, a chat that ends with no turn begun, and a list with nothing in it",
  );
  const lone = applyTurns(NO_TURNS, [turn("z", false, "failed")]);
  assert.deepEqual(lone.ended.z, { ended: "failed", sequence: 1 });
  assert.equal(lone.known.has("z"), true);
  assert.equal(seedTurns(NO_TURNS, []), NO_TURNS);
  const busy = applyTurns(NO_TURNS, [turn("a", true), turn("b", false, "done")]);
  const gone = resyncTurns(busy, []);
  assert.deepEqual(
    [...gone.running],
    [],
    "a reconnect with no chat running ends every chat that ran, once each; one that was idle ends nothing",
  );
  assert.deepEqual(gone.ended.a, { ended: "unseen", sequence: 1 });
  assert.deepEqual(gone.ended.b, { ended: "done", sequence: 1 }, "untouched");
  assert.deepEqual(resyncTurns(gone, []).ended, gone.ended, "nothing ran: no second end");
  assert.deepEqual(
    resyncTurns(NO_TURNS, [chat("x", false)]).running.size,
    0,
    "nothing ran and nothing runs",
  );
  const twice = resyncTurns(
    applyTurns(NO_TURNS, [turn("a", true), turn("a", false), turn("a", true)]),
    [],
  );
  assert.deepEqual(
    twice.ended.a,
    { ended: "unseen", sequence: 2 },
    "an unseen end counts after a done one",
  );
});

test("test_the_servers_queue_views_are_merged_replaced_and_shown_with_this_tabs_steers", () => {
  function aQueueListThatStartedBeforeAQueueMessageKeepsThatChatsView(): void {
    const view = (text: string): QueueView => ({
      cards: [{ id: text, text, images: 0 }],
      paused: null,
    });
    const fresh = { a: view("old-a"), b: view("old-b"), c: view("c") };
    const current = { a: view("new-a") };
    const merged = mergeQueues(fresh, current, new Set(["a", "b"]));
    assert.deepEqual(
      merged,
      { a: view("new-a"), c: view("c") },
      "b was emptied by a message that came after the request began",
    );
    assert.deepEqual(mergeQueues(fresh, current, new Set()), fresh);
  }
  aQueueListThatStartedBeforeAQueueMessageKeepsThatChatsView();
  function aQueueMessageReplacesThatChatsViewAndAnEmptyOneRemovesIt(): void {
    const queueMessage = (
      chat: string,
      ids: string[],
      paused: QueueView["paused"] = null,
    ): Extract<ChannelMessage, { type: "queue" }> =>
      ({
        type: "queue",
        channel: chat,
        cards: ids.map((i) => cardOf(i)),
        paused,
      }) as Extract<ChannelMessage, { type: "queue" }>;
    let views = applyQueue({}, queueMessage("a", ["x", "y"], "stopped"));
    views = applyQueue(views, queueMessage("b", ["z"]));
    assert.deepEqual(Object.keys(views).sort(), ["a", "b"]);
    assert.equal(views.a.paused, "stopped");
    views = applyQueue(views, queueMessage("a", ["y"]));
    assert.deepEqual(
      views.a.cards.map((f) => f.id),
      ["y"],
      "the next message replaces the view",
    );
    assert.equal(views.a.paused, null);
    views = applyQueue(views, queueMessage("a", []));
    assert.deepEqual(Object.keys(views), ["b"], "an emptied queue is none");
  }
  aQueueMessageReplacesThatChatsViewAndAnEmptyOneRemovesIt();
  function theTabShowsTheServersFollowUpsAndPauseWithItsOwnSteers(): void {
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
      "the steers are this tab's, whatever the server says",
    );
    const other = shownQueue(undefined, { cards: [...view.follow], paused: view.paused });
    assert.deepEqual(
      other.follow,
      shown.follow,
      "another tab sees the same follow-ups and none of these steers",
    );
    assert.deepEqual(other.steer, []);
    assert.deepEqual(
      shownQueue(undefined, undefined),
      EMPTY_QUEUE,
      "a chat the server holds nothing for shows an empty queue that waits for nothing",
    );
  }
  theTabShowsTheServersFollowUpsAndPauseWithItsOwnSteers();
  function theQueuesAndClaimsAnOlderPageStoredAreRemovedAndNothingElse(): void {
    const kept = new Map([
      ["queue:web:1f", '[{"id":"a"}]'],
      ["queue:", "[]"],
      ["queue-sent:a", "1"],
      ["chat", "web:1f"],
      ["view", "chat"],
    ]);
    const store = {
      get length(): number {
        return kept.size;
      },
      key: (i: number): string | null => [...kept.keys()][i] ?? null,
      removeItem: (k: string): void => void kept.delete(k),
    };
    dropOldQueues(store);
    assert.deepEqual(
      [...kept.keys()],
      ["chat", "view"],
      "only what an older page stored is removed",
    );
  }
  theQueuesAndClaimsAnOlderPageStoredAreRemovedAndNothingElse();
  const empty = new Map<string, string>();
  dropOldQueues({
    length: 0,
    key: (): null => null,
    removeItem: (k: string): void => void empty.delete(k),
  });
  dropOldQueues({
    length: 1,
    key: (): string => "chat",
    removeItem: (): never => assert.fail("only queue keys go"),
  });
  const others = new Map([
    ["queued", "1"],
    ["my-queue:x", "1"],
    ["queue", "1"],
  ]);
  dropOldQueues({
    get length(): number {
      return others.size;
    },
    key: (i: number): string | null => [...others.keys()][i] ?? null,
    removeItem: (k: string): void => void others.delete(k),
  });
  assert.deepEqual(
    [...others.keys()],
    ["queued", "my-queue:x", "queue"],
    "only `queue:` and `queue-sent:` go",
  );
  assert.deepEqual(mergeQueues({}, {}, new Set()), {});
  assert.deepEqual(
    mergeQueues({}, { a: { cards: [], paused: null } }, new Set(["a"])),
    {
      a: { cards: [], paused: null },
    },
    "the later message's view stands as it is",
  );
});

test("test_what_the_dock_reads_off_the_lines_sent_todos_context_the_clock_and_numbers", () => {
  function theLinesSentInAChatOldestFirstWithoutALineTwiceInARow(): void {
    const say = (channel: string, text: string): ChannelMessage => ({
      type: "human",
      channel,
      text,
    });
    const messages = [
      say("a", "one"),
      say("b", "other"),
      say("a", "two"),
      say("a", "two"),
      trace("text"),
      say("a", "one"),
    ];
    assert.deepEqual(sentLines(own(messages, "a")), ["one", "two", "one"]);
    assert.deepEqual(sentLines(own(messages, "a"), 2), ["two", "one"]);
    const pics: ChannelMessage[] = [
      say("a", "one"),
      { type: "human", channel: "a", text: "", images: 2 },
      say("a", "two"),
    ];
    assert.deepEqual(
      sentLines(own(pics, "a")),
      ["one", "two"],
      "a line of images only has no words to bring back",
    );
  }
  theLinesSentInAChatOldestFirstWithoutALineTwiceInARow();
  function theLatestTopLevelTodoListAndWhenThePanelShows(): void {
    const list = (...statuses: string[]): { todos: object[] } => ({
      todos: statuses.map((status, i) => ({ content: `c${i}`, activeForm: `doing ${i}`, status })),
    });
    const use = (input: unknown, extra: Record<string, unknown> = {}): TraceMessage =>
      trace("tool_use", { tool: "TodoWrite", input, ...extra });
    const messages: ChannelMessage[] = [
      use(list("pending")),
      use(list("completed", "in_progress", "pending", "weird")),
      use(list("completed"), { parent: "agent" }),
      use(list("completed"), { channel: "other" }),
      trace("tool_use", { tool: "Read" }),
    ];
    const todos = latestTodos(own(messages, ""));
    assert.deepEqual(
      todos?.map((t) => t.status),
      ["completed", "in_progress", "pending", "pending"],
      "a subagent's list and another chat's are not the chat's",
    );
    assert.equal(todos?.[1].activeForm, "doing 1");
    assert.equal(latestTodos(own([], "")), null);
    assert.equal(latestTodos(own([use({ todos: "no" })], "")), null);
    const done = latestTodos(own([use(list("completed", "completed"))], ""));
    assert.equal(showProgress(todos, false), true, "items open");
    assert.equal(showProgress(done, true), true, "the turn runs");
    assert.equal(showProgress(done, false), false, "all done and over");
    assert.equal(showProgress(null, true), false);
    assert.equal(showProgress([], true), false);
  }
  theLatestTopLevelTodoListAndWhenThePanelShows();
  assert.equal(minutesSeconds(0), "0:00");
  assert.equal(minutesSeconds(42.9), "0:42");
  assert.equal(minutesSeconds(125), "2:05");
  assert.equal(minutesSeconds(-3), "0:00");
  function contextComesFromTheLatestDeveloperResultWithItsWindow(): void {
    const resultLine = (input: object, extra: Record<string, unknown> = {}): TraceMessage =>
      trace("result", { input, ...extra });
    const messages: ChannelMessage[] = [
      resultLine({ contextTokens: 1000, contextWindow: 200_000 }),
      resultLine({ contextTokens: 84_200, contextWindow: 200_000 }),
      resultLine({ contextTokens: 5 }, { role: "quality-assurance" }),
      resultLine({ contextTokens: 7 }, { parent: "x" }),
      resultLine({ contextTokens: 9 }, { channel: "other" }),
      resultLine({ costUsd: 1 }),
    ];
    const context = contextOf(own(messages, ""));
    assert.deepEqual(context, { used: 84_200, window: 200_000 });
    assert.equal(context && contextPct(context), 42);
    assert.equal(context && contextTip(context), "84k of 200k tokens");
    const bare = contextOf(own([resultLine({ contextTokens: 84_200 })], ""));
    assert.deepEqual(bare, { used: 84_200, window: undefined });
    assert.equal(bare && contextPct(bare), undefined);
    assert.equal(bare && contextTip(bare), "84k tokens");
    assert.equal(contextOf(own([], "")), null);
  }
  contextComesFromTheLatestDeveloperResultWithItsWindow();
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
  assert.deepEqual(
    sentLines(own([], "a")),
    [],
    "edges: no line sent, a limit of one, Vietnamese lines, a repeat that is not back to back",
  );
  const say = (text: string): ChannelMessage => ({ type: "human", channel: "a", text });
  assert.deepEqual(sentLines(own([say("một"), say("hai"), say("một")], "a"), 1), ["một"]);
  assert.deepEqual(sentLines(own([say("Sửa lỗi")], "a")), ["Sửa lỗi"]);
  assert.deepEqual(
    sentLines(own([say("a"), say("b")], "a"), 0),
    ["a", "b"],
    "BUG?: a limit of 0 returns every line (slice(-0))",
  );
  assert.equal(minutesSeconds(3600), "60:00", "the clock: an hour, a fraction, a missing number");
  assert.equal(minutesSeconds(59.99), "0:59");
  assert.equal(minutesSeconds(Number.NaN), "NaN:NaN", 'BUG?: a NaN time reads "NaN:NaN"');
  assert.deepEqual(
    contextOf(own([trace("result", { input: { contextTokens: 5, contextWindow: 0 } })], "")),
    {
      used: 5,
      window: undefined,
    },
    "the window: zero or negative is unknown, and a whole percent rounds",
  );
  assert.equal(contextPct({ used: 1, window: 3 }), 33);
  assert.equal(contextPct({ used: 300_000, window: 200_000 }), 150);
  assert.equal(contextTip({ used: 950 }), "950 tokens");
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
  assert.equal(
    showProgress([{ content: "a", activeForm: "a", status: "completed" }], false),
    false,
    "a todo list whose status is odd and a list that is all done and over",
  );
  assert.deepEqual(
    latestTodos(own([trace("tool_use", { tool: "TodoWrite", input: { todos: [] } })], "")),
    [],
    "an empty list is a list",
  );
});

const steers = (...ids: string[]): Queue =>
  ids.reduce((queue, id) => sendSteer(queue, card(id)), EMPTY_QUEUE);
const steerOf = (queue: Queue): string | null => {
  const last = lastQueued(queue);
  return last?.kind === "steer" ? last.item.id : null;
};

test("test_a_steer_shows_until_the_developer_read_it_and_alt_up_takes_back_the_last_one_that_can_be", () => {
  function aSteerCardShowsUntilTheDeveloperReadIt(): void {
    const queue = sendSteer(EMPTY_QUEUE, card("s1"));
    assert.deepEqual(
      queue.steer.map((s) => [s.id, s.reached]),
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
      "nothing read: the same queue",
    );
    assert.equal(dropSteer(read, "s2").steer.length, 0);
  }
  aSteerCardShowsUntilTheDeveloperReadIt();
  function aTurnThatEndsWellKeepsTheWaitingSteersAndOneThatStoppedOrFailedDropsThem(): void {
    const queue = { ...steers("s1"), follow: [cardOf("f")], paused: null };
    const done = endSteers(queue, "done");
    assert.equal(done.steer.length, 1, "the server runs it as the next turn and says `delivered`");
    for (const how of ["stopped", "failed"] as const) {
      const out = endSteers(queue, how);
      assert.equal(out.steer.length, 0);
      assert.equal(
        out.follow.length,
        1,
        "the follow-ups are the server's: this does not touch them",
      );
    }
  }
  aTurnThatEndsWellKeepsTheWaitingSteersAndOneThatStoppedOrFailedDropsThem();
  function altUpTakesTheLastFollowUpFirstThenTheLastSteerThatCanStillBeWithdrawn(): void {
    const queue = { ...steers("s1", "s2"), follow: [cardOf("f1"), cardOf("f2")] };
    assert.deepEqual(lastQueued(queue), { kind: "follow", id: "f2" });
    const rest = { ...queue, follow: [] };
    assert.equal(steerOf(rest), "s2");
    const reach = markSteerReached(rest, "s2");
    assert.equal(
      reach.steer[1].reached,
      true,
      "a withdraw that found s2 with the developer: it stays, shown as reached, and Alt+Up goes to s1",
    );
    assert.equal(steerOf(reach), "s1");
    assert.equal(lastQueued(markSteerReached(reach, "s1")), null);
    assert.equal(lastQueued(EMPTY_QUEUE), null);
  }
  altUpTakesTheLastFollowUpFirstThenTheLastSteerThatCanStillBeWithdrawn();
  function aSteerBeingTakenBackIsSkippedByASecondAltUpUntilTheRequestFails(): void {
    const queue = steers("s1", "s2");
    const taken = markWithdrawing(queue, "s2");
    assert.equal(steerOf(taken), "s1", "not s2 again: its withdraw is on its way");
    assert.equal(lastQueued(markWithdrawing(taken, "s1")), null);
    assert.equal(
      steerOf(markWithdrawFailed(taken, "s2")),
      "s2",
      "no answer: it can be tried again",
    );
    const found = markSteerReached(taken, "s2");
    assert.deepEqual(
      found.steer.map((s) => [s.reached, s.taking]),
      [
        [false, false],
        [true, false],
      ],
      "the withdraw found it with the developer",
    );
  }
  aSteerBeingTakenBackIsSkippedByASecondAltUpUntilTheRequestFails();
  assert.equal(
    lastQueued(markWithdrawing(EMPTY_QUEUE, "x")),
    null,
    "edges: nothing queued, ids that are not there, the same id sent twice, taking and reaching what is not there",
  );
  assert.deepEqual(dropSteer(EMPTY_QUEUE, "x"), EMPTY_QUEUE);
  assert.deepEqual(
    markSteerReached(steers("s1"), "nope").steer.map((s) => s.reached),
    [false],
  );
  assert.deepEqual(
    markWithdrawFailed(steers("s1"), "nope").steer.map((s) => s.taking),
    [false],
  );
  assert.deepEqual(
    steers("s1", "s1").steer.length,
    2,
    "the page never sends one id twice; the queue does not hide it",
  );
  assert.equal(dropSteer(steers("s1", "s1"), "s1").steer.length, 0, "and a withdraw takes both");
  const paused = { ...steers("s1"), follow: [cardOf("f")], paused: "stopped" as const };
  assert.deepEqual(
    lastQueued(paused),
    { kind: "follow", id: "f" },
    "a paused queue still gives its last follow-up back, and the pause is kept when the steers go",
  );
  assert.equal(endSteers(paused, "stopped").paused, "stopped");
});

test("test_esc_gives_everything_back_to_the_composer_whole", () => {
  function escGivesBackTheSteersOfBackWithTheirImagesThenEveryFollowUpWhole(): void {
    const img = { mediaType: "image/png", data: "AAAA", name: "a.png" };
    const snap: Queue = {
      follow: [],
      steer: [
        { ...card("s1", "one", [img]), reached: false, taking: false },
        { ...card("s2", "two"), reached: false, taking: false },
      ],
      paused: null,
    };
    const wire = { mediaType: "image/png", data: "AAAA" };
    const follow = [
      { id: "f1", text: "f1", images: [] },
      { id: "f2", text: "later", images: [wire] },
    ];
    const live: Queue = { ...snap, steer: [] };
    const out = giveBack(live, snap, [{ id: "s1", text: "one", images: [] }], follow);
    assert.deepEqual(
      out.drafts.map((d) => [d.id, d.text, d.images.length]),
      [
        ["s1", "one", 1],
        ["f1", "f1", 0],
        ["f2", "later", 1],
      ],
      "the server gave back only s1 (the developer read s2), and its follow-ups with their images",
    );
    assert.deepEqual(joinDrafts(out.drafts), {
      text: "one\n\nf1\n\nlater",
      images: [img, { ...wire, name: "image" }],
    });
    assert.deepEqual(
      giveBack(snap, snap, [{ id: "s1", text: "one", images: [] }], []).queue.steer.map(
        (s) => s.id,
      ),
      ["s2"],
      "the steers of `back` leave the live queue; the others stay",
    );
    assert.deepEqual(
      giveBack(EMPTY_QUEUE, EMPTY_QUEUE, [{ id: "x", text: "", images: [wire] }], []).drafts,
      [{ id: "x", text: "", images: [{ ...wire, name: "image" }] }],
      "a steer the page does not know (another tab sent it, or it reloaded) comes back with the server's images",
    );
    assert.deepEqual(
      giveBack(EMPTY_QUEUE, EMPTY_QUEUE, [{ id: "y", text: "t", images: [] }], []).drafts,
      [{ id: "y", text: "t", images: [] }],
    );
  }
  escGivesBackTheSteersOfBackWithTheirImagesThenEveryFollowUpWhole();
  const paper = { mediaType: "application/pdf", data: "AA==", name: "paper.pdf" };
  assert.deepEqual(
    queuedOf({ id: "p", text: "", images: [paper] }).images,
    [paper],
    "a PDF comes back with its name",
  );
  function aFollowUpTakenFromTheServerComesWholeWithItsImages(): void {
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
  aFollowUpTakenFromTheServerComesWholeWithItsImages();
  assert.deepEqual(
    giveBack(EMPTY_QUEUE, EMPTY_QUEUE, [], []),
    { queue: EMPTY_QUEUE, drafts: [] },
    "edges: nothing to give back, a follow-up with several images, drafts with no words, and gathering nothing",
  );
  assert.deepEqual(joinDrafts([]), { text: "", images: [] });
  assert.deepEqual(joinDrafts([card("a", ""), card("b", "Tiếng Việt"), card("c", "")]), {
    text: "Tiếng Việt",
    images: [],
  });
  const pic = { mediaType: "image/png", data: "AAAA" };
  assert.equal(queuedOf({ id: "f", text: "t", images: [pic, pic, pic] }).images.length, 3);
  assert.deepEqual(queuedOf({ id: "f", text: "", images: [] }), { id: "f", text: "", images: [] });
});
