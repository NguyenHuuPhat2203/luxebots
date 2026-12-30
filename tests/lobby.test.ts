import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { newRouterVerdict } from "../src/agents/lobby_agents.ts";
import { IT, Roster } from "../src/agents/roster.ts";
import { FakeBrain } from "../src/brains/brain.ts";
import { InMemorySessionStore } from "../src/brains/sessions.ts";
import { Approvals } from "../src/chat/approvals.ts";
import { FakeChatHumans } from "../src/chat/humans.ts";
import { destinationOf, routeForMode } from "../src/chat/lobby.ts";
import { Steering } from "../src/chat/steering.ts";
import {
  type BrainRequest,
  type BrainResult,
  newBrainResult,
  type TraceListener,
} from "../src/core/domain.ts";
import { CHECKS_FILE } from "../src/core/flow.ts";
import { DESK } from "../src/mail/inbox.ts";
import { Orchestrator } from "../src/orchestrator/orchestrator.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import { Latch } from "../src/std/aio.ts";
import { lobbyDeps, newLobby, tmpDir } from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";

const route = (department: string, flow = "none") =>
  newRouterVerdict({ department, flow, model: "sonnet", effort: "low" });

const ROUTE = {
  department: IT,
  model: "sonnet",
  effort: "low",
  flow: "none",
  featureId: "",
  approved: false,
  reason: "",
};

/**
 * Routes every message to the developer and keeps what its Stop hook (`before_stop`) was; `atStop`
 * runs just before the hook does, as the developer's last edit would.
 */
class Developer extends FakeBrain {
  stop: BrainRequest["beforeStop"] = null;
  /** what the hook said when asked: undefined = there was none */
  said: string | null | undefined;
  atStop: (() => void) | null = null;

  override async run(request: BrainRequest, _trace?: TraceListener): Promise<BrainResult> {
    if (!request.claudeCode) {
      return newBrainResult({ sessionId: "s-r", text: "", structured: ROUTE });
    }
    this.stop = request.beforeStop;
    this.atStop?.();
    this.said = await request.beforeStop?.(true);
    return newBrainResult({ sessionId: "s-dev", text: "done" });
  }
}

/** A lobby working in `repo` over `brain`. */
function lobbyIn(repo: string, brain: Developer, deps = lobbyDeps()) {
  const human = new FakeChatHumans();
  const sessions = new InMemorySessionStore();
  const orch = new Orchestrator(new EventStore(), brain, sessions, human, {}, lobbyDeps());
  const approvals = new Approvals(human);
  const steering = new Steering(human, approvals);
  const lobby = newLobby(orch, brain, sessions, human, { ...deps, cwd: repo, steering, approvals });
  return { lobby, human, orch, steering };
}

const declared = (repo: string, toml: string) => {
  mkdirSync(path.join(repo, ".luxebots"), { recursive: true });
  writeFileSync(path.join(repo, CHECKS_FILE), toml, "utf-8");
};

const CANCEL_ROUTE = {
  department: "it-department",
  model: "sonnet",
  effort: "medium",
  flow: "none",
  featureId: "",
  approved: false,
  reason: "",
};

