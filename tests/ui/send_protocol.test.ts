import assert from "node:assert/strict";
import test from "node:test";
import type { QueuedMessage } from "../../src/core/wire.ts";
import type { CallResult } from "../../ui/src/api.ts";
import {
  dropSteer,
  EMPTY_QUEUE,
  giveBack,
  type Queue,
  type Queued,
  reached,
  released,
  sendSteer,
  taking,
} from "../../ui/src/dock.ts";
import {
  deliver,
  dequeue,
  followUp,
  type Ports,
  sendDraft,
  sendNext,
  stop,
  takeBack,
  takeCard,
} from "../../ui/src/send_protocol.ts";

const CHAT = "web:c1";
const msg = (id: string, text = id): Queued => ({ id, text, images: [] });
const ok = <T>(body: T): CallResult<T> => ({ ok: true, body });
const refused = (error: string): CallResult<never> => ({ ok: false, error, status: 400 });

/** Ports over a real queue (the pure functions of dock.ts), and a log of what the protocol did, in order. */
function rig(answer: (url: string) => CallResult<unknown> | Promise<CallResult<unknown>>) {
  let queue: Queue = EMPTY_QUEUE;
  const log: string[] = [];
  const given: Queued[][] = [];
  const posts: { url: string; body: Record<string, unknown> }[] = [];
  let ids = 0;
  const ports: Ports = {
    post: async (url, body) => {
      posts.push({ url, body: body as Record<string, unknown> });
      log.push(`post ${url}`);
      return (await answer(url)) as never;
    },
    pick: { model: "auto", effort: "auto" },
    begin: (chat) => {
      log.push(`begin ${chat}`);
      return true;
    },
    abort: (chat) => void log.push(`abort ${chat}`),
    notify: (_, text) => void log.push(`note ${text}`),
    queue: {
      now: () => queue,
      steer: (_, m) => {
        queue = sendSteer(queue, m);
      },
      dropSteer: (_, id) => {
        queue = dropSteer(queue, id);
      },
      reached: (_, id) => {
        queue = reached(queue, id);
      },
      taking: (_, id) => {
        queue = taking(queue, id);
      },
      released: (_, id) => {
        queue = released(queue, id);
      },
      giveBack: (_, snap, back, follow) => {
        const out = giveBack(queue, snap, back, follow);
        queue = out.queue;
        return out.drafts;
      },
    },
    give: (d) => void given.push([...d]),
    markBack: (ids) => void log.push(`back ${ids.join(",")}`),
    inflight: new Map(),
    newId: () => `id${++ids}`,
  };
  return { ports, log, given, posts, queue: () => queue };
}

