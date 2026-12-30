import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { IT_DEPARTMENT } from "../src/agents/roster.ts";
import { FakeBrain } from "../src/brains/brain.ts";
import { InMemorySessionStore } from "../src/brains/sessions.ts";
import { Fleet } from "../src/chat/fleet.ts";
import {
  type BrainRequest,
  type BrainResult,
  newBrainResult,
  newTraceEvent,
  Role,
  type Steer,
  type TraceEvent,
  type TraceListener,
} from "../src/core/domain.ts";
import { Users } from "../src/core/users.ts";
import type { ChannelMessage } from "../src/core/wire.ts";
import { Orchestrator } from "../src/orchestrator/orchestrator.ts";
import { FakeHumans } from "../src/orchestrator/ports.ts";
import { State } from "../src/orchestrator/state.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import { Latch, sleep, untilAborted } from "../src/std/aio.ts";
import {
  companyApp,
  flowsOn,
  lobbyDependencies,
  type PersonalApp,
  personalApp,
  startServer,
  temporaryFolder,
} from "./support/helpers.ts";
import { CHAT } from "./support/writer.ts";

const ROUTE: Record<string, string | boolean> = {
  department: IT_DEPARTMENT,
  model: "sonnet",
  effort: "low",
  flow: "none",
  featureId: "",
  approved: false,
  reason: "",
};

const HALT_TIMEOUT_MS = 2000;
const HALT_POLL_MS = 10;

const taskEvent = (id: string, text: string, status: string): TraceEvent =>
  newTraceEvent({
    kind: "task",
    text,
    call: `call-${id}`,
    input: { status, taskId: id, taskType: "local_agent" },
  });

class Crew extends FakeBrain {
  began = new Latch();
  release = Promise.withResolvers<void>();
  reads = 0;
  heard: Steer[] = [];
  turns: string[] = [];
  stopped: string[] = [];

  override async run(
    request: BrainRequest,
    trace?: TraceListener,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    if (!request.claudeCode) {
      return newBrainResult({ sessionId: "s-r", text: "", structured: ROUTE });
    }
    this.requests.push(request);
    this.turns.push(request.instruction);
    request.onControl?.({
      stopTask: async (id: string): Promise<void> => {
        this.stopped.push(id);
      },
    });
    try {
      if (request.instruction === "work") {
        trace?.(taskEvent("t1", "Review the export", "running"));
        trace?.(taskEvent("t2", "Run the tests", "running"));
        trace?.(taskEvent("t2", "", "completed"));
        this.began.set();
        await untilAborted(this.release.promise, signal);
        for (let read = 0; read < this.reads; read++) {
          const steer = await request.steers?.(signal);
          if (steer) this.heard.push(steer);
        }
      }
      return newBrainResult({ sessionId: "s-dev", text: "done" });
    } finally {
      request.onControl?.(null);
    }
  }
}

type HumanMessage = Extract<ChannelMessage, { type: "human" }>;

interface AgentReply {
  status: number;
  body: Record<string, string>;
}

interface CrewRig {
  brain: Crew;
  project: PersonalApp["project"];
  server: Awaited<ReturnType<typeof startServer>>;
  agent(verb: string, id: string, text?: string): Promise<AgentReply>;
  send(text: string): Promise<Response>;
  humans(): Promise<HumanMessage[]>;
  idle(): Promise<void>;
}

function postJson(url: string, body: Record<string, unknown>, key?: string): Promise<Response> {
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (key !== undefined) headers.authorization = `Bearer ${key}`;
  return fetch(url, { method: "POST", headers, body: JSON.stringify(body) });
}

async function humanMessages(url: string): Promise<HumanMessage[]> {
  const log = (await (await fetch(`${url}/api/log?channel=${CHAT}`)).json()) as ChannelMessage[];
  return log.filter((message) => message.type === "human") as HumanMessage[];
}

async function startCrew(): Promise<CrewRig> {
  const brain = new Crew();
  const { app, project } = personalApp(temporaryFolder(), brain);
  const server = await startServer(app);
  const agent = async (verb: string, id: string, text = ""): Promise<AgentReply> => {
    const response = await postJson(`${server.url}/api/agents/${verb}`, {
      channel: CHAT,
      id,
      text,
    });
    return {
      status: response.status,
      body: (await response.json()) as Record<string, string>,
    };
  };
  return {
    brain,
    project,
    server,
    agent,
    send: (text: string): Promise<Response> =>
      postJson(`${server.url}/api/lobby`, { chat: CHAT, text }),
    humans: (): Promise<HumanMessage[]> => humanMessages(server.url),
    idle: (): Promise<void> => project.orch.waitIdle(),
  };
}

