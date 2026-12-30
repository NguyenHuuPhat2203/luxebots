import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { RoutingDecision } from "../src/agents/lobby_agents.ts";
import { newRouterVerdict } from "../src/agents/lobby_agents.ts";
import { IT_DEPARTMENT, Roster } from "../src/agents/roster.ts";
import { FakeBrain } from "../src/brains/brain.ts";
import { InMemorySessionStore } from "../src/brains/sessions.ts";
import { Approvals } from "../src/chat/approvals.ts";
import { FakeChatHumans } from "../src/chat/humans.ts";
import type { Lobby } from "../src/chat/lobby.ts";
import {
  canRouterChangeOutcome,
  destinationOf,
  type RouterStakes,
  type RoutingContext,
  routeForMode,
} from "../src/chat/message_routing.ts";
import { Steering } from "../src/chat/steering.ts";
import {
  AUTO,
  type BrainRequest,
  type BrainResult,
  newBrainResult,
  type RequestHooks,
  type TraceListener,
} from "../src/core/domain.ts";
import { CHECKS_FILE } from "../src/core/flow.ts";
import { DESK } from "../src/mail/inbox.ts";
import { Orchestrator } from "../src/orchestrator/orchestrator.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import { Latch } from "../src/std/aio.ts";
import { lobbyDependencies, newLobby, temporaryFolder } from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";

const route = (department: string, flow: RoutingDecision["flow"] = "none"): RoutingDecision =>
  newRouterVerdict({ department, flow, model: "sonnet", effort: "low" });

const ROUTE: Readonly<Record<string, string | boolean>> = {
  department: IT_DEPARTMENT,
  model: "sonnet",
  effort: "low",
  flow: "none",
  featureId: "",
  approved: false,
  reason: "",
};

class Developer extends FakeBrain {
  stop: RequestHooks["beforeStop"] = null;
  said: string | null | undefined;
  atStop: (() => void) | null = null;

  override async run(request: BrainRequest, _trace?: TraceListener): Promise<BrainResult> {
    if (!request.claudeCode) {
      return newBrainResult({ sessionId: "s-r", text: "", structured: ROUTE });
    }
    this.stop = request.hooks.beforeStop;
    this.atStop?.();
    this.said = await request.hooks.beforeStop?.({ wroteFile: true });
    return newBrainResult({ sessionId: "s-dev", text: "done" });
  }
}

interface LobbyFixture {
  readonly lobby: Lobby;
  readonly human: FakeChatHumans;
  readonly orch: Orchestrator;
  readonly steering: Steering;
}

function lobbyIn(repo: string, brain: Developer, deps = lobbyDependencies()): LobbyFixture {
  const human = new FakeChatHumans();
  const sessions = new InMemorySessionStore();
  const orch = new Orchestrator(
    new EventStore(),
    brain,
    sessions,
    human,
    null,
    lobbyDependencies(),
  );
  const approvals = new Approvals(human);
  const steering = new Steering(human, approvals);
  const lobby = newLobby(orch, brain, sessions, human, { ...deps, cwd: repo, steering, approvals });
  return { lobby, human, orch, steering };
}

