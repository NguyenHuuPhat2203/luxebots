import assert from "node:assert/strict";
import test from "node:test";
import type { QueuedMsg } from "../../src/core/wire.ts";
import type { Called } from "../../web/src/api.ts";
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
} from "../../web/src/dock.ts";
import {
  deliver,
  dequeue,
  followUp,
  type Ports,
  sendDraft,
  stop,
  takeBack,
} from "../../web/src/sending.ts";

const CHAT = "web:c1";
const msg = (id: string, text = id): Queued => ({ id, text, images: [] });
const ok = <T>(body: T): Called<T> => ({ ok: true, body });
const refused = (error: string): Called<never> => ({ ok: false, error, status: 400 });

/** Ports over a real queue (the pure functions of dock.ts), and a log of what the protocol did, in order. */
function rig(answer: (url: string) => Called<unknown> | Promise<Called<unknown>>) {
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

test("test_a_line_that_is_no_command_begins_a_turn_and_a_refusal_takes_it_back", async () => {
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
});

test("test_a_withdraw_waits_for_the_steers_own_request_to_land", async () => {
  const landing = Promise.withResolvers<Called<unknown>>();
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
});

test("test_a_refused_steer_is_not_withdrawn_again", async () => {
  const r = rig((url) => (url === "/api/lobby" ? refused("image too big") : ok({ removed: true })));
  sendDraft(r.ports, CHAT, { text: "x", images: [] }, true);
  await takeBack(r.ports, CHAT, msg("id1", "x"));
  assert.equal(
    r.posts.some((p) => p.url === "/api/lobby/withdraw"),
    false,
  );
  assert.deepEqual(r.queue().steer, []); // the refusal dropped the card
  assert.equal(r.given.length, 1); // the text came back once, from the refusal
});

test("test_a_second_press_while_the_withdraw_is_on_its_way_does_nothing", async () => {
  const answering = Promise.withResolvers<Called<unknown>>();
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
});

test("test_a_withdraw_that_got_no_answer_can_be_tried_again", async () => {
  const r = rig(() => refused("The server did not answer."));
  r.ports.queue.steer(CHAT, msg("s1"));
  await takeBack(r.ports, CHAT, msg("s1"));
  assert.equal(r.queue().steer[0].taking, false);
  assert.equal(r.log.at(-1), "note The server did not answer.");
});

test("test_stop_gives_back_the_steers_with_their_images_and_every_follow_up", async () => {
  const shot = { media_type: "image/png", data: "AAA", name: "a.png" };
  const back: QueuedMsg[] = [{ id: "s1", text: "one", images: [] }];
  const follow: QueuedMsg[] = [{ id: "f1", text: "later", images: [] }];
  const r = rig(() => ok({ stopped: true, back, follow_ups: follow }));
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
});

test("test_a_stop_the_server_refuses_gives_nothing_back", async () => {
  const r = rig(() => refused("nothing runs"));
  r.ports.queue.steer(CHAT, msg("s1"));
  await stop(r.ports, CHAT);
  assert.equal(r.given.length, 0);
  assert.equal(r.queue().steer.length, 1);
  assert.equal(r.log.at(-1), "note nothing runs");
});

test("test_alt_up_takes_the_last_follow_up_whole_out_of_the_servers_queue", async () => {
  const r = rig(() => ok({ item: { id: "f1", text: "later", images: [] } }));
  r.ports.queue.now = () => ({
    follow: [{ id: "f1", text: "later", images: 0 }],
    steer: [],
    paused: null,
  });
  await dequeue(r.ports, CHAT);
  assert.deepEqual(r.posts, [{ url: "/api/queue/take", body: { chat: CHAT, id: "f1" } }]);
  assert.deepEqual(r.given, [[msg("f1", "later")]]);
});

test("test_a_follow_up_the_server_refuses_goes_back_to_the_composer", async () => {
  const r = rig(() => refused("not logged in"));
  followUp(r.ports, CHAT, { text: "after", images: [] }, true);
  await new Promise((res) => setImmediate(res));
  assert.deepEqual(r.given, [[msg("id1", "after")]]);
  assert.equal(r.posts[0].body.kind, "follow_up");
});

test("test_a_follow_up_with_no_turn_running_is_a_plain_send", () => {
  const r = rig(() => ok({}));
  followUp(r.ports, CHAT, { text: "now", images: [] }, false);
  assert.equal("kind" in r.posts[0].body, false);
  sendDraft(r.ports, CHAT, { text: "  ", images: [] }, false); // nothing to send
  assert.equal(r.posts.length, 1);
});