async function checkASteerReachesTheDeveloper(): Promise<void> {
  const { brain, server, agent, send, humans, idle } = await startCrew();
  try {
    brain.reads = 1;
    await send("work");
    await brain.began.wait();
    const said = await agent("steer", "t1", "use the cached build");
    assert.equal(said.status, 200);
    brain.release.resolve();
    await idle();
    const [heard] = brain.heard;
    assert.match(heard.text, /Review the export \(t1\)/);
    assert.match(heard.text, /use the cached build/);
    assert.match(heard.text, /SendMessage to t1/);
    const line = (await humans()).find((m) => m.text.includes("cached"));
    assert.equal(
      line?.text,
      "to Review the export (t1): use the cached build",
      "the transcript keeps what the human said",
    );
    assert.equal(line?.told, true);
  } finally {
    await server.close();
  }
}

async function checkASteerOfAnUnknownOrEndedSubagentIsRefused(): Promise<void> {
  const { brain, server, agent, send, idle } = await startCrew();
  try {
    await send("work");
    await brain.began.wait();
    const unknown = await agent("steer", "nope", "x");
    assert.equal(unknown.status, 409);
    assert.equal(unknown.body.error, "no subagent nope in this chat");
    const over = await agent("steer", "t2", "x");
    assert.equal(
      over.body.error,
      "Run the tests (t2) is not running: revive it to give it more work",
    );
    brain.release.resolve();
    await idle();
    assert.deepEqual(brain.heard, []);
    assert.deepEqual(brain.turns, ["work"]);
  } finally {
    await server.close();
  }
}

async function checkAnEndedSubagentIsRevivedByANewTurn(): Promise<void> {
  const { brain, server, agent, send, humans, idle } = await startCrew();
  try {
    brain.release.resolve();
    await send("work");
    await idle();
    const revived = await agent("revive", "t2", "run them again");
    assert.equal(revived.status, 200);
    assert.equal(revived.body.note, "started a turn to resume Run the tests (t2)");
    await idle();
    assert.equal(brain.turns.length, 2);
    assert.match(brain.turns[1], /Run the tests \(t2\), which has ended/);
    assert.match(brain.turns[1], /run them again/);
    assert.match(brain.turns[1], /SendMessage to t2/);
    assert.ok((await humans()).some((m) => m.text === "resume Run the tests (t2): run them again"));
    assert.equal(
      (await agent("revive", "t1", "go on")).status,
      200,
      "one the turn's end left running is a stopped one",
    );
  } finally {
    await server.close();
  }
}

async function checkRevivingARunningSubagentIsRefused(): Promise<void> {
  const { brain, server, agent, send, idle } = await startCrew();
  try {
    await send("work");
    await brain.began.wait();
    const refused = await agent("revive", "t1", "again");
    assert.equal(refused.status, 409);
    assert.equal(refused.body.error, "Review the export (t1) is running: steer it instead");
    brain.release.resolve();
    await idle();
  } finally {
    await server.close();
  }
}

test("test_a_steer_reaches_a_running_subagent_through_its_developer_and_a_finished_one_is_revived_by_a_new_turn", async (): Promise<void> => {
  await checkASteerReachesTheDeveloper();
  await checkASteerOfAnUnknownOrEndedSubagentIsRefused();
  await checkAnEndedSubagentIsRevivedByANewTurn();
  await checkRevivingARunningSubagentIsRefused();
});

async function checkACompanyMemberMayNotControlSubagents(): Promise<void> {
  const users = new Users(path.join(temporaryFolder(), "users.json"));
  const key = users.add("alice");
  const server = await startServer(companyApp(users).app);
  try {
    for (const verb of ["stop", "steer", "revive"]) {
      const response = await postJson(
        `${server.url}/api/agents/${verb}`,
        { channel: CHAT, id: "t1", text: "x" },
        key,
      );
      assert.equal(response.status, 403, verb);
    }
  } finally {
    await server.close();
  }
}

