import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { InMemorySessionStore } from "../src/brains/sessions.ts";
import { FakeChatHumans } from "../src/chat/humans.ts";
import { type BrainRequest, type BrainResult, newBrainResult } from "../src/core/domain.ts";
import { BRIEF_HEAD, Caller, Memory, NOTHING_RECALLED, PENDING_HEAD } from "../src/memory/index.ts";
import { Orchestrator } from "../src/orchestrator/orchestrator.ts";
import { EventKind, Gate, newEvent } from "../src/orchestrator/state.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import { lobbyDependencies, newLobby, noWait, temporaryFolder } from "./support/helpers.ts";
import { ROUTE, SPEC } from "./support/scripts.ts";

const API = {
  id: "api",
  role: "software-engineer",
  instruction: "api",
  dependsOn: [],
  files: ["api.py"],
};
const ONE_TASK: { tasks: (typeof API)[] } = { tasks: [API] };
const CHANGE = { status: "changed", summary: "done" };
const PASS = { findings: [], unverified: [], summary: "correct" };

const DEV = new Caller("developer", { chat: "web:1" });
const FEATURE_A = "aaaaaaaa";

function queryRows(tmp: string, sql: string): unknown[][] {
  const database = new DatabaseSync(path.join(tmp, "memory.db"));
  try {
    return database
      .prepare(sql)
      .all()
      .map((row) => Object.values(row));
  } finally {
    database.close();
  }
}

interface MemoryFlow {
  orch: Orchestrator;
  memory: Memory;
  human: FakeChatHumans;
}

function flow(tmp: string, brain: FakeBrain, file = "memory.db", store?: EventStore): MemoryFlow {
  const memory = new Memory(path.join(tmp, file), tmp);
  const human = new FakeChatHumans();
  const orch = new Orchestrator(
    store ?? new EventStore(path.join(tmp, "events.db")),
    brain,
    new InMemorySessionStore(),
    human,
    tmp,
    { ...lobbyDependencies(), memory, sleep: noWait },
  );
  return { orch, memory, human };
}

const results = (...outputs: unknown[]): BrainResult[] =>
  outputs.map((o, i) =>
    newBrainResult({ sessionId: `s${i}`, text: "", structured: o, costUsd: 0.1 }),
  );

test("test_gate_decisions_reach_a_coder_and_the_gate_slip", async () => {
  const brain = new FakeBrain(...results(SPEC, ONE_TASK, CHANGE, PASS, PASS));
  const { orch, memory: graph } = flow(temporaryFolder(), brain);
  graph.harness.recordFeature(FEATURE_A, "Old");
  graph.harness.recordPlan(FEATURE_A, [
    { id: "api", role: "software-engineer", files: ["api.py"] },
  ]);
  graph.harness.recordDecision(
    FEATURE_A,
    0,
    {
      gate: "change",
      task: "api",
      approved: false,
      decidedBy: "human",
      reason: "do not call the API in the loop",
    },
    ["api.py"],
  );

  const req = { request: "r", bypass: true };
  await orch.handle(newEvent("F5", EventKind.REQUESTED, req));
  await orch.waitIdle();

  const engineerRequest = brain.requests[2];
  assert.ok(
    engineerRequest.instruction.includes(BRIEF_HEAD) &&
      engineerRequest.instruction.includes("do not call the API in the loop"),
  );
  assert.deepEqual(
    engineerRequest.access.functions.map((f) => f.name),
    ["recall", "remember", "forget"],
  );
  {
    const tmp = temporaryFolder();
    writeFileSync(path.join(tmp, "api.py"), "LIMIT = 10\n", "utf-8");
    const brain = new FakeBrain(...results(SPEC, ONE_TASK, CHANGE, CHANGE));
    const { orch, memory } = flow(tmp, brain);

    await orch.handle(newEvent("F7", EventKind.REQUESTED, { request: "r", bypass: true }));
    await orch.waitIdle();
    await orch.decide("F7", false, {
      reason: "wrong endpoint",
      expectedGate: { gate: Gate.CHANGE, taskId: "api" },
    });
    await orch.waitIdle();

    assert.ok(
      memory.agents.recall(DEV, { about: ["api.py"] }).includes("rejected: wrong endpoint"),
    );
  }
  {
    const tmp = temporaryFolder();
    const changed = { ...CHANGE, files: ["api.py"] };
    const brain = new FakeBrain(...results(SPEC, ONE_TASK, changed, PASS, PASS));
    const { orch, memory, human } = flow(tmp, brain);
    writeFileSync(path.join(tmp, "api.py"), "x = 1\n", "utf-8");
    memory.agents.remember(
      new Caller("software-engineer", { feature: "F7", task: "api", writesWaitForGate: true }),
      {
        text: "the client retries twice",
        kind: "project",
        about: ["api.py"],
        source: "inferred",
      },
    );

    await orch.handle(newEvent("F7", EventKind.REQUESTED, { request: "r", bypass: true }));
    await orch.waitIdle();
    const last = human.texts.at(-1) as string;
    assert.ok(last.includes(PENDING_HEAD) && last.includes("+ #"));
    await orch.decide("F7", true, { expectedGate: { gate: Gate.CHANGE, taskId: "api" } });
    await orch.waitIdle();

    assert.deepEqual(queryRows(tmp, "SELECT state, confirmed FROM fact"), [["kept", 1]]);
  }
});

