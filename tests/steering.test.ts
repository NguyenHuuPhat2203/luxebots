import assert from "node:assert/strict";
import { test } from "node:test";
import { IT_DEPARTMENT } from "../src/agents/roster.ts";
import { FakeBrain } from "../src/brains/brain.ts";
import type { BrainResult } from "../src/core/domain.ts";
import {
  type BrainRequest,
  INSTRUCTION_READ,
  newBrainResult,
  type Steer,
} from "../src/core/domain.ts";
import type { ChannelMessage } from "../src/core/wire.ts";
import type { Project } from "../src/server/project.ts";
import { lobbySlips } from "../src/server/slips.ts";
import { Latch, untilAborted } from "../src/std/aio.ts";
import { personalApp, startServer, temporaryFolder } from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";
import { CHAT } from "./support/writer.ts";

const ROUTE: Readonly<Record<string, string | boolean>> = {
  department: IT_DEPARTMENT,
  model: "sonnet",
  effort: "low",
  flow: "none",
  featureId: "",
  approved: false,
  reason: "",
};

const PNG = { mediaType: "image/png", data: Buffer.from("png bytes").toString("base64") };

class Listener extends FakeBrain {
  began = new Latch();
  firstRead = new Latch();
  release = Promise.withResolvers<void>();
  readFirst = false;
  reads = 0;
  heard: Steer[] = [];
  turns: string[] = [];
  command: string | null = null;
  answer = Promise.withResolvers<string | null>();
  beforeEnd: (() => void) | null = null;
  hangOn: string | null = null;
  hung = new Latch();
  readInstruction = false;
  failOn: string | null = null;

  private async read(request: BrainRequest, signal?: AbortSignal): Promise<void> {
    const steer = await request.live.steers?.(signal);
    if (!steer) return;
    this.heard.push(steer);
    request.live.onDelivered?.(steer.id);
  }

  override async run(
    request: BrainRequest,
    _trace?: unknown,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    if (!request.claudeCode)
      return newBrainResult({ sessionId: "s-r", text: "", structured: ROUTE });
    this.requests.push(request);
    this.turns.push(request.instruction);
    if (request.instruction === this.failOn) throw new Error("provider down");
    if (request.instruction === this.hangOn) {
      if (this.readInstruction) request.live.onDelivered?.(INSTRUCTION_READ);
      this.hung.set();
      await untilAborted(new Promise<never>(() => {}), signal);
    }
    if (request.instruction !== "work") return newBrainResult({ sessionId: "s-dev", text: "ok" });
    if (this.command !== null) {
      const call = request.access.canUseTool?.(
        "Bash",
        { command: this.command },
        signal as AbortSignal,
      );
      this.began.set();
      this.answer.resolve((await call) ?? null);
    } else {
      this.began.set();
    }
    if (this.readFirst) {
      await this.read(request, signal);
      this.firstRead.set();
    }
    await untilAborted(this.release.promise, signal);
    for (let count = 0; count < this.reads; count++) await this.read(request, signal);
    this.beforeEnd?.();
    return newBrainResult({ sessionId: "s-dev", text: "done" });
  }
}

interface SteeringServer {
  readonly brain: Listener;
  live(type: ChannelMessage["type"]): Promise<ChannelMessage[]>;
  readonly project: Project;
  readonly server: Awaited<ReturnType<typeof startServer>>;
  post(route: string, body: unknown): Promise<Response>;
  send(body: Record<string, unknown>): Promise<Response>;
  humans(): Promise<Extract<ChannelMessage, { type: "human" }>[]>;
  idle(): Promise<void>;
}

