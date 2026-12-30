import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { IT_DEPARTMENT } from "../src/agents/roster.ts";
import { FakeBrain } from "../src/brains/brain.ts";
import { FollowUpQueue, type QueueItem } from "../src/chat/follow_up_queue.ts";
import type { BrainResult } from "../src/core/domain.ts";
import { type BrainRequest, newBrainResult } from "../src/core/domain.ts";
import type { ChannelMessage, QueueView } from "../src/core/wire.ts";
import type { Project } from "../src/server/project.ts";
import { Latch, sleep, untilAborted } from "../src/std/aio.ts";
import { personalApp, startServer, temporaryFolder } from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";
import { CHAT } from "./support/writer.ts";

const ROUTE: Readonly<Record<string, string | boolean>> = {
  department: IT_DEPARTMENT,
  model: "sonnet",
  effort: "low",
  flow: "none",
  feature_id: "",
  approved: false,
  reason: "",
};
const PNG = { mediaType: "image/png" as const, data: Buffer.from("png bytes").toString("base64") };

const item = (id: string, over: Partial<QueueItem> = {}): QueueItem => ({
  id,
  text: id,
  images: [],
  model: null,
  effort: null,
  ...over,
});

interface Unit {
  readonly queue: FollowUpQueue;
  readonly state: { busy: boolean; sent: string[]; changed: number };
  readonly file: string;
}

function unit(file = path.join(temporaryFolder(), "queue.json")): Unit {
  const state = { busy: false, sent: [] as string[], changed: 0 };
  const queue = new FollowUpQueue(file, {
    busy: (): boolean => state.busy,
    send: (_chat: string, card: QueueItem): void => void state.sent.push(card.id),
    changed: (): void => void state.changed++,
  });
  return { queue, state, file };
}

class Dev extends FakeBrain {
  began = new Latch();
  release = Promise.withResolvers<void>();
  hang = new Map<string, PromiseWithResolvers<void>>();
  turns: string[] = [];

  override async run(
    request: BrainRequest,
    _trace?: unknown,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    if (!request.claudeCode)
      return newBrainResult({ sessionId: "s-r", text: "", structured: ROUTE });
    this.requests.push(request);
    this.turns.push(request.instruction);
    if (request.instruction === "work") {
      this.began.set();
      await untilAborted(this.release.promise, signal);
    }
    await untilAborted(this.hang.get(request.instruction)?.promise ?? Promise.resolve(), signal);
    if (request.instruction === "boom") throw new Error("provider down");
    return newBrainResult({ sessionId: "s-dev", text: "ok" });
  }
}

async function listen(url: string): Promise<{ seen: ChannelMessage[]; close: () => void }> {
  const res = await fetch(`${url}/api/stream`);
  const reader = (res.body as ReadableStream<Uint8Array>).getReader();
  const seen: ChannelMessage[] = [];
  const decoder = new TextDecoder();
  let buf = "";
  void (async () => {
    for (;;) {
      const { value, done } = await reader.read().catch(() => ({ value: undefined, done: true }));
      if (done || !value) return;
      buf += decoder.decode(value, { stream: true });
      for (let i = buf.indexOf("\r\n\r\n"); i >= 0; i = buf.indexOf("\r\n\r\n")) {
        const data = /^data: (.*)$/m.exec(buf.slice(0, i));
        buf = buf.slice(i + 4);
        if (data) seen.push(JSON.parse(data[1]) as ChannelMessage);
      }
    }
  })();
  return { seen, close: (): void => void reader.cancel().catch((): void => {}) };
}

type QueueMsg = Extract<ChannelMessage, { type: "queue" }>;
const queuesOf = (seen: ChannelMessage[]): QueueMsg[] =>
  seen.filter((m): m is QueueMsg => m.type === "queue");

async function until(ok: () => boolean, what: string): Promise<void> {
  for (let i = 0; i < 500 && !ok(); i++) await sleep(10);
  assert.ok(ok(), `timed out: ${what}`);
}

function endOf(project: Project): Promise<ChannelMessage> {
  const messages = project.channels.subscribe();
  return (async () => {
    for (;;) {
      const message = await messages.get();
      if (message.type === "turn" && !message.running) return message;
    }
  })();
}