const declared = (repo: string, toml: string): void => {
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
    freshHome();
    const flowsUp = { readonly: false, remote: false, flows: true };
    assert.equal(destinationOf(route(IT_DEPARTMENT), null, flowsUp), "developer");
    assert.equal(destinationOf(route(IT_DEPARTMENT, "start"), null, flowsUp), "start");
    assert.equal(destinationOf(route(IT_DEPARTMENT, "decide"), null, flowsUp), "decide");
    assert.equal(destinationOf(route("legal"), null, flowsUp), "department");
    const desk = "the inbox's agent";
    assert.deepEqual(destinationOf(route(DESK), desk, flowsUp), { desk });
    assert.equal(destinationOf(route(DESK), null, flowsUp), "department", "no inbox chosen");
    assert.equal(
      destinationOf(route("legal", "start"), null, flowsUp),
      "department",
      "a flow named by a custom department is ignored; only a decision survives it",
    );
    assert.equal(destinationOf(route("legal", "decide"), null, flowsUp), "decide");
  }
  {
    freshHome();
    const off = { readonly: false, remote: false, flows: false };
    assert.equal(destinationOf(route(IT_DEPARTMENT, "start"), null, off), "developer");
    assert.equal(destinationOf(route(IT_DEPARTMENT, "decide"), null, off), "developer");
    assert.equal(destinationOf(route("legal", "decide"), null, off), "department");
    const askOff = { readonly: true, remote: true, flows: false };
    assert.equal(
      destinationOf(route(IT_DEPARTMENT, "start"), null, askOff),
      "developer",
      "not even ask-only",
    );
  }
  {
    freshHome();
    const ask = (remote: boolean): RoutingContext => ({ readonly: true, remote, flows: true });
    assert.equal(destinationOf(route(IT_DEPARTMENT, "start"), null, ask(true)), "ask_only");
    assert.equal(destinationOf(route(IT_DEPARTMENT, "decide"), null, ask(false)), "ask_only");
    assert.equal(
      destinationOf(route(IT_DEPARTMENT, "decide"), null, ask(true)),
      "decide",
      "a company server's feature keeps its own chat's tools",
    );
    assert.equal(
      destinationOf(route(IT_DEPARTMENT), null, ask(false)),
      "developer",
      "a question is still answered",
    );
  }
  assert.equal(
    routeForMode(route("legal"), "team").flow,
    "start",
    "who the human asked for goes over the router: the whole team starts a feature, one agent never does",
  );
  assert.equal(routeForMode(route("legal"), "team").department, IT_DEPARTMENT);
  assert.equal(routeForMode(route(IT_DEPARTMENT, "start"), "one").flow, "none");
  assert.equal(
    routeForMode(route(IT_DEPARTMENT, "decide"), "one").flow,
    "decide",
    "an answer to a gate stays one",
  );
  assert.equal(routeForMode(route("legal"), "one").department, "legal");
  for (const [department, flow] of [
    ["legal"],
    [IT_DEPARTMENT, "start"],
    [IT_DEPARTMENT, "decide"],
  ] as const) {
    const adjusted = routeForMode(route(department, flow), "analysis");
    assert.deepEqual([adjusted.department, adjusted.flow], [IT_DEPARTMENT, "none"]);
  }
  assert.deepEqual(
    routeForMode(route(IT_DEPARTMENT, "start"), null),
    route(IT_DEPARTMENT, "start"),
  );
});

test("test_a_turn_that_cannot_go_ahead_ends_in_a_notice_to_its_chat", async () => {
  {
    freshHome();
    const routed = newBrainResult({
      sessionId: "s-r",
      text: "",
      structured: route(IT_DEPARTMENT, "start"),
    });
    const brain = new FakeBrain(routed);
    const human = new FakeChatHumans();
    const sessions = new InMemorySessionStore();
    const orch = new Orchestrator(
      new EventStore(),
      brain,
      sessions,
      human,
      null,
      lobbyDependencies(),
    );
    const lobby = newLobby(orch, brain, sessions, human, lobbyDependencies());
    await lobby.say("u2: build a login page", { chat: "discord:2", seat: "guest" }).promise;
    assert.deepEqual(human.notices, [
      {
        channel: "discord:2",
        text: "read-only here: a feature or a gate's answer is for the owner of this bot",
      },
    ]);
    assert.deepEqual(orch.featureIds(), []);
  }
  {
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
    const orch = new Orchestrator(
      new EventStore(),
      brain,
      sessions,
      human,
      null,
      lobbyDependencies(),
    );
    const broken = {
      name: "legal",
      get prompt(): string {
        throw new Error("persona unreadable");
      },
    };
    const roster = new Roster();
    roster.department = (): never => broken as never;
    roster.departments = (): Map<string, string> => new Map([["legal", "law"]]);
    const lobby = newLobby(orch, brain, sessions, human, {
      ...lobbyDependencies(),
      roster,
    });
    await lobby.say("hi", { chat: "web:1" }).promise;
    assert.deepEqual(human.notices, [
      { channel: "web:1", text: "legal could not answer: persona unreadable" },
    ]);
  }
  {
    freshHome();
    const deps = lobbyDependencies();
    deps.settings.cacheTtl = (): never => {
      throw new Error("no ttl");
    };
    const { lobby, steering } = lobbyIn(temporaryFolder(), new Developer(), deps);
    await assert.rejects(lobby.say("fix it", { chat: "web:1" }).promise, /no ttl/);
    assert.equal(steering.tell("web:1", "anyone there?"), false, "said, not queued for nobody");
  }
});

