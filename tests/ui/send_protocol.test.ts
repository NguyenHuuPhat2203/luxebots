import assert from "node:assert/strict";
import test from "node:test";
import type { QueuedMessage } from "../../src/core/wire.ts";
import type { CallResult } from "../../ui/src/api.ts";
import {
  dropSteer,
  EMPTY_QUEUE,
  giveBack,
  markSteerReached,
  markWithdrawFailed,
  markWithdrawing,
  type Queue,
  type Queued,
  sendSteer,
} from "../../ui/src/dock.ts";
import {
  deliver,
  dequeue,
  followUp,
  type SendDependencies,
  sendDraft,
  sendNext,
  stop,
  takeBack,
  takeCard,
} from "../../ui/src/send_protocol.ts";

const CHAT = "web:c1";
const msg = (id: string, text: string = id): Queued => ({ id, text, images: [] });
const ok = <T>(body: T): CallResult<T> => ({ ok: true, body });
const refused = (error: string): CallResult<never> => ({ ok: false, error, status: 400 });

type Answering = (url: string) => CallResult<unknown> | Promise<CallResult<unknown>>;
type Post = { url: string; body: Record<string, unknown> };
type Harness = {
  ports: SendDependencies;
  log: string[];
  given: Queued[][];
  posts: Post[];
  queue: () => Queue;
};
type QueueUnderTest = { ops: SendDependencies["queue"]; queue: () => Queue };

function queueUnderTest(): QueueUnderTest {
  let queue: Queue = EMPTY_QUEUE;
  const ops: SendDependencies["queue"] = {
    now: (): Queue => queue,
    steer: (_: string, message: Queued): void => {
      queue = sendSteer(queue, message);
    },
    dropSteer: (_: string, id: string): void => {
      queue = dropSteer(queue, id);
    },
    reached: (_: string, id: string): void => {
      queue = markSteerReached(queue, id);
    },
    taking: (_: string, id: string): void => {
      queue = markWithdrawing(queue, id);
    },
    released: (_: string, id: string): void => {
      queue = markWithdrawFailed(queue, id);
    },
    giveBack: (
      _: string,
      snapshot: Queue,
      back: readonly QueuedMessage[],
      follow: readonly QueuedMessage[],
    ): Queued[] => {
      const result = giveBack(queue, snapshot, back, follow);
      queue = result.queue;
      return result.drafts;
    },
  };
  return { ops, queue: (): Queue => queue };
}

function rig(answer: Answering): Harness {
  const queued = queueUnderTest();
  const log: string[] = [];
  const given: Queued[][] = [];
  const posts: Post[] = [];
  let ids = 0;
  const ports: SendDependencies = {
    post: async (url: string, body: unknown) => {
      posts.push({ url, body: body as Record<string, unknown> });
      log.push(`post ${url}`);
      return (await answer(url)) as never;
    },
    pick: { model: "auto", effort: "auto" },
    begin: (chat: string): boolean => {
      log.push(`begin ${chat}`);
      return true;
    },
    abort: (chat: string): void => void log.push(`abort ${chat}`),
    notify: (_: string, text: string): void => void log.push(`note ${text}`),
    queue: queued.ops,
    give: (drafts: readonly Queued[]): void => void given.push([...drafts]),
    markBack: (ids: readonly string[]): void => void log.push(`back ${ids.join(",")}`),
    inflight: new Map(),
    newId: (): string => `id${++ids}`,
  };
  return { ports, log, given, posts, queue: queued.queue };
}