async function checkTheSubagentCommandDoesWhatTheRoutesDo(): Promise<void> {
  const brain = new Crew();
  const { project } = personalApp(temporaryFolder(), brain);
  const said: string[] = [];
  const run = (text: string, asAdmin: { admin: boolean } = { admin: true }): Promise<unknown> =>
    project.commands.run(text, {
      chat: CHAT,
      kit: null,
      admin: asAdmin.admin,
      via: "web",
      say: async (answer: string): Promise<void> => {
        said.push(answer);
      },
    });
  await run("/subagent");
  assert.match(said.pop() ?? "", /^no subagents in this chat/);

  project.lobby.say("work", { chat: CHAT });
  await brain.began.wait();
  await run("/subagent");
  const listing = said.pop() ?? "";
  assert.match(listing, /^t1 {2}running {2}Review the export$/m);
  assert.match(listing, /^t2 {2}done {2}Run the tests$/m);
  await run("/subagent stop t1");
  assert.equal(said.pop(), "stopped Review the export (t1)");
  assert.deepEqual(brain.stopped, ["t1"]);
  await run("/subagent stop t2");
  assert.equal(said.pop(), "Run the tests (t2) has already finished");
  await run("/subagent steer t1");
  assert.match(said.pop() ?? "", /^usage: \/subagent/);
  await run("/subagent stop t1", { admin: false });
  assert.equal(said.pop(), "/subagent is for this server's admin");
  brain.release.resolve();
  await project.orch.waitIdle();
}

function checkAChatNotRunKnowsItsSubagentsFromItsLog(): void {
  const lines = [
    { kind: "task", text: "Review the export", input: { status: "running", taskId: "a" } },
    { kind: "task", text: "", input: { status: "completed", taskId: "a" } },
    { kind: "task", text: "Run the tests", input: { status: "running", taskId: "b" } },
    {
      kind: "task",
      text: "dev server",
      input: { status: "running", taskId: "c", taskType: "local_bash" },
    },
    { kind: "text", text: "not a task line" },
  ];
  const fleet = new Fleet((): typeof lines => lines);
  assert.deepEqual(
    fleet.list("web:old").map((spawned) => [spawned.id, spawned.standing]),
    [
      ["a", "done"],
      ["b", "stopped"],
    ],
    "one that never ended while no request runs was cut off; a shell is no subagent",
  );
}

test("test_the_subagent_command_and_the_routes_do_the_same_and_a_member_of_a_company_server_may_not", async (): Promise<void> => {
  await checkACompanyMemberMayNotControlSubagents();
  await checkTheSubagentCommandDoesWhatTheRoutesDo();
  checkAChatNotRunKnowsItsSubagentsFromItsLog();
});

class Tasks extends FakeBrain {
  api: AbortSignal | null = null;
  model: AbortSignal | null = null;
  readonly apiBegan = Promise.withResolvers<void>();
  readonly modelBegan = Promise.withResolvers<void>();
  readonly modelRelease = Promise.withResolvers<void>();
  modelDone = false;

  override async run(
    request: BrainRequest,
    trace?: TraceListener,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    if (request.instruction.startsWith("api")) {
      this.api = signal ?? null;
      trace?.(newTraceEvent({ kind: "text", text: "on it" }));
      this.apiBegan.resolve();
      return untilAborted(new Promise<never>((): void => {}), signal);
    }
    if (request.instruction.startsWith("model")) {
      this.model = signal ?? null;
      this.modelBegan.resolve();
      await this.modelRelease.promise;
      this.modelDone = true;
      return newBrainResult({
        sessionId: "s-m",
        text: "",
        structured: { status: "changed", summary: "done" },
      });
    }
    return super.run(request, trace, signal);
  }
}

async function checkStopReachesTheRunningRequest(): Promise<void> {
  const { brain, server, agent, send, idle } = await startCrew();
  try {
    await send("work");
    await brain.began.wait();
    const stopped = await agent("stop", "t1");
    assert.equal(stopped.status, 200);
    assert.equal(stopped.body.note, "stopped Review the export (t1)");
    assert.deepEqual(brain.stopped, ["t1"]);
    brain.reads = 1;
    brain.release.resolve();
    await idle();
    assert.match(
      brain.heard[0]?.text ?? "",
      /^The human stopped your subagent Review the export \(t1\)\./,
    );
  } finally {
    await server.close();
  }
}