test("test_a_line_begins_a_turn_a_refusal_takes_it_back_and_a_follow_up_goes_where_the_turn_allows", async () => {
  // a line that is no command begins a turn and a refusal takes it back
  {
    const r = rig(() => refused("not logged in"));
    assert.equal(await deliver(r.ports, CHAT, "hi", []), false);
    assert.deepEqual(r.log, [
      "begin web:c1",
      "post /api/lobby",
      "abort web:c1",
      "note not logged in",
    ]);
    const c = rig(() => ok({}));
    assert.equal(await deliver(c.ports, CHAT, "/stats", []), true);
    assert.deepEqual(c.log, ["post /api/lobby"]); // a command starts no turn
  }
  // a follow up the server refuses goes back to the composer
  {
    const r = rig(() => refused("not logged in"));
    followUp(r.ports, CHAT, { text: "after", images: [] }, true);
    await new Promise((res) => setImmediate(res));
    assert.deepEqual(r.given, [[msg("id1", "after")]]);
    assert.equal(r.posts[0].body.kind, "follow_up");
  }
  // so does a line that would have begun a turn; a refused command does not
  {
    const r = rig(() => refused("not logged in"));
    sendDraft(r.ports, CHAT, { text: "hi", images: [] }, false);
    sendDraft(r.ports, CHAT, { text: "/stats", images: [] }, false);
    await new Promise((res) => setImmediate(res));
    assert.deepEqual(r.given, [[msg("id1", "hi")]]);
  }
  // a follow up with no turn running is a plain send
  {
    const r = rig(() => ok({}));
    followUp(r.ports, CHAT, { text: "now", images: [] }, false);
    assert.equal("kind" in r.posts[0].body, false);
    sendDraft(r.ports, CHAT, { text: "  ", images: [] }, false); // nothing to send
    assert.equal(r.posts.length, 1);
  }
  // edges: a chat that ran already is not aborted by a refusal, a command typed while a turn runs steers nothing,
  // a blank follow-up and a blank draft send nothing, an image alone is a message, Vietnamese text goes whole
  const busy = rig(() => refused("no"));
  busy.ports.begin = () => false;
  assert.equal(await deliver(busy.ports, CHAT, "hi", []), false);
  assert.deepEqual(busy.log, ["post /api/lobby", "note no"]);
  const cmd = rig(() => ok({}));
  sendDraft(cmd.ports, CHAT, { text: "/stats", images: [] }, true);
  assert.deepEqual(cmd.queue().steer, []);
  assert.equal(cmd.posts.length, 1);
  followUp(cmd.ports, CHAT, { text: "/stats", images: [] }, true); // a command is never kept for later
  assert.equal("kind" in cmd.posts[1].body, false);
  followUp(cmd.ports, CHAT, { text: "", images: [] }, true);
  sendDraft(cmd.ports, CHAT, { text: "\n", images: [] }, true);
  assert.equal(cmd.posts.length, 2);
  const pic = { mediaType: "image/png", data: "AAAA", name: "a.png" };
  sendDraft(cmd.ports, CHAT, { text: "", images: [pic] }, false);
  assert.equal(cmd.posts.length, 3);
  sendDraft(cmd.ports, CHAT, { text: "Sửa lỗi đăng nhập", images: [] }, true);
  assert.equal(cmd.posts[3].body.text, "Sửa lỗi đăng nhập");
  assert.equal(cmd.queue().steer.length, 1); // a steer card shows at once
  assert.equal(cmd.ports.inflight.size <= 1, true);
});

test("test_a_withdraw_waits_for_the_steer_to_land_is_not_repeated_and_is_tried_again_when_unanswered", async () => {
  // a withdraw waits for the steers own request to land
  {
    const landing = Promise.withResolvers<CallResult<unknown>>();
    const r = rig((url) => (url === "/api/lobby" ? landing.promise : ok({ removed: true })));
    sendDraft(r.ports, CHAT, { text: "later", images: [] }, true); // steers: its request is still on its way
    const taken = takeBack(r.ports, CHAT, msg("id1", "later"));
    await Promise.resolve();
    assert.equal(r.log.includes("post /api/lobby/withdraw"), false); // not before the steer landed
    assert.equal(r.queue().steer[0].taking, true);
    landing.resolve(ok({}));
    await taken;
    assert.ok(r.log.indexOf("post /api/lobby/withdraw") > r.log.indexOf("post /api/lobby"));
    assert.deepEqual(r.queue().steer, []); // it left the queue
    assert.deepEqual(r.given, [[msg("id1", "later")]]); // and went back to the composer
    assert.ok(r.log.includes("back id1"));
  }
  // a refused steer is not withdrawn again
  {
    const r = rig((url) =>
      url === "/api/lobby" ? refused("image too big") : ok({ removed: true }),
    );
    sendDraft(r.ports, CHAT, { text: "x", images: [] }, true);
    await takeBack(r.ports, CHAT, msg("id1", "x"));
    assert.equal(
      r.posts.some((p) => p.url === "/api/lobby/withdraw"),
      false,
    );
    assert.deepEqual(r.queue().steer, []); // the refusal dropped the card
    assert.equal(r.given.length, 1); // the text came back once, from the refusal
  }
  // a second press while the withdraw is on its way does nothing
  {
    const answering = Promise.withResolvers<CallResult<unknown>>();
    const r = rig((url) => (url === "/api/lobby/withdraw" ? answering.promise : ok({})));
    r.ports.queue.steer(CHAT, msg("s1"));
    const first = takeBack(r.ports, CHAT, msg("s1"));
    await takeBack(r.ports, CHAT, msg("s1"));
    assert.equal(r.posts.filter((p) => p.url === "/api/lobby/withdraw").length, 1);
    answering.resolve(ok({ removed: false })); // the developer had it already
    await first;
    assert.equal(r.queue().steer[0].reached, true);
    assert.equal(r.given.length, 0);
    assert.match(r.log.at(-1) ?? "", /already with the developer/);
  }
  // a withdraw that got no answer can be tried again
  {
    const r = rig(() => refused("The server did not answer."));
    r.ports.queue.steer(CHAT, msg("s1"));
    await takeBack(r.ports, CHAT, msg("s1"));
    assert.equal(r.queue().steer[0].taking, false);
    assert.equal(r.log.at(-1), "note The server did not answer.");
  }
  // edges: a card the queue does not hold is not withdrawn, and nothing is posted for it
  const none = rig(() => ok({}));
  await takeBack(none.ports, CHAT, msg("ghost"));
  assert.deepEqual(none.posts, []);
});