test("test_gate_answers_reach_the_memory_and_a_restart_rebuilds_them_without_old_gates_or_deleted_decisions", async () => {
  const tmp = temporaryFolder();
  const changed = { ...CHANGE, files: ["api.py"] };
  const brain = new FakeBrain(...results(SPEC, ONE_TASK, changed, changed));
  const store = new EventStore(path.join(tmp, "events.db"));
  const { orch, memory } = flow(tmp, brain, "memory.db", store);

  await orch.handle(newEvent("F6", EventKind.REQUESTED, { request: "r", bypass: true }));
  await orch.waitIdle();
  await orch.decide("F6", false, {
    reason: "wrong endpoint",
    expectedGate: { gate: Gate.CHANGE, taskId: "api" },
  });
  await orch.waitIdle();
  assert.ok(
    memory.agents.recall(DEV, { query: "wrong endpoint" }).includes("rejected: wrong endpoint"),
  );

  const brain2 = new FakeBrain(...results(SPEC, ONE_TASK, changed));
  const second = flow(tmp, brain2, "memory2.db", store);
  await second.orch.resume();
  assert.ok(
    second.memory.agents
      .recall(DEV, { query: "wrong endpoint" })
      .includes("rejected: wrong endpoint"),
  );

  await second.orch.startAnew("F6");
  assert.equal(second.memory.agents.recall(DEV, { query: "wrong endpoint" }), NOTHING_RECALLED);
  await second.orch.waitIdle();
  {
    const tmp = temporaryFolder();
    const changed = { ...CHANGE, files: ["api.py"] };
    const brain = new FakeBrain(...results(SPEC, ONE_TASK, changed));
    const { orch, memory: graph } = flow(tmp, brain);

    await orch.handle(newEvent("F8", EventKind.REQUESTED, { request: "r", bypass: true }));
    await orch.waitIdle();
    await orch.decide("F8", false, {
      reason: "no",
      expectedGate: { gate: Gate.CHANGE, taskId: "api" },
    });
    await orch.waitIdle();

    writeFileSync(path.join(tmp, "api.py"), "x = 1\n", "utf-8");
    const who = new Caller("software-engineer", {
      feature: "F8",
      task: "api",
      writesWaitForGate: true,
    });
    assert.equal(
      graph.agents
        .remember(who, {
          text: "the client retries twice",
          kind: "project",
          about: ["api.py"],
          source: "inferred",
        })
        .text.slice(0, 2),
      "re",
    );
    assert.ok(graph.fresh, "a replay into this graph, as on its first open");
    orch.rememberAll();
    assert.deepEqual(queryRows(tmp, "SELECT state FROM fact WHERE text LIKE 'the client%'"), [
      ["pending"],
    ]);
  }
  {
    const tmp = temporaryFolder();
    const changed = { ...CHANGE, files: ["api.py"] };
    const store = new EventStore(path.join(tmp, "events.db"));
    const { orch, memory } = flow(
      tmp,
      new FakeBrain(...results(SPEC, ONE_TASK, changed)),
      "memory.db",
      store,
    );
    assert.ok(memory.fresh);

    await orch.handle(newEvent("F9", EventKind.REQUESTED, { request: "r", bypass: true }));
    await orch.waitIdle();
    await orch.decide("F9", false, {
      reason: "wrong endpoint",
      expectedGate: { gate: Gate.CHANGE, taskId: "api" },
    });
    await orch.waitIdle();

    const graph = memory;
    const [fact] = queryRows(tmp, "SELECT id FROM fact WHERE text LIKE '%wrong endpoint%'").map(
      (r) => r[0],
    );
    assert.equal(graph.human.deleteFact(fact as number).text, `deleted #${fact}`);
    const again = flow(tmp, new FakeBrain(), "memory.db", store);
    assert.ok(!again.memory.fresh);
    again.orch.rememberAll();
    assert.equal(again.memory.agents.recall(DEV, { query: "wrong endpoint" }), NOTHING_RECALLED);
  }
});