async function checkStoppingAFinishedSubagentStopsNothing(): Promise<void> {
  const { brain, server, agent, send, idle } = await startCrew();
  try {
    await send("work");
    await brain.began.wait();
    const over = await agent("stop", "t2");
    assert.equal(over.status, 409);
    assert.equal(over.body.error, "Run the tests (t2) has already finished");
    const none = await agent("stop", "nope");
    assert.equal(none.body.error, "no subagent nope in this chat");
    assert.deepEqual(brain.stopped, []);
    brain.release.resolve();
    await idle();
  } finally {
    await server.close();
  }
}

async function checkStoppingWithNoRunningTurnSaysSo(): Promise<void> {
  const { brain, server, agent, send, idle } = await startCrew();
  try {
    brain.release.resolve();
    await send("work");
    await idle();
    const late = await agent("stop", "t1");
    assert.equal(late.status, 409);
    assert.equal(late.body.error, "no turn is running in this chat");
    assert.deepEqual(brain.stopped, []);
  } finally {
    await server.close();
  }
}

async function checkOneTaskOfAFeatureIsStoppedAlone(): Promise<void> {
  const dir = temporaryFolder();
  const spec = {
    title: "T",
    userStories: ["s"],
    acceptanceCriteria: [{ text: "ac1", verify: "read" }],
    questions: [],
  };
  const plan = {
    tasks: [
      {
        id: "api",
        role: "software-engineer",
        instruction: "api",
        dependsOn: [],
        files: ["api.py"],
      },
      {
        id: "model",
        role: "ai-engineer",
        instruction: "model",
        dependsOn: [],
        files: ["model.py"],
      },
    ],
  };
  const brain = new Tasks(
    newBrainResult({ sessionId: "s-ba", text: "", structured: spec }),
    newBrainResult({ sessionId: "s-plan", text: "", structured: plan }),
  );
  const seen: [string, string | null][] = [];
  const human = new FakeHumans();
  const orch = new Orchestrator(
    new EventStore(path.join(dir, "events.db")),
    brain,
    new InMemorySessionStore(),
    human,
    { [Role.SOFTWARE_ENGINEER]: dir, [Role.AI_ENGINEER]: dir },
    {
      ...lobbyDependencies(),
      onTrace: (
        _featureId: string,
        role: string,
        _event: TraceEvent,
        taskId: string | null,
      ): void => {
        seen.push([role, taskId]);
      },
    },
  );
  flowsOn();
  const featureId = await orch.startFeature("build it", { bypass: true });
  await Promise.all([brain.apiBegan.promise, brain.modelBegan.promise]);
  assert.deepEqual(
    seen.filter(([, id]) => id !== null),
    [["software-engineer", "api"]],
    "a feature's lines name their task",
  );
  assert.equal(orch.stopRun(featureId, "nope"), false);
  assert.equal(orch.stopRun("other", "api"), false);

  assert.equal(orch.stopRun(featureId, "api"), true);
  const deadline = Date.now() + HALT_TIMEOUT_MS;
  while (orch.feature(featureId).state !== State.HALTED && Date.now() < deadline)
    await sleep(HALT_POLL_MS);
  const feature = orch.feature(featureId);
  assert.equal(feature.state, State.HALTED, "a stopped task is recorded as a failed agent");
  assert.equal(feature.stopReason, "software-engineer failed: stopped by the human");
  assert.ok(brain.api?.aborted);
  assert.equal(brain.model?.aborted, false, "the other task goes on");
  assert.equal(orch.stopRun(featureId, "api"), false);

  brain.modelRelease.resolve();
  await orch.waitIdle();
  assert.ok(brain.modelDone, "the other task was left to finish");
  assert.equal(orch.stopRun(featureId, "model"), false);
}

test("test_a_subagent_is_stopped_through_the_running_request_and_a_stop_with_nothing_to_stop_says_so", async (): Promise<void> => {
  await checkStopReachesTheRunningRequest();
  await checkStoppingAFinishedSubagentStopsNothing();
  await checkStoppingWithNoRunningTurnSaysSo();
  await checkOneTaskOfAFeatureIsStoppedAlone();
});