interface QueueServer {
  readonly brain: Dev;
  readonly dir: string;
  queues(): Promise<Record<string, QueueView>>;
  readonly project: Project;
  readonly server: Awaited<ReturnType<typeof startServer>>;
  post(route: string, body: unknown): Promise<Response>;
  send(body: Record<string, unknown>): Promise<Response>;
  humans(): Promise<Extract<ChannelMessage, { type: "human" }>[]>;
  idle(): Promise<void>;
}

async function env(dir: string = temporaryFolder(), brain: Dev = new Dev()): Promise<QueueServer> {
  const { app, project } = personalApp(dir, brain);
  const server = await startServer(app);
  const post = (route: string, body: unknown): Promise<Response> =>
    fetch(server.url + route, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const send = (body: Record<string, unknown>): Promise<Response> =>
    post("/api/lobby", { chat: CHAT, ...body });
  const queues = async (): Promise<Record<string, QueueView>> =>
    (await (await fetch(`${server.url}/api/queues`)).json()) as Record<string, QueueView>;
  const humans = async (): Promise<Extract<ChannelMessage, { type: "human" }>[]> => {
    const log = (await (
      await fetch(`${server.url}/api/log?channel=${CHAT}`)
    ).json()) as ChannelMessage[];
    return log.filter((m) => m.type === "human") as Extract<ChannelMessage, { type: "human" }>[];
  };
  return {
    brain,
    project,
    server,
    post,
    send,
    queues,
    humans,
    idle: (): Promise<void> => project.orch.waitIdle(),
    dir,
  };
}

test("test_the_queue_sends_one_card_for_each_good_end_pauses_on_stop_or_fail_and_survives_a_restart", () => {
  {
    freshHome();
    const { queue, state } = unit();
    state.busy = true;
    queue.add("c", item("a"));
    queue.add("c", item("b"));
    assert.deepEqual(state.sent, []);
    assert.deepEqual(
      queue.view("c").cards.map((f) => f.id),
      ["a", "b"],
    );
    state.busy = false;
    queue.add("c", item("now"));
    assert.deepEqual(state.sent, ["now"], "the chat is idle: it is no follow-up");
    assert.equal(queue.view("c").cards.length, 2);
  }
  {
    freshHome();
    const { queue, state } = unit();
    state.busy = true;
    for (const id of ["a", "b", "c"]) queue.add("c", item(id));
    queue.ended("c", "done");
    assert.deepEqual(state.sent, ["a"]);
    queue.ended("c", "done");
    assert.deepEqual(state.sent, ["a", "b"]);
    queue.ended("c", "done");
    queue.ended("c", "done");
    assert.deepEqual(state.sent, ["a", "b", "c"]);
    assert.deepEqual(queue.all(), {});
  }
  for (const how of ["stopped", "failed"] as const) {
    const { queue, state } = unit();
    queue.ended("c", how);
    assert.equal(queue.view("c").paused, null);
    state.busy = true;
    queue.add("c", item("a"));
    queue.ended("c", how);
    assert.equal(queue.view("c").paused, how);
    queue.ended("c", "done");
    assert.deepEqual(state.sent, []);
    assert.equal(queue.take("c", "a")?.id, "a");
    assert.equal(queue.view("c").paused, null, "the last card left: nothing to wait for");
  }
  {
    freshHome();
    const { queue, state } = unit();
    state.busy = true;
    queue.add("c", item("a"));
    queue.add("c", item("b"));
    queue.ended("c", "stopped");
    state.busy = true;
    queue.next("c");
    assert.deepEqual(state.sent, [], "never told into the running turn");
    assert.equal(queue.view("c").paused, null);
    queue.ended("c", "done");
    assert.deepEqual(state.sent, ["a"], "it goes when that turn ends");
    queue.ended("c", "stopped");
    state.busy = false;
    queue.next("c");
    assert.deepEqual(state.sent, ["a", "b"]);
    queue.next("c");
    assert.deepEqual(state.sent, ["a", "b"]);
  }
  {
    freshHome();
    const { queue, state } = unit();
    state.busy = true;
    const whole = item("a", { text: "hi", images: [PNG], model: "opus", effort: "high" });
    queue.add("c", whole);
    queue.add("c", item("b"));
    assert.deepEqual(queue.take("c", "a"), whole);
    assert.equal(queue.take("c", "a"), null);
    assert.equal(queue.take("other", "a"), null);
    assert.deepEqual(
      queue.view("c").cards.map((f) => f.id),
      ["b"],
    );
  }
  {
    freshHome();
    const { queue, state } = unit();
    state.busy = true;
    queue.add("c", item("a", { images: [PNG] }));
    queue.add("c", item("b"));
    queue.ended("c", "stopped");
    const all = queue.drain("c");
    assert.deepEqual(
      all.map((i) => [i.id, i.images.length]),
      [
        ["a", 1],
        ["b", 0],
      ],
    );
    assert.deepEqual(queue.view("c"), { cards: [], paused: null });
    assert.deepEqual(queue.drain("c"), []);
  }
  {
    freshHome();
    const { queue, state, file } = unit();
    state.busy = true;
    queue.add("c", item("a", { images: [PNG], model: "opus" }));
    queue.add("gone", item("x"));
    queue.take("gone", "x");
    assert.deepEqual(Object.keys(JSON.parse(readFileSync(file, "utf-8"))), ["c"]);
    const again = unit(file);
    assert.deepEqual(again.queue.all(), {
      c: { cards: [{ id: "a", text: "a", images: 1 }], paused: "restart" },
    });
    assert.deepEqual(again.queue.take("c", "a"), item("a", { images: [PNG], model: "opus" }));
    assert.deepEqual(again.state.sent, [], "loading sends nothing");
    const held = unit();
    held.state.busy = true;
    held.queue.add("c", item("a"));
    const third = unit(held.file);
    assert.equal(third.queue.view("c").paused, "restart");
    third.queue.add("c", item("b"));
    assert.deepEqual(third.state.sent, ["b"]);
    assert.equal(third.queue.view("c").paused, null);
    assert.equal(
      third.queue.view("c").cards.length,
      1,
      "the card from before is still waiting its turn",
    );
  }
});

test("test_the_server_keeps_one_queue_for_every_client_sends_one_card_for_each_end_and_gives_cards_back", async () => {
  {
    freshHome();
    const dev = new Dev();
    dev.hang.set("one", Promise.withResolvers<void>());
    const { brain, server, send, queues, humans, idle } = await env(temporaryFolder(), dev);
    const firstTab = await listen(server.url);
    const secondTab = await listen(server.url);
    try {
      await send({ text: "work" });
      await brain.began.wait();
      assert.equal((await send({ text: "one", kind: "follow_up", id: "f1" })).status, 200);
      assert.equal(
        (await send({ text: "two", kind: "follow_up", id: "f2", images: [PNG] })).status,
        200,
      );
      await until(
        () => queuesOf(firstTab.seen).length === 2 && queuesOf(secondTab.seen).length === 2,
        "both clients heard it",
      );
      const last = (seen: ChannelMessage[]): QueueMsg | undefined => queuesOf(seen).at(-1);
      const cards = [
        { id: "f1", text: "one", images: 0 },
        { id: "f2", text: "two", images: 1 },
      ];
      assert.deepEqual(last(firstTab.seen)?.cards, cards);
      assert.deepEqual(last(secondTab.seen), last(firstTab.seen));
      assert.equal(last(firstTab.seen)?.channel, CHAT);
      assert.deepEqual(
        await queues(),
        { [CHAT]: { cards, paused: null } },
        "a tab that loads now sees it too",
      );

      brain.release.resolve();
      await until(() => brain.turns.includes("one"), "the server sent the first card");
      assert.deepEqual(
        brain.turns,
        ["work", "one"],
        'no sleep: "two" can only start when "one" ends, and "one" waits for its release below one card for the end; "two" waits for "one"',
      );
      assert.deepEqual(
        (await queues())[CHAT].cards.map((f) => f.id),
        ["f2"],
      );
      const turnEnd = firstTab.seen.findIndex(
        (m) => m.type === "turn" && !m.running && m.ended === "done",
      );
      const sent = firstTab.seen.findIndex(
        (m, i) => i > turnEnd && m.type === "queue" && m.cards.length === 1,
      );
      assert.ok(turnEnd >= 0 && sent > turnEnd);
      const line = (await humans()).find((m) => m.text === "one");
      assert.equal(line?.client, "f1");
      assert.equal(line?.told, undefined);

      dev.hang.get("one")?.resolve();
      await idle();
      assert.deepEqual(brain.turns, ["work", "one", "two"]);
      assert.deepEqual(await queues(), {});
      assert.deepEqual(brain.requests.at(-1)?.images, [PNG], "the images went with the card");
      assert.equal(last(firstTab.seen)?.cards.length, 0);
    } finally {
      firstTab.close();
      secondTab.close();
      await server.close();
    }
  }
  {
    freshHome();
    const { brain, project, server, send, post, queues, idle } = await env();
    try {
      await send({ text: "work" });
      await brain.began.wait();
      await send({ text: "later", kind: "follow_up", id: "f1" });
      const ended = endOf(project);
      project.lobby.stop(CHAT);
      await idle();
      await ended;
      assert.deepEqual(brain.turns, ["work"], "nothing sent on");
      assert.deepEqual(await queues(), {
        [CHAT]: { cards: [{ id: "f1", text: "later", images: 0 }], paused: "stopped" },
      });
      assert.equal((await post("/api/queue/next", { chat: CHAT })).status, 200);
      await idle();
      assert.deepEqual(brain.turns, ["work", "later"]);
      assert.deepEqual(await queues(), {});
    } finally {
      await server.close();
    }
  }
  {
    freshHome();
    const dev = new Dev();
    const boom = Promise.withResolvers<void>();
    dev.hang.set("boom", boom);
    const { brain, server, send, queues, idle } = await env(temporaryFolder(), dev);
    try {
      await send({ text: "boom" });
      await until(() => brain.turns.includes("boom"), "the failing turn began");
      await send({ text: "later", kind: "follow_up", id: "f1" });
      boom.resolve();
      await idle();
      assert.equal((await queues())[CHAT].paused, "failed");
      assert.deepEqual(brain.turns, ["boom"]);
      await send({ text: "hello" });
      await idle();
      assert.deepEqual(brain.turns, ["boom", "hello", "later"]);
      assert.deepEqual(await queues(), {});
    } finally {
      await server.close();
    }
  }
  {
    freshHome();
    const { brain, project, server, send, post, queues, idle } = await env();
    try {
      await send({ text: "work" });
      await brain.began.wait();
      await send({ text: "later", kind: "follow_up", id: "f1", images: [PNG] });
      await send({ text: "after", kind: "follow_up", id: "f2" });
      const ended = endOf(project);
      const stopped = await (await post("/api/lobby/stop", { chat: CHAT })).json();
      assert.deepEqual(stopped, {
        stopped: true,
        back: [],
        followUps: [
          { id: "f1", text: "later", images: [PNG] },
          { id: "f2", text: "after", images: [] },
        ],
      });
      await idle();
      await ended;
      assert.deepEqual(brain.turns, ["work"]);
      assert.deepEqual(await queues(), {}, "the end found no queue: nothing paused");
    } finally {
      await server.close();
    }
  }
  {
    freshHome();
    const { brain, server, send, post, queues } = await env();
    try {
      await send({ text: "work" });
      await brain.began.wait();
      await send({ text: "later", kind: "follow_up", id: "f1", images: [PNG] });
      await send({ text: "after", kind: "follow_up", id: "f2" });
      assert.deepEqual(await (await post("/api/queue/take", { chat: CHAT, id: "f1" })).json(), {
        item: { id: "f1", text: "later", images: [PNG] },
      });
      assert.deepEqual(await (await post("/api/queue/take", { chat: CHAT, id: "f1" })).json(), {
        item: null,
      });
      assert.deepEqual(
        (await queues())[CHAT].cards.map((f) => f.id),
        ["f2"],
      );
    } finally {
      brain.release.resolve();
      await server.close();
    }
  }
  {
    freshHome();
    const dir = temporaryFolder();
    const first = await env(dir);
    try {
      await first.send({ text: "work" });
      await first.brain.began.wait();
      await first.send({ text: "later", kind: "follow_up", id: "f1", images: [PNG] });
      const second = await env(dir);
      try {
        assert.deepEqual(await second.queues(), {
          [CHAT]: { cards: [{ id: "f1", text: "later", images: 1 }], paused: "restart" },
        });
        assert.deepEqual(second.brain.turns, [], "loading sends nothing");
        const taken = await (await second.post("/api/queue/take", { chat: CHAT, id: "f1" })).json();
        assert.deepEqual(taken, { item: { id: "f1", text: "later", images: [PNG] } });
      } finally {
        await second.server.close();
      }
    } finally {
      first.brain.release.resolve();
      await first.idle();
      await first.server.close();
    }
  }
});