async function env(): Promise<SteeringServer> {
  const brain = new Listener();
  const { app, project } = personalApp(temporaryFolder(), brain);
  const server = await startServer(app);
  const post = (route: string, body: unknown): Promise<Response> =>
    fetch(server.url + route, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const send = (body: Record<string, unknown>): Promise<Response> =>
    post("/api/lobby", { chat: CHAT, ...body });
  const humans = async (): Promise<Extract<ChannelMessage, { type: "human" }>[]> => {
    const got = await fetch(`${server.url}/api/log?channel=${CHAT}`);
    const log = (await got.json()) as ChannelMessage[];
    return log.filter((m) => m.type === "human") as Extract<ChannelMessage, { type: "human" }>[];
  };
  const messages = project.channels.subscribe();
  const live = async (type: ChannelMessage["type"]): Promise<ChannelMessage[]> => {
    const out: ChannelMessage[] = [];
    while (messages.size > 0) out.push(await messages.get());
    return out.filter((m) => m.type === type);
  };
  return {
    brain,
    project,
    server,
    post,
    send,
    humans,
    live,
    idle: (): Promise<void> => project.orch.waitIdle(),
  };
}

test("test_a_follow_up_or_a_steer_is_a_new_turn_or_goes_into_the_running_one_and_is_delivered_when_read", async () => {
  {
    freshHome();
    const { brain, server, send, humans, idle } = await env();
    try {
      await send({ text: "work" });
      await brain.began.wait();
      assert.equal((await send({ text: "then this", kind: "follow_up", id: "f1" })).status, 200);
      assert.equal((await send({ text: "x", kind: "later" })).status, 400);
      brain.release.resolve();
      await idle();
      assert.deepEqual(brain.turns, ["work", "then this"], "its own turn");
      assert.deepEqual(brain.heard, [], "not told to the first");
      const line = (await humans()).find((m) => m.text === "then this");
      assert.equal(line?.told, undefined, "the log does not say it was read by the running turn");
      assert.equal(line?.client, "f1");
    } finally {
      await server.close();
    }
  }
  {
    freshHome();
    const { brain, server, send, humans, live, idle } = await env();
    try {
      brain.reads = 1;
      await send({ text: "work" });
      await brain.began.wait();
      await send({ text: "also this", id: "s1", images: [PNG] });
      brain.release.resolve();
      await idle();
      assert.deepEqual(brain.turns, ["work"], "no turn of its own");
      assert.deepEqual(brain.heard, [{ id: "s1", text: "also this", images: [PNG] }]);
      const line = (await humans()).find((m) => m.text === "also this");
      assert.equal(line?.told, true);
      assert.equal(line?.client, "s1");
      assert.deepEqual(await live("delivered"), [
        { type: "delivered", channel: CHAT, client: "s1" },
      ]);
    } finally {
      await server.close();
    }
  }
  {
    freshHome();
    const { brain, server, send, live, idle } = await env();
    try {
      await send({ text: "start here", kind: "steer", id: "s9" });
      await idle();
      assert.deepEqual(brain.turns, ["start here"]);
      assert.deepEqual(await live("delivered"), [], "nothing was told to a running turn");
    } finally {
      await server.close();
    }
  }
  {
    freshHome();
    const { brain, project, server, send, humans, idle } = await env();
    try {
      brain.reads = 1;
      await send({ text: "work" });
      await brain.began.wait();
      assert.deepEqual(await (await send({ text: "/steer be careful" })).json(), { ok: true });
      brain.release.resolve();
      await idle();
      assert.deepEqual(brain.turns, ["work"]);
      assert.deepEqual(
        brain.heard.map((f) => f.text),
        ["be careful"],
      );
      assert.equal(
        (await humans()).some((m) => m.text === "be careful" && m.told),
        true,
      );
      await send({ text: "/steer go on from here" });
      await idle();
      assert.deepEqual(brain.turns, ["work", "go on from here"]);
      const out: string[] = [];
      const say = async (line: string): Promise<void> => void out.push(line);
      await project.commands.run("/steer", { chat: CHAT, kit: null, admin: true, via: "web", say });
      assert.match(out.join(), /^\/steer <text>/);
    } finally {
      await server.close();
    }
  }
  {
    freshHome();
    const brain = new Listener();
    const { app, project } = personalApp(temporaryFolder(), brain);
    project.settings.setApproval("exec");
    brain.command = "npm test";
    brain.reads = 1;
    const server = await startServer(app);
    try {
      const say = (body: Record<string, unknown>): Promise<Response> =>
        fetch(`${server.url}/api/lobby`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ chat: CHAT, ...body }),
        });
      const waiting = (): number =>
        lobbySlips(project).filter((slip) => slip.kind === "tool").length;
      await say({ text: "work" });
      await brain.began.wait();
      assert.equal(waiting(), 1);
      await say({ text: "after this", kind: "follow_up" });
      assert.equal(waiting(), 1, "it waits for the turn: the call is still the human's to answer");
      await say({ text: "look", id: "s1", images: [PNG] });
      assert.equal(await brain.answer.promise, "the human sent a message instead: look");
      assert.equal(waiting(), 0);
      brain.release.resolve();
      await project.orch.waitIdle();
      assert.deepEqual(brain.turns, ["work", "after this"], 'the follow-up ran after "work" ended');
      assert.deepEqual(
        brain.heard.map((f) => f.text),
        ["look"],
      );
    } finally {
      await server.close();
    }
  }
});

