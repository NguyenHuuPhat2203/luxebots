import assert from "node:assert/strict";
import { test } from "node:test";
import { Event } from "../src/aio.ts";
import { FakeBrain } from "../src/brain.ts";
import { type BrainRequest, type BrainResult, newBrainResult, type Trace } from "../src/domain.ts";
import { Lobby } from "../src/lobby.ts";
import { FakeHumanChannel } from "../src/orchestrator/ports.ts";
import { Orchestrator } from "../src/orchestrator/service.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import { InMemorySessionStore } from "../src/sessions.ts";
import { lobbyDeps } from "./helpers.ts";

const ROUTE = {
  department: "it-department",
  model: "sonnet",
  effort: "medium",
  flow: "none",
  feature_id: "",
  approved: false,
  reason: "",
};

test("a_cancelled_turn_tells_its_chat_stopped_and_the_chats_next_turn_still_runs", async () => {
  // Stop: the developer is aborted, its chat hears `stopped`, and the chat's lock is let
  // go, so the turn queued behind it, and the one typed afterwards, both run.
  class Hanging extends FakeBrain {
    began = new Event();
    aborted = 0;

    override async run(
      request: BrainRequest,
      _trace?: Trace,
      signal?: AbortSignal,
    ): Promise<BrainResult> {
      if (request.claude_code && request.instruction === "hang") {
        const hung = Promise.withResolvers<never>();
        signal?.addEventListener("abort", () => {
          this.aborted++;
          hung.reject(signal.reason);
        });
        this.requests.push(request);
        this.began.set();
        return hung.promise;
      }
      // Whatever order the chats interleave in: the router gets a route, the developer a text.
      this.requests.push(request);
      return request.claude_code
        ? newBrainResult({ session_id: "s-dev", text: "done" })
        : newBrainResult({ session_id: "s-r", text: "", structured: ROUTE });
    }
  }

  const brain = new Hanging();
  const human = new FakeHumanChannel();
  const sessions = new InMemorySessionStore();
  const orch = new Orchestrator(new EventStore(), brain, sessions, human, {}, lobbyDeps());
  const lobby = new Lobby(orch, brain, sessions, human, orch.background, lobbyDeps());

  const first = lobby.say("hang", { chat: "web:1" });
  await brain.began.wait();
  const second = lobby.say("queued", { chat: "web:1" }); // waits behind the first
  const other = lobby.say("elsewhere", { chat: "web:2" });
  first.abort();
  await assert.rejects(first.promise, { name: "AbortError" });
  assert.equal(brain.aborted, 1); // the agent has stopped, not left to finish later
  await other.promise;
  await second.promise; // the lock was let go: the queued turn ran
  assert.deepEqual(
    human.notices.filter(([c]) => c === "web:1"),
    [["web:1", "stopped"]],
  );

  brain.began = new Event();
  await lobby.say("again", { chat: "web:1" }).promise;
  assert.equal(brain.requests.at(-1)?.instruction, "again");

  // A turn still queued when Stop comes is dropped, and says `stopped` too.
  const third = lobby.say("hang", { chat: "web:3" });
  await brain.began.wait();
  const queued = lobby.say("never", { chat: "web:3" });
  queued.abort();
  await assert.rejects(queued.promise, { name: "AbortError" });
  third.abort();
  await assert.rejects(third.promise, { name: "AbortError" });
  await orch.waitIdle();
  assert.deepEqual(
    human.notices.filter(([c]) => c === "web:3"),
    [
      ["web:3", "stopped"],
      ["web:3", "stopped"],
    ],
  );
  assert.ok(!brain.requests.some((r) => r.instruction === "never"));
});