test("test_a_checks_file_that_is_missing_or_broken_runs_nothing_and_says_why", async () => {
  {
    freshHome();
    const repo = temporaryFolder();
    declared(repo, "[checks.tests\nrun = 1");
    const brain = new Developer();
    const { lobby, human, orch } = lobbyIn(repo, brain);
    await lobby.say("fix it", { chat: "web:1" }).promise;
    await orch.waitIdle();
    assert.equal(brain.said, null, "the hook lets it stop: the file is the human's to fix");
    assert.equal(human.notices.length, 1);
    const [{ channel: chat, text }] = human.notices;
    assert.equal(chat, "web:1");
    assert.match(text, /^checks not run: \.luxebots\/checks\.toml: /);
  }
  {
    freshHome();
    const repo = temporaryFolder();
    const ok = JSON.stringify([process.execPath.replaceAll("\\", "/"), "-e", "0"]);
    declared(repo, `[checks.tests]\nrun = ${ok}\n`);
    const brain = new Developer();
    brain.atStop = (): void => declared(repo, "[checks.tests\nrun = 1");
    const { lobby, human, orch } = lobbyIn(repo, brain);
    await lobby.say("fix it", { chat: "web:1" }).promise;
    await orch.waitIdle();
    assert.equal(brain.said, null, "the hook let it stop, with nothing to fix");
    assert.equal(human.notices.length, 1);
    assert.match(human.notices[0].text, /^checks not run: \.luxebots\/checks\.toml: /);
  }
  {
    freshHome();
    const repo = temporaryFolder();
    const brain = new Developer();
    const { lobby, human, orch } = lobbyIn(repo, brain);
    await lobby.say("fix it", { chat: "web:1" }).promise;
    await orch.waitIdle();
    assert.equal(brain.stop, null);
    assert.deepEqual(human.notices, []);
  }
});

test("test_a_cancelled_turn_tells_its_chat_stopped_and_the_chats_next_turn_still_runs", async () => {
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
      this.requests.push(request);
      return request.claudeCode
        ? newBrainResult({ sessionId: "s-dev", text: "done" })
        : newBrainResult({ sessionId: "s-r", text: "", structured: CANCEL_ROUTE });
    }
  }

  const brain = new Hanging();
  const human = new FakeChatHumans();
  const sessions = new InMemorySessionStore();
  const orch = new Orchestrator(
    new EventStore(),
    brain,
    sessions,
    human,
    null,
    lobbyDependencies(),
  );
  const lobby = newLobby(orch, brain, sessions, human, lobbyDependencies());

  const first = lobby.say("hang", { chat: "web:1" });
  await brain.began.wait();
  const second = lobby.say("queued", { chat: "web:1" });
  const other = lobby.say("elsewhere", { chat: "web:2" });
  first.abort();
  await assert.rejects(first.promise, { name: "AbortError" });
  assert.equal(brain.aborted, 1, "the agent has stopped, not left to finish later");
  await other.promise;
  await second.promise;
  assert.deepEqual(
    human.notices.filter(({ channel: c }) => c === "web:1"),
    [{ channel: "web:1", text: "stopped" }],
  );

  brain.began = new Latch();
  await lobby.say("again", { chat: "web:1" }).promise;
  assert.equal(brain.requests.at(-1)?.instruction, "again");

  const third = lobby.say("hang", { chat: "web:3" });
  await brain.began.wait();
  const queued = lobby.say("never", { chat: "web:3" });
  queued.abort();
  await assert.rejects(queued.promise, { name: "AbortError" });
  third.abort();
  await assert.rejects(third.promise, { name: "AbortError" });
  await orch.waitIdle();
  assert.deepEqual(
    human.notices.filter(({ channel: c }) => c === "web:3"),
    [
      { channel: "web:3", text: "stopped" },
      { channel: "web:3", text: "stopped" },
    ],
  );
  assert.ok(!brain.requests.some((r) => r.instruction === "never"));
});