test("test_a_line_begins_a_turn_a_refusal_takes_it_back_and_a_follow_up_goes_where_the_turn_allows", async () => {
  {
    const harness = rig(() => refused("not logged in"));
    assert.equal(
      await deliver(harness.ports, CHAT, "hi", []),
      false,
      "a line that is no command begins a turn and a refusal takes it back",
    );
    assert.deepEqual(harness.log, [
      "begin web:c1",
      "post /api/lobby",
      "abort web:c1",
      "note not logged in",
    ]);
    const commands = rig(() => ok({}));
    assert.equal(await deliver(commands.ports, CHAT, "/stats", []), true);
    assert.deepEqual(commands.log, ["post /api/lobby"], "a command starts no turn");
  }
  {
    const harness = rig(() => refused("not logged in"));
    followUp(harness.ports, CHAT, { text: "after", images: [] }, true);
    await new Promise((res) => setImmediate(res));
    assert.deepEqual(
      harness.given,
      [[msg("id1", "after")]],
      "a follow up the server refuses goes back to the composer",
    );
    assert.equal(harness.posts[0].body.kind, "follow_up");
  }
  {
    const harness = rig(() => refused("not logged in"));
    sendDraft(harness.ports, CHAT, { text: "hi", images: [] }, false);
    sendDraft(harness.ports, CHAT, { text: "/stats", images: [] }, false);
    await new Promise((res) => setImmediate(res));
    assert.deepEqual(
      harness.given,
      [[msg("id1", "hi")]],
      "so does a line that would have begun a turn; a refused command does not",
    );
  }
  {
    const harness = rig(() => ok({}));
    followUp(harness.ports, CHAT, { text: "now", images: [] }, false);
    assert.equal(
      "kind" in harness.posts[0].body,
      false,
      "a follow up with no turn running is a plain send",
    );
    sendDraft(harness.ports, CHAT, { text: "  ", images: [] }, false);
    assert.equal(harness.posts.length, 1, "nothing to send");
  }
  const busy = rig(() => refused("no"));
  busy.ports.begin = (): boolean => false;
  assert.equal(
    await deliver(busy.ports, CHAT, "hi", []),
    false,
    "edges: a chat that ran already is not aborted by a refusal, a command typed while a turn runs steers nothing, a blank follow-up and a blank draft send nothing, an image alone is a message, Vietnamese text goes whole",
  );
  assert.deepEqual(busy.log, ["post /api/lobby", "note no"]);
  const cmd = rig(() => ok({}));
  sendDraft(cmd.ports, CHAT, { text: "/stats", images: [] }, true);
  assert.deepEqual(cmd.queue().steer, []);
  assert.equal(cmd.posts.length, 1);
  followUp(cmd.ports, CHAT, { text: "/stats", images: [] }, true);
  assert.equal("kind" in cmd.posts[1].body, false, "a command is never kept for later");
  followUp(cmd.ports, CHAT, { text: "", images: [] }, true);
  sendDraft(cmd.ports, CHAT, { text: "\n", images: [] }, true);
  assert.equal(cmd.posts.length, 2);
  const pic = { mediaType: "image/png", data: "AAAA", name: "a.png" };
  sendDraft(cmd.ports, CHAT, { text: "", images: [pic] }, false);
  assert.equal(cmd.posts.length, 3);
  sendDraft(cmd.ports, CHAT, { text: "Sửa lỗi đăng nhập", images: [] }, true);
  assert.equal(cmd.posts[3].body.text, "Sửa lỗi đăng nhập");
  assert.equal(cmd.queue().steer.length, 1, "a steer card shows at once");
  assert.equal(cmd.ports.inflight.size <= 1, true);
});

test("test_a_withdraw_waits_for_the_steer_to_land_is_not_repeated_and_is_tried_again_when_unanswered", async () => {
  {
    const landing = Promise.withResolvers<CallResult<unknown>>();
    const harness = rig((url) => (url === "/api/lobby" ? landing.promise : ok({ removed: true })));
    sendDraft(harness.ports, CHAT, { text: "later", images: [] }, true);
    const taken = takeBack(harness.ports, CHAT, msg("id1", "later"));
    await Promise.resolve();
    assert.equal(
      harness.log.includes("post /api/lobby/withdraw"),
      false,
      "a withdraw waits for the steers own request to land; steers: its request is still on its way; not before the steer landed",
    );
    assert.equal(harness.queue().steer[0].taking, true);
    landing.resolve(ok({}));
    await taken;
    assert.ok(
      harness.log.indexOf("post /api/lobby/withdraw") > harness.log.indexOf("post /api/lobby"),
    );
    assert.deepEqual(harness.queue().steer, [], "it left the queue");
    assert.deepEqual(harness.given, [[msg("id1", "later")]], "and went back to the composer");
    assert.ok(harness.log.includes("back id1"));
  }
  {
    const harness = rig((url) =>
      url === "/api/lobby" ? refused("image too big") : ok({ removed: true }),
    );
    sendDraft(harness.ports, CHAT, { text: "x", images: [] }, true);
    await takeBack(harness.ports, CHAT, msg("id1", "x"));
    assert.equal(
      harness.posts.some((p) => p.url === "/api/lobby/withdraw"),
      false,
      "a refused steer is not withdrawn again",
    );
    assert.deepEqual(harness.queue().steer, [], "the refusal dropped the card");
    assert.equal(harness.given.length, 1, "the text came back once, from the refusal");
  }
  {
    const answering = Promise.withResolvers<CallResult<unknown>>();
    const harness = rig((url) => (url === "/api/lobby/withdraw" ? answering.promise : ok({})));
    harness.ports.queue.steer(CHAT, msg("s1"));
    const first = takeBack(harness.ports, CHAT, msg("s1"));
    await takeBack(harness.ports, CHAT, msg("s1"));
    assert.equal(
      harness.posts.filter((p) => p.url === "/api/lobby/withdraw").length,
      1,
      "a second press while the withdraw is on its way does nothing",
    );
    answering.resolve(ok({ removed: false }));
    await first;
    assert.equal(harness.queue().steer[0].reached, true, "the developer had it already");
    assert.equal(harness.given.length, 0);
    assert.match(harness.log.at(-1) ?? "", /already with the developer/);
  }
  {
    const harness = rig(() => refused("The server did not answer."));
    harness.ports.queue.steer(CHAT, msg("s1"));
    await takeBack(harness.ports, CHAT, msg("s1"));
    assert.equal(
      harness.queue().steer[0].taking,
      false,
      "a withdraw that got no answer can be tried again",
    );
    assert.equal(harness.log.at(-1), "note The server did not answer.");
  }
  const none = rig(() => ok({}));
  await takeBack(none.ports, CHAT, msg("ghost"));
  assert.deepEqual(
    none.posts,
    [],
    "edges: a card the queue does not hold is not withdrawn, and nothing is posted for it",
  );
});