test("test_withdraw_and_stop_give_back_the_steers_the_developer_was_not_told_it_had_read", async () => {
  {
    freshHome();
    const { brain, server, send, post, idle } = await env();
    try {
      await send({ text: "work" });
      await brain.began.wait();
      await send({ text: "never mind", id: "s2" });
      assert.deepEqual(await (await post("/api/lobby/withdraw", { chat: CHAT, id: "s2" })).json(), {
        removed: true,
      });
      assert.deepEqual(
        await (await post("/api/lobby/withdraw", { chat: CHAT, id: "s2" })).json(),
        {
          removed: false,
        },
        "gone already",
      );
      brain.release.resolve();
      await idle();
      assert.deepEqual(brain.turns, ["work"], "not read, and not a turn of its own either");
      assert.deepEqual(brain.heard, []);
    } finally {
      await server.close();
    }
  }
  {
    freshHome();
    const { brain, server, send, post, idle } = await env();
    try {
      brain.readFirst = true;
      await send({ text: "work" });
      await brain.began.wait();
      await send({ text: "first", id: "a" });
      await brain.firstRead.wait();
      await send({ text: "second", id: "b", images: [PNG] });
      await send({ text: "third", id: "c" });
      assert.deepEqual(await (await post("/api/lobby/stop", { chat: CHAT })).json(), {
        stopped: true,
        back: [
          { id: "b", text: "second", images: [PNG] },
          { id: "c", text: "third", images: [] },
        ],
        followUps: [],
      });
      await idle();
      assert.deepEqual(brain.turns, ["work"], "given back, not run as a turn of their own");
      assert.deepEqual(
        brain.heard.map((f) => f.id),
        ["a"],
      );
      assert.deepEqual(await (await post("/api/lobby/stop", { chat: CHAT })).json(), {
        stopped: false,
        back: [],
        followUps: [],
      });
    } finally {
      await server.close();
    }
  }
  {
    freshHome();
    const { brain, project, server, send, post, live, idle } = await env();
    try {
      brain.hangOn = "late";
      brain.beforeEnd = (): void => void project.steering.tell(CHAT, "late", { id: "late" });
      brain.release.resolve();
      await send({ text: "work" });
      await brain.hung.wait();
      assert.deepEqual(await live("delivered"), [], "so it is not said read");
      assert.deepEqual(await (await post("/api/lobby/stop", { chat: CHAT })).json(), {
        stopped: true,
        back: [{ id: "late", text: "late", images: [] }],
        followUps: [],
      });
      await idle();
      assert.deepEqual(await live("delivered"), []);
      assert.deepEqual(brain.turns, ["work", "late"]);
    } finally {
      await server.close();
    }
  }
  {
    freshHome();
    const { brain, project, server, send, post, live, idle } = await env();
    try {
      brain.hangOn = "late";
      brain.readInstruction = true;
      brain.beforeEnd = (): void => void project.steering.tell(CHAT, "late", { id: "late" });
      brain.release.resolve();
      await send({ text: "work" });
      await brain.hung.wait();
      assert.deepEqual(
        await live("delivered"),
        [{ type: "delivered", channel: CHAT, client: "late" }],
        "said at the first answer, not when the run ends",
      );
      assert.deepEqual(await (await post("/api/lobby/stop", { chat: CHAT })).json(), {
        stopped: true,
        back: [],
        followUps: [],
      });
      await idle();
      assert.deepEqual(await live("delivered"), [], "and not said twice");
    } finally {
      await server.close();
    }
  }
});

test("test_a_steer_at_the_turns_end_is_one_more_turn_and_carried_steers_keep_their_order_and_are_reported", async () => {
  {
    freshHome();
    const { brain, project, server, send, live, idle } = await env();
    try {
      brain.beforeEnd = (): void => void project.steering.tell(CHAT, "late", { id: "late" });
      brain.release.resolve();
      await send({ text: "work" });
      await idle();
      assert.deepEqual(brain.turns, ["work", "late"], "one extra turn, not two, not none");
      assert.deepEqual(brain.heard, [], "the first run never read it");
      assert.deepEqual(await live("delivered"), [
        { type: "delivered", channel: CHAT, client: "late" },
      ]);
    } finally {
      await server.close();
    }
  }
  {
    freshHome();
    const { brain, project, server, send, live, idle } = await env();
    try {
      brain.failOn = "late";
      brain.beforeEnd = (): void => void project.steering.tell(CHAT, "late", { id: "late" });
      brain.release.resolve();
      await send({ text: "work" });
      await idle();
      assert.deepEqual(brain.turns, ["work", "late"], "it ran, once");
      assert.deepEqual(
        await live("delivered"),
        [{ type: "delivered", channel: CHAT, client: "late" }],
        "neither left waiting nor given back",
      );
    } finally {
      await server.close();
    }
  }
  {
    freshHome();
    const { brain, server, send, live, idle } = await env();
    try {
      brain.reads = 2;
      await send({ text: "work" });
      await brain.began.wait();
      await send({ text: "one", id: "1" });
      await send({ text: "two", id: "2" });
      brain.release.resolve();
      await idle();
      assert.deepEqual(
        brain.heard.map((f) => f.text),
        ["one", "two"],
      );
      assert.deepEqual(await live("delivered"), [
        { type: "delivered", channel: CHAT, client: "1" },
        { type: "delivered", channel: CHAT, client: "2" },
      ]);
      brain.reads = 0;
      brain.turns = [];
      brain.release = Promise.withResolvers<void>();
      brain.began = new Latch();
      await send({ text: "work" });
      await brain.began.wait();
      await send({ text: "three", id: "3" });
      await send({ text: "four", id: "4" });
      brain.release.resolve();
      await idle();
      assert.deepEqual(brain.turns, ["work", "three\n\nfour"]);
      assert.deepEqual(await live("delivered"), [
        { type: "delivered", channel: CHAT, client: "3" },
        { type: "delivered", channel: CHAT, client: "4" },
      ]);
    } finally {
      await server.close();
    }
  }
});