class Counting extends FakeBrain {
  routerCalls = 0;
  beforeFirstAnswer: (() => void) | null = null;
  readonly developed: BrainRequest[] = [];

  override async run(request: BrainRequest, _trace?: TraceListener): Promise<BrainResult> {
    if (!request.claudeCode) {
      this.routerCalls++;
      return newBrainResult({ sessionId: "s-r", text: "", structured: ROUTE });
    }
    this.developed.push(request);
    this.beforeFirstAnswer?.();
    this.beforeFirstAnswer = null;
    return newBrainResult({ sessionId: "s-dev", text: "done" });
  }
}

test("test_the_router_is_asked_only_when_its_answer_can_change_where_a_message_goes", async () => {
  const stakes: RouterStakes = {
    pick: { model: null, effort: null },
    mode: null,
    flows: false,
    hasWaitingGate: false,
    hasDepartments: false,
    hasDesk: false,
  };
  const cases: [string, Partial<RouterStakes>, boolean][] = [
    ["flows off, nobody else to ask", {}, false],
    ["the human picked model and effort", { pick: { model: "opus", effort: "high" } }, false],
    ["the model is left to the router", { pick: { model: AUTO, effort: null } }, true],
    ["the effort is left to the router", { pick: { model: "opus", effort: AUTO } }, true],
    ["a custom department", { hasDepartments: true }, true],
    ["a mailbox", { hasDesk: true }, true],
    ["flows on: it may start a feature", { flows: true }, true],
    ["one agent, flows on, no gate waits", { flows: true, mode: "one" }, false],
    ["one agent, a gate waits", { flows: true, mode: "one", hasWaitingGate: true }, true],
    ["the mode says the team", { flows: true, mode: "team", hasDepartments: true }, false],
    ["the mode says analysis", { mode: "analysis", hasDesk: true }, false],
  ];
  for (const [name, change, isAsked] of cases) {
    assert.equal(canRouterChangeOutcome({ ...stakes, ...change }), isAsked, name);
  }

  freshHome();
  const brain = new Counting();
  const human = new FakeChatHumans();
  const sessions = new InMemorySessionStore();
  const deps = lobbyDependencies();
  deps.settings.setFlows(false);
  const orch = new Orchestrator(new EventStore(), brain, sessions, human, null, deps);
  const approvals = new Approvals(human);
  const steering = new Steering(human, approvals);
  const lobby = newLobby(orch, brain, sessions, human, { ...deps, steering, approvals });
  await lobby.say("fix it", { chat: "web:1" }).promise;
  assert.equal(brain.routerCalls, 0, "not asked when it cannot matter");
  await lobby.say("fix it", { chat: "web:1", model: AUTO }).promise;
  assert.equal(brain.routerCalls, 1, "asked for a model left to it");

  brain.beforeFirstAnswer = (): void => void steering.tell("web:1", "and the tests");
  await lobby.say("fix it", { chat: "web:1", model: AUTO }).promise;
  assert.equal(brain.routerCalls, 2, "words typed into a running turn are not routed again");
  assert.equal(brain.developed.at(-1)?.instruction, "and the tests");
  assert.equal(brain.developed.at(-1)?.model, brain.developed.at(-2)?.model, "on the same model");
});
