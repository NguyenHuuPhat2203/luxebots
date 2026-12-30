/** Steering as omp does it, server side: a steer goes into the running turn, a follow-up waits for it, and the web UI hears when the developer has read a steer. */

import assert from "node:assert/strict";
import { test } from "node:test";
import { IT } from "../src/agents/roster.ts";
import { FakeBrain } from "../src/brains/brain.ts";
import {
  type BrainRequest,
  INSTRUCTION_READ,
  newBrainResult,
  type Steer,
} from "../src/core/domain.ts";
import type { ChannelMessage } from "../src/core/wire.ts";
import { lobbySlips } from "../src/server/slips.ts";
import { Latch, untilAborted } from "../src/std/aio.ts";
import { personalApp, startServer, tmpDir } from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";
import { CHAT } from "./support/writer.ts";

const ROUTE = {
  department: IT,
  model: "sonnet",
  effort: "low",
  flow: "none",
  featureId: "",
  approved: false,
  reason: "",
};

const PNG = { mediaType: "image/png", data: Buffer.from("png bytes").toString("base64") };

/**
 * The chat's developer as a script. Its turn "work" starts, then waits for `release` (or the
 * abort). `readFirst` makes it read one steer at once and tell it delivered, as Claude Code's
 * stream does when it consumes one. After the release it reads `reads` more (waiting for each)
 * and delivers them. Any other instruction is a quick turn.
 */
class Listener extends FakeBrain {
  began = new Latch();
  firstRead = new Latch();
  release = Promise.withResolvers<void>();
  readFirst = false;
  reads = 0;
  heard: Steer[] = [];
  /** the instruction of each developer turn, in order */
  turns: string[] = [];
  /** with it, the "work" turn asks to run this command first and ends when the answer is in */
  command: string | null = null;
  answer = Promise.withResolvers<string | null>();
  /** called just before the "work" turn ends: a steer typed at that moment */
  beforeEnd: (() => void) | null = null;
  /** the turn with this instruction never ends by itself; `hung` is set when it starts */
  hangOn: string | null = null;
  hung = new Latch();
  /** the hanging turn first says its instruction was read, as Claude Code's first frame does */
  readInstruction = false;
  /** the turn with this instruction fails before it answers */
  failOn: string | null = null;

  private async read(request: BrainRequest, signal?: AbortSignal): Promise<void> {
    const f = await request.steers?.(signal);
    if (!f) return;
    this.heard.push(f);
    request.onDelivered?.(f.id);
  }

  override async run(request: BrainRequest, _trace?: unknown, signal?: AbortSignal) {
    if (!request.claudeCode)
      return newBrainResult({ sessionId: "s-r", text: "", structured: ROUTE });
    this.requests.push(request);
    this.turns.push(request.instruction);
    if (request.instruction === this.failOn) throw new Error("provider down");
    if (request.instruction === this.hangOn) {
      if (this.readInstruction) request.onDelivered?.(INSTRUCTION_READ); // it has answered once
      this.hung.set();
      await untilAborted(new Promise<never>(() => {}), signal); // until Stop
    }
    if (request.instruction !== "work") return newBrainResult({ sessionId: "s-dev", text: "ok" });
    if (this.command !== null) {
      const call = request.canUseTool?.("Bash", { command: this.command }, signal as AbortSignal);
      this.began.set(); // the slip is up
      this.answer.resolve((await call) ?? null);
    } else {
      this.began.set();
    }
    if (this.readFirst) {
      await this.read(request, signal);
      this.firstRead.set();
    }
    await untilAborted(this.release.promise, signal);
    for (let n = 0; n < this.reads; n++) await this.read(request, signal);
    this.beforeEnd?.(); // as the developer is about to end its turn
    return newBrainResult({ sessionId: "s-dev", text: "done" });
  }
}

async function env() {
  const brain = new Listener();
  const { app, project } = personalApp(tmpDir(), brain);
  const server = await startServer(app);
  const post = (route: string, body: unknown) =>
    fetch(server.url + route, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    });
  const send = (body: Record<string, unknown>) => post("/api/lobby", { chat: CHAT, ...body });
  /** the human lines of the chat's log */
  const humans = async () => {
    const got = await fetch(`${server.url}/api/log?channel=${CHAT}`);
    const log = (await got.json()) as ChannelMessage[];
    return log.filter((m) => m.type === "human") as Extract<ChannelMessage, { type: "human" }>[];
  };
  /** what the channel said live since the last call */
  const q = project.channels.subscribe();
  const live = async (type: ChannelMessage["type"]): Promise<ChannelMessage[]> => {
    const out: ChannelMessage[] = [];
    while (q.size > 0) out.push(await q.get());
    return out.filter((m) => m.type === type);
  };
  return { brain, project, server, post, send, humans, live, idle: () => project.orch.waitIdle() };
}