test("test_stop_and_alt_up_give_back_what_the_server_holds_and_nothing_when_it_refuses", async () => {
  {
    const shot = { mediaType: "image/png", data: "AAA", name: "a.png" };
    const back: QueuedMessage[] = [{ id: "s1", text: "one", images: [] }];
    const follow: QueuedMessage[] = [{ id: "f1", text: "later", images: [] }];
    const harness = rig(() => ok({ stopped: true, back, followUps: follow }));
    harness.ports.queue.steer(CHAT, { id: "s1", text: "one", images: [shot] });
    await stop(harness.ports, CHAT);
    assert.ok(harness.log.includes("back s1"));
    assert.deepEqual(
      harness.given[0].map((message) => [message.id, message.images.length]),
      [
        ["s1", 1],
        ["f1", 0],
      ],
    );
    assert.deepEqual(
      harness.queue().steer,
      [],
      "the server sent none: the tab's own card had the image",
    );
  }
  {
    const harness = rig(() => refused("nothing runs"));
    harness.ports.queue.steer(CHAT, msg("s1"));
    await stop(harness.ports, CHAT);
    assert.equal(harness.given.length, 0, "a stop the server refuses gives nothing back");
    assert.equal(harness.queue().steer.length, 1);
    assert.equal(harness.log.at(-1), "note nothing runs");
  }
  {
    const harness = rig(() => ok({ item: { id: "f1", text: "later", images: [] } }));
    harness.ports.queue.now = (): Queue => ({
      follow: [{ id: "f1", text: "later", images: 0 }],
      steer: [],
      paused: null,
    });
    await dequeue(harness.ports, CHAT);
    assert.deepEqual(
      harness.posts,
      [{ url: "/api/queue/take", body: { chat: CHAT, id: "f1" } }],
      "alt up takes the last follow up whole out of the servers queue",
    );
    assert.deepEqual(harness.given, [[msg("f1", "later")]]);
  }
  const gone = rig(() => ok({ item: null }));
  gone.ports.queue.now = (): Queue => ({
    follow: [{ id: "f1", text: "later", images: 0 }],
    steer: [],
    paused: null,
  });
  await dequeue(gone.ports, CHAT);
  assert.deepEqual(
    gone.given,
    [],
    "edges: a follow-up that left the queue already gives nothing, a take the server refuses says why, nothing queued posts nothing",
  );
  const refusedTake = rig(() => refused("not logged in"));
  assert.equal(await takeCard(refusedTake.ports, CHAT, "f1"), null);
  assert.equal(refusedTake.log.at(-1), "note not logged in");
  const idle = rig(() => ok({}));
  await dequeue(idle.ports, CHAT);
  assert.deepEqual(idle.posts, []);
  const next = rig(() => ok({}));
  await sendNext(next.ports, CHAT);
  assert.deepEqual(
    next.posts,
    [{ url: "/api/queue/next", body: { chat: CHAT } }],
    "send next: the server's word is only told when it refuses",
  );
  assert.deepEqual(next.log, ["post /api/queue/next"]);
  const nope = rig(() => refused("nothing waits"));
  await sendNext(nope.ports, CHAT);
  assert.equal(nope.log.at(-1), "note nothing waits");
  const quiet = rig(() => ok({ stopped: true, back: [], followUps: [] }));
  await stop(quiet.ports, CHAT);
  assert.deepEqual(
    quiet.given,
    [[]],
    "stop with nothing queued gives nothing back but still marks no one",
  );
  assert.ok(quiet.log.includes("back "));
});