test("test_classify_says_where_a_message_goes_without_a_brain", () => {
  {
    // classify says where a message goes without a brain
    freshHome();
    const on = { readonly: false, remote: false, flows: true };
    assert.equal(destinationOf(route(IT), null, on), "developer");
    assert.equal(destinationOf(route(IT, "start"), null, on), "start");
    assert.equal(destinationOf(route(IT, "decide"), null, on), "decide");
    assert.equal(destinationOf(route("legal"), null, on), "department");
    const desk = "the inbox's agent"; // classify only passes it on: no mailbox is needed
    assert.deepEqual(destinationOf(route(DESK), desk, on), { desk });
    assert.equal(destinationOf(route(DESK), null, on), "department"); // no inbox chosen
    // a flow named by a custom department is ignored; only a decision survives it
    assert.equal(destinationOf(route("legal", "start"), null, on), "department");
    assert.equal(destinationOf(route("legal", "decide"), null, on), "decide");
  }
  {
    // classify sends start and decide to the developer while the flow is off
    freshHome();
    const off = { readonly: false, remote: false, flows: false };
    assert.equal(destinationOf(route(IT, "start"), null, off), "developer");
    assert.equal(destinationOf(route(IT, "decide"), null, off), "developer");
    assert.equal(destinationOf(route("legal", "decide"), null, off), "department");
    const askOff = { readonly: true, remote: true, flows: false };
    assert.equal(destinationOf(route(IT, "start"), null, askOff), "developer"); // not even ask-only
  }
  {
    // classify keeps ask mode from starting or deciding
    freshHome();
    const ask = (remote: boolean) => ({ readonly: true, remote, flows: true });
    assert.equal(destinationOf(route(IT, "start"), null, ask(true)), "ask_only");
    assert.equal(destinationOf(route(IT, "decide"), null, ask(false)), "ask_only");
    assert.equal(destinationOf(route(IT, "decide"), null, ask(true)), "decide"); // a company server's feature keeps its own chat's tools
    assert.equal(destinationOf(route(IT), null, ask(false)), "developer"); // a question is still answered
  }
  // who the human asked for goes over the router: the whole team starts a feature, one agent never does
  assert.equal(routeForMode(route("legal"), "team").flow, "start");
  assert.equal(routeForMode(route("legal"), "team").department, IT);
  assert.equal(routeForMode(route(IT, "start"), "one").flow, "none");
  assert.equal(routeForMode(route(IT, "decide"), "one").flow, "decide"); // an answer to a gate stays one
  assert.equal(routeForMode(route("legal"), "one").department, "legal");
  for (const [department, flow] of [["legal"], [IT, "start"], [IT, "decide"]] as const) {
    const to = routeForMode(route(department, flow), "analysis");
    assert.deepEqual([to.department, to.flow], [IT, "none"]);
  }
  assert.deepEqual(routeForMode(route(IT, "start"), null), route(IT, "start"));
});

test("test_a_turn_that_cannot_go_ahead_ends_in_a_notice_to_its_chat", async () => {
  {
    // a guest in a discord server starts no feature
    freshHome();
    const routed = newBrainResult({ sessionId: "s-r", text: "", structured: route(IT, "start") });
    const brain = new FakeBrain(routed);
    const human = new FakeChatHumans();
    const sessions = new InMemorySessionStore();
    const orch = new Orchestrator(new EventStore(), brain, sessions, human, {}, lobbyDeps());
    const lobby = newLobby(orch, brain, sessions, human, lobbyDeps());
    await lobby.say("u2: build a login page", { chat: "discord:2", seat: "guest" }).promise;
    assert.deepEqual(human.notices, [
      ["discord:2", "read-only here: a feature or a gate's answer is for the owner of this bot"],
    ]);
    assert.deepEqual(orch.featureIds(), []);
  }
  {
    // an agent that cannot be built ends in a could not answer notice
    freshHome();
    const brain = new FakeBrain(
      newBrainResult({
        sessionId: "r",
        text: "",
        structured: {
          department: "legal",
          model: "sonnet",
          effort: "low",
          flow: "none",
          featureId: "",
          approved: false,
          reason: "",
        },
      }),
    );
    const human = new FakeChatHumans();
    const sessions = new InMemorySessionStore();
    const orch = new Orchestrator(new EventStore(), brain, sessions, human, {}, lobbyDeps());
    const broken = {
      name: "legal",
      get prompt(): string {
        throw new Error("persona unreadable");
      },
    };
    const roster = new Roster();
    roster.department = () => broken as never;
    roster.departments = () => new Map([["legal", "law"]]);
    const lobby = newLobby(orch, brain, sessions, human, {
      ...lobbyDeps(),
      roster,
    });
    await lobby.say("hi", { chat: "web:1" }).promise; // resolves: the turn does not reject
    assert.deepEqual(human.notices, [["web:1", "legal could not answer: persona unreadable"]]);
  }
  {
    // a developer that cannot start stops listening to its chat
    freshHome();
    const deps = lobbyDeps();
    deps.settings.cacheTtl = () => {
      throw new Error("no ttl");
    };
    const { lobby, steering } = lobbyIn(tmpDir(), new Developer(), deps);
    await assert.rejects(lobby.say("fix it", { chat: "web:1" }).promise, /no ttl/);
    assert.equal(steering.tell("web:1", "anyone there?"), false); // said, not queued for nobody
  }
});