test("test_a_follow_up_or_a_steer_is_a_new_turn_or_goes_into_the_running_one_and_is_delivered_when_read", async () => {
  {
    // a follow up is a new turn after the running one
    freshHome();
    const { brain, server, send, humans, idle } = await env();
    try {
      await send({ text: "work" });
      await brain.began.wait();
      assert.equal((await send({ text: "then this", kind: "follow_up", id: "f1" })).status, 200);
      assert.equal((await send({ text: "x", kind: "later" })).status, 400);
      brain.release.resolve();
      await idle();
      assert.deepEqual(brain.turns, ["work", "then this"]); // its own turn
      assert.deepEqual(brain.heard, []); // not told to the first
      const line = (await humans()).find((m) => m.text === "then this");
      assert.equal(line?.told, undefined); // the log does not say it was read by the running turn
      assert.equal(line?.client, "f1");
    } finally {
      await server.close();
    }
  }
  {
    // a steer with an image goes into the running turn and is delivered when read
    freshHome();
    const { brain, server, send, humans, live, idle } = await env();
    try {
      brain.reads = 1;
      await send({ text: "work" });
      await brain.began.wait();
      await send({ text: "also this", id: "s1", images: [PNG] }); // steer is the default kind
      brain.release.resolve();
      await idle();
      assert.deepEqual(brain.turns, ["work"]); // no turn of its own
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
    // a steer for a chat with no turn running starts one
    freshHome();
    const { brain, server, send, live, idle } = await env();
    try {
      await send({ text: "start here", kind: "steer", id: "s9" });
      await idle();
      assert.deepEqual(brain.turns, ["start here"]);
      assert.deepEqual(await live("delivered"), []); // nothing was told to a running turn
    } finally {
      await server.close();
    }
  }
  {
    // steer with text tells the running turn or else starts one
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
      await send({ text: "/steer go on from here" }); // nothing runs: a turn of its own
      await idle();
      assert.deepEqual(brain.turns, ["work", "go on from here"]);
      const out: string[] = [];
      const say = async (t: string) => void out.push(t);
      await project.commands.run("/steer", { chat: CHAT, kit: null, admin: true, via: "web", say });
      assert.match(out.join(), /^\/steer <text>/);
    } finally {
      await server.close();
    }
  }
  {
    // a follow up leaves the waiting tool calls up and a steer denies them
    freshHome();
    const brain = new Listener();
    const { app, project } = personalApp(tmpDir(), brain);
    project.settings.setApproval("exec");
    brain.command = "npm test"; // the developer asks to run it, and waits for the answer
    brain.reads = 1;
    const server = await startServer(app);
    try {
      const say = (body: Record<string, unknown>) =>
        fetch(`${server.url}/api/lobby`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ chat: CHAT, ...body }),
        });
      const waiting = () => lobbySlips(project).filter((a) => a.kind === "tool").length;
      await say({ text: "work" });
      await brain.began.wait();
      assert.equal(waiting(), 1);
      await say({ text: "after this", kind: "follow_up" });
      assert.equal(waiting(), 1); // it waits for the turn: the call is still the human's to answer
      await say({ text: "look", id: "s1", images: [PNG] }); // told to the running turn: the call is denied with it
      assert.equal(await brain.answer.promise, "the human sent a message instead: look");
      assert.equal(waiting(), 0);
      brain.release.resolve();
      await project.orch.waitIdle();
      assert.deepEqual(brain.turns, ["work", "after this"]); // the follow-up ran after "work" ended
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
    // withdraw takes back a steer the stream has not taken yet
    freshHome();
    const { brain, server, send, post, idle } = await env();
    try {
      await send({ text: "work" });
      await brain.began.wait();
      await send({ text: "never mind", id: "s2" }); // the developer is not waiting for one: it is held
      assert.deepEqual(await (await post("/api/lobby/withdraw", { chat: CHAT, id: "s2" })).json(), {
        removed: true,
      });
      assert.deepEqual(await (await post("/api/lobby/withdraw", { chat: CHAT, id: "s2" })).json(), {
        removed: false,
      }); // gone already
      brain.release.resolve();
      await idle();
      assert.deepEqual(brain.turns, ["work"]); // not read, and not a turn of its own either
      assert.deepEqual(brain.heard, []);
    } finally {
      await server.close();
    }
  }
  {
    // stop gives back the steers the developer was not told it had read
    freshHome();
    const { brain, server, send, post, idle } = await env();
    try {
      brain.readFirst = true;
      await send({ text: "work" });
      await brain.began.wait();
      await send({ text: "first", id: "a" }); // taken by the waiting stream and read
      await brain.firstRead.wait();
      await send({ text: "second", id: "b", images: [PNG] }); // held: the developer is busy
      await send({ text: "third", id: "c" });
      assert.deepEqual(await (await post("/api/lobby/stop", { chat: CHAT })).json(), {
        stopped: true,
        back: [
          { id: "b", text: "second", images: [PNG] }, // its images come back too
          { id: "c", text: "third", images: [] },
        ],
        followUps: [],
      });
      await idle();
      assert.deepEqual(brain.turns, ["work"]); // given back, not run as a turn of their own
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
    // stop during the turn a late steer became gives it back unread
    freshHome();
    const { brain, project, server, send, post, live, idle } = await env();
    try {
      brain.hangOn = "late";
      brain.beforeEnd = () => void project.steering.tell(CHAT, "late", { id: "late" });
      brain.release.resolve();
      await send({ text: "work" });
      await brain.hung.wait(); // its own turn runs, the model has not read it
      assert.deepEqual(await live("delivered"), []); // so it is not said read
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
    // stop after the model read the carried steers does not give them back
    freshHome();
    const { brain, project, server, send, post, live, idle } = await env();
    try {
      brain.hangOn = "late";
      brain.readInstruction = true; // the model answered the instruction: it has read the steers
      brain.beforeEnd = () => void project.steering.tell(CHAT, "late", { id: "late" });
      brain.release.resolve();
      await send({ text: "work" });
      await brain.hung.wait();
      assert.deepEqual(await live("delivered"), [
        { type: "delivered", channel: CHAT, client: "late" },
      ]); // said at the first answer, not when the run ends
      assert.deepEqual(await (await post("/api/lobby/stop", { chat: CHAT })).json(), {
        stopped: true,
        back: [], // work already done is not sent back to be sent again
        followUps: [],
      });
      await idle();
      assert.deepEqual(await live("delivered"), []); // and not said twice
    } finally {
      await server.close();
    }
  }
});