test("test_the_lobby_developer_can_remember_and_is_told_what_is_known", async () => {
  const brain = new FakeBrain(
    newBrainResult({ sessionId: "s-r", text: "", structured: ROUTE }),
    newBrainResult({ sessionId: "s-dev", text: "done" }),
  );
  const human = new FakeChatHumans();
  const sessions = new InMemorySessionStore();
  const graph = new Memory(path.join(temporaryFolder(), "memory.db"), null);
  const orch = new Orchestrator(new EventStore(), brain, sessions, human, null, {
    ...lobbyDependencies(),
    memory: graph,
  });
  const lobby = newLobby(orch, brain, sessions, human, {
    ...lobbyDependencies(),
    memory: graph,
  });
  graph.agents.remember(new Caller("developer", { chat: "web:0" }), {
    text: "PDF export uses wkhtmltopdf",
    kind: "project",
    about: ["PDF export"],
    source: "inferred",
  });

  lobby.say("why does the PDF export look wrong", { chat: "web:1" });
  await orch.waitIdle();

  const dev = brain.requests[1];
  const names = new Set(dev.access.functions.map((f) => f.name));
  for (const name of ["recall", "remember", "forget"]) assert.ok(names.has(name), name);
  assert.ok(dev.instruction.includes("PDF export uses wkhtmltopdf"));
});

test("test_the_words_of_an_issue_are_not_the_humans_words_for_a_fact", async () => {
  const request: string = "the cache must be cleared before every deploy";
  const answers: string[] = [];
  class Remembering extends FakeBrain {
    override async run(asked: BrainRequest): Promise<BrainResult> {
      const remember = asked.access.functions.find((tool) => tool.name === "remember");
      if (remember && answers.length === 0) {
        const claim = { text: request, kind: "project", about: ["deploy"], source: "said" };
        answers.push(await remember.handler({ ...claim, quote: request }));
      }
      return super.run(asked);
    }
  }
  const brain = new Remembering(...results(SPEC, ONE_TASK, CHANGE, PASS, PASS));
  const { orch } = flow(temporaryFolder(), brain);
  const issue = { provider: "github" as const, number: 4, url: "https://github.com/a/b/issues/4" };
  await orch.handle(newEvent("F9", EventKind.REQUESTED, { request, bypass: true, issue }));
  await orch.waitIdle();
  assert.match(answers[0] ?? "", /that quote is not in what the human wrote/);
});