test("test_stop_and_alt_up_give_back_what_the_server_holds_and_nothing_when_it_refuses", async () => {
  // stop gives back the steers with their images and every follow up
  {
    const shot = { mediaType: "image/png", data: "AAA", name: "a.png" };
    const back: QueuedMessage[] = [{ id: "s1", text: "one", images: [] }];
    const follow: QueuedMessage[] = [{ id: "f1", text: "later", images: [] }];
    const r = rig(() => ok({ stopped: true, back, followUps: follow }));
    r.ports.queue.steer(CHAT, { id: "s1", text: "one", images: [shot] });
    await stop(r.ports, CHAT);
    assert.ok(r.log.includes("back s1"));
    assert.deepEqual(
      r.given[0].map((m) => [m.id, m.images.length]),
      [
        ["s1", 1], // the server sent none: the tab's own card had the image
        ["f1", 0],
      ],
    );
    assert.deepEqual(r.queue().steer, []);
  }
  // a stop the server refuses gives nothing back
  {
    const r = rig(() => refused("nothing runs"));
    r.ports.queue.steer(CHAT, msg("s1"));
    await stop(r.ports, CHAT);
    assert.equal(r.given.length, 0);
    assert.equal(r.queue().steer.length, 1);
    assert.equal(r.log.at(-1), "note nothing runs");
  }
  // alt up takes the last follow up whole out of the servers queue
  {
    const r = rig(() => ok({ item: { id: "f1", text: "later", images: [] } }));
    r.ports.queue.now = () => ({
      follow: [{ id: "f1", text: "later", images: 0 }],
      steer: [],
      paused: null,
    });
    await dequeue(r.ports, CHAT);
    assert.deepEqual(r.posts, [{ url: "/api/queue/take", body: { chat: CHAT, id: "f1" } }]);
    assert.deepEqual(r.given, [[msg("f1", "later")]]);
  }
  // edges: a follow-up that left the queue already gives nothing, a take the server refuses says why, nothing queued posts nothing
  const gone = rig(() => ok({ item: null }));
  gone.ports.queue.now = () => ({
    follow: [{ id: "f1", text: "later", images: 0 }],
    steer: [],
    paused: null,
  });
  await dequeue(gone.ports, CHAT);
  assert.deepEqual(gone.given, []);
  const refusedTake = rig(() => refused("not logged in"));
  assert.equal(await takeCard(refusedTake.ports, CHAT, "f1"), null);
  assert.equal(refusedTake.log.at(-1), "note not logged in");
  const idle = rig(() => ok({}));
  await dequeue(idle.ports, CHAT);
  assert.deepEqual(idle.posts, []);
  // send next: the server's word is only told when it refuses
  const next = rig(() => ok({}));
  await sendNext(next.ports, CHAT);
  assert.deepEqual(next.posts, [{ url: "/api/queue/next", body: { chat: CHAT } }]);
  assert.deepEqual(next.log, ["post /api/queue/next"]);
  const nope = rig(() => refused("nothing waits"));
  await sendNext(nope.ports, CHAT);
  assert.equal(nope.log.at(-1), "note nothing waits");
  // stop with nothing queued gives nothing back but still marks no one
  const quiet = rig(() => ok({ stopped: true, back: [], followUps: [] }));
  await stop(quiet.ports, CHAT);
  assert.deepEqual(quiet.given, [[]]);
  assert.ok(quiet.log.includes("back "));
});