test("test_a_steer_at_the_turns_end_is_one_more_turn_and_carried_steers_keep_their_order_and_are_reported", async () => {
  {
    // a steer that arrives as the turn ends is exactly one more turn and is delivered after it
    freshHome();
    const { brain, project, server, send, live, idle } = await env();
    try {
      brain.beforeEnd = () => void project.steering.tell(CHAT, "late", { id: "late" });
      brain.release.resolve();
      await send({ text: "work" });
      await idle();
      assert.deepEqual(brain.turns, ["work", "late"]); // one extra turn, not two, not none
      assert.deepEqual(brain.heard, []); // the first run never read it
      assert.deepEqual(await live("delivered"), [
        { type: "delivered", channel: CHAT, client: "late" },
      ]);
    } finally {
      await server.close();
    }
  }
  {
    // a carried steer is reported when the turn that took it fails
    freshHome();
    const { brain, project, server, send, live, idle } = await env();
    try {
      brain.failOn = "late";
      brain.beforeEnd = () => void project.steering.tell(CHAT, "late", { id: "late" });
      brain.release.resolve();
      await send({ text: "work" });
      await idle();
      assert.deepEqual(brain.turns, ["work", "late"]); // it ran, once
      assert.deepEqual(await live("delivered"), [
        { type: "delivered", channel: CHAT, client: "late" },
      ]); // neither left waiting nor given back
    } finally {
      await server.close();
    }
  }
  {
    // two quick steers keep their order whether read in the turn or drained after it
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
      // the turn reads none: they are drained into one more turn, in the order sent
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