test("test_a_checks_file_that_is_missing_or_broken_runs_nothing_and_says_why", async () => {
  {
    // a broken checks file runs nothing and the chat is told why
    freshHome();
    const repo = tmpDir();
    declared(repo, "[checks.tests\nrun = 1");
    const brain = new Developer();
    const { lobby, human, orch } = lobbyIn(repo, brain);
    await lobby.say("fix it", { chat: "web:1" }).promise;
    await orch.waitIdle();
    assert.equal(brain.said, null); // the hook lets it stop: the file is the human's to fix
    assert.equal(human.notices.length, 1);
    const [[chat, text]] = human.notices;
    assert.equal(chat, "web:1");
    assert.match(text, /^checks not run: \.luxebots\/checks\.toml: /);
  }
  {
    // a checks file broken during the turn is told not fixed in passing
    freshHome();
    const repo = tmpDir();
    const ok = JSON.stringify([process.execPath.replaceAll("\\", "/"), "-e", "0"]);
    declared(repo, `[checks.tests]\nrun = ${ok}\n`);
    const brain = new Developer();
    brain.atStop = () => declared(repo, "[checks.tests\nrun = 1");
    const { lobby, human, orch } = lobbyIn(repo, brain);
    await lobby.say("fix it", { chat: "web:1" }).promise;
    await orch.waitIdle();
    assert.equal(brain.said, null); // the hook let it stop, with nothing to fix
    assert.equal(human.notices.length, 1);
    assert.match(human.notices[0][1], /^checks not run: \.luxebots\/checks\.toml: /);
  }
  {
    // a repo without a checks file gives the developer no hook
    freshHome();
    const repo = tmpDir();
    const brain = new Developer();
    const { lobby, human, orch } = lobbyIn(repo, brain);
    await lobby.say("fix it", { chat: "web:1" }).promise;
    await orch.waitIdle();
    assert.equal(brain.stop, null);
    assert.deepEqual(human.notices, []);
  }
});

test("test_a_cancelled_turn_tells_its_chat_stopped_and_the_chats_next_turn_still_runs", async () => {
  // Stop: the developer is aborted, its chat hears `stopped`, and the chat's lock is let
  // go, so the turn queued behind it, and the one typed afterwards, both run.
  class Hanging extends FakeBrain {
    began = new Latch();
    aborted = 0;

    override async run(
      request: BrainRequest,
      _trace?: TraceListener,
      signal?: AbortSignal,
    ): Promise<BrainResult> {
      if (request.claudeCode && request.instruction === "hang") {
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
      return request.claudeCode
        ? newBrainResult({ sessionId: "s-dev", text: "done" })
        : newBrainResult({ sessionId: "s-r", text: "", structured: CANCEL_ROUTE });
    }
  }

  const brain = new Hanging();
  const human = new FakeChatHumans();
  const sessions = new InMemorySessionStore();
  const orch = new Orchestrator(new EventStore(), brain, sessions, human, {}, lobbyDeps());
  const lobby = newLobby(orch, brain, sessions, human, lobbyDeps());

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

  brain.began = new Latch();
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
