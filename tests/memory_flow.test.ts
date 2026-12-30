import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { InMemorySessionStore } from "../src/brains/sessions.ts";
import { FakeChatHumans } from "../src/chat/humans.ts";
import { newBrainResult, Role } from "../src/core/domain.ts";
import { BRIEF_HEAD, Caller, Memory, NOTHING_RECALLED, PENDING_HEAD } from "../src/memory/index.ts";
import { Orchestrator } from "../src/orchestrator/orchestrator.ts";
import { EventKind, Gate, newEvent } from "../src/orchestrator/state.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import { lobbyDeps, newLobby, noWait, tmpDir } from "./support/helpers.ts";

const SPEC = {
  title: "T",
  userStories: ["s"],
  acceptanceCriteria: [{ text: "ac1", verify: "read" }],
  questions: [],
};
const API = {
  id: "api",
  role: "software-engineer",
  instruction: "api",
  dependsOn: [],
  files: ["api.py"],
};
const ONE_TASK = { tasks: [API] };
const CHANGE = { status: "changed", summary: "done" };
const PASS = { findings: [], unverified: [], summary: "correct" };

const DEV = new Caller("developer", { chat: "web:1" });
const A = "aaaaaaaa";

/** Rows of a query as arrays (`fetchall()`), read through a second connection to the memory file. */
function q(tmp: string, sql: string): unknown[][] {
  const db = new DatabaseSync(path.join(tmp, "memory.db"));
  try {
    return db
      .prepare(sql)
      .all()
      .map((row) => Object.values(row));
  } finally {
    db.close();
  }
}

/** An orchestrator over a project with its memory; its retries do not wait. */
function flow(tmp: string, brain: FakeBrain, file = "memory.db", store?: EventStore) {
  const repos = Object.fromEntries(
    [Role.SOFTWARE_ENGINEER, Role.TECH_LEAD, Role.BUSINESS_ANALYST].map((r) => [r, tmp]),
  );
  const memory = new Memory(path.join(tmp, file), tmp);
  const human = new FakeChatHumans();
  const orch = new Orchestrator(
    store ?? new EventStore(path.join(tmp, "events.db")),
    brain,
    new InMemorySessionStore(),
    human,
    repos,
    { ...lobbyDeps(), memory, sleep: noWait },
  );
  return { orch, memory, human };
}

const results = (...outputs: unknown[]) =>
  outputs.map((o, i) =>
    newBrainResult({ sessionId: `s${i}`, text: "", structured: o, costUsd: 0.1 }),
  );

test("test_gate_decisions_reach_a_coder_and_the_gate_slip", async () => {
  // a coder hears why a change to its file was rejected before
  const brain = new FakeBrain(...results(SPEC, ONE_TASK, CHANGE, PASS, PASS));
  const { orch, memory: g } = flow(tmpDir(), brain);
  g.harness.feature(A, "Old");
  g.harness.planned(A, [["api", "software-engineer", ["api.py"]]]);
  g.harness.decided(
    A,
    0,
    {
      gate: "change",
      task: "api",
      approved: false,
      by: "human",
      reason: "do not call the API in the loop",
    },
    ["api.py"],
  );

  const req = { request: "r", bypass: true };
  await orch.handle(newEvent("F5", EventKind.REQUESTED, req));
  await orch.waitIdle();

  const se = brain.requests[2];
  assert.ok(
    se.instruction.includes(BRIEF_HEAD) &&
      se.instruction.includes("do not call the API in the loop"),
  );
  assert.deepEqual(
    se.functions.map((f) => f.name),
    ["recall", "remember", "forget"],
  );
  // a bypass feature links a rejected change to its planned file
  {
    const tmp = tmpDir();
    writeFileSync(path.join(tmp, "api.py"), "LIMIT = 10\n", "utf-8");
    const brain = new FakeBrain(...results(SPEC, ONE_TASK, CHANGE, CHANGE));
    const { orch, memory } = flow(tmp, brain);

    await orch.handle(newEvent("F7", EventKind.REQUESTED, { request: "r", bypass: true }));
    await orch.waitIdle();
    await orch.decide("F7", false, { reason: "wrong endpoint", at: [Gate.CHANGE, "api"] });
    await orch.waitIdle();

    assert.ok(memory.agents.recall(DEV, "", ["api.py"]).includes("rejected: wrong endpoint"));
  }
  // the gate slip lists what the run asks to remember
  {
    const tmp = tmpDir();
    const changed = { ...CHANGE, files: ["api.py"] };
    const brain = new FakeBrain(...results(SPEC, ONE_TASK, changed, PASS, PASS));
    const { orch, memory, human } = flow(tmp, brain);
    writeFileSync(path.join(tmp, "api.py"), "x = 1\n", "utf-8");
    memory.agents.remember(
      new Caller("software-engineer", { feature: "F7", task: "api", gated: true }),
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
    await orch.decide("F7", true, { at: [Gate.CHANGE, "api"] });
    await orch.waitIdle();

    assert.deepEqual(q(tmp, "SELECT state, confirmed FROM fact"), [["kept", 1]]);
  }
});

test("test_gate_answers_reach_the_memory_and_a_restart_rebuilds_them_without_old_gates_or_deleted_decisions", async () => {
  // gate answers reach the memory and a restart rebuilds them
  const tmp = tmpDir();
  const changed = { ...CHANGE, files: ["api.py"] };
  const brain = new FakeBrain(...results(SPEC, ONE_TASK, changed, changed));
  const store = new EventStore(path.join(tmp, "events.db"));
  const { orch, memory } = flow(tmp, brain, "memory.db", store);

  await orch.handle(newEvent("F6", EventKind.REQUESTED, { request: "r", bypass: true }));
  await orch.waitIdle();
  await orch.decide("F6", false, { reason: "wrong endpoint", at: [Gate.CHANGE, "api"] });
  await orch.waitIdle();
  assert.ok(memory.agents.recall(DEV, "wrong endpoint").includes("rejected: wrong endpoint"));

  const brain2 = new FakeBrain(...results(SPEC, ONE_TASK, changed));
  const second = flow(tmp, brain2, "memory2.db", store);
  await second.orch.resume();
  assert.ok(
    second.memory.agents.recall(DEV, "wrong endpoint").includes("rejected: wrong endpoint"),
  );

  await second.orch.restart("F6");
  assert.equal(second.memory.agents.recall(DEV, "wrong endpoint"), NOTHING_RECALLED);
  await second.orch.waitIdle();
  // a restart does not settle old gates again
  {
    const tmp = tmpDir();
    const changed = { ...CHANGE, files: ["api.py"] };
    const brain = new FakeBrain(...results(SPEC, ONE_TASK, changed));
    const { orch, memory: g } = flow(tmp, brain);

    await orch.handle(newEvent("F8", EventKind.REQUESTED, { request: "r", bypass: true }));
    await orch.waitIdle();
    await orch.decide("F8", false, { reason: "no", at: [Gate.CHANGE, "api"] });
    await orch.waitIdle();

    writeFileSync(path.join(tmp, "api.py"), "x = 1\n", "utf-8");
    const who = new Caller("software-engineer", { feature: "F8", task: "api", gated: true });
    assert.equal(
      g.agents
        .remember(who, {
          text: "the client retries twice",
          kind: "project",
          about: ["api.py"],
          source: "inferred",
        })
        .text.slice(0, 2),
      "re",
    );
    assert.ok(g.fresh); // a replay into this graph, as on its first open
    orch.rememberAll();
    assert.deepEqual(q(tmp, "SELECT state FROM fact WHERE text LIKE 'the client%'"), [["pending"]]);
  }
  // a decision the human deleted stays gone after a restart
  {
    const tmp = tmpDir();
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
    await orch.decide("F9", false, { reason: "wrong endpoint", at: [Gate.CHANGE, "api"] });
    await orch.waitIdle();

    const g = memory;
    const [fact] = q(tmp, "SELECT id FROM fact WHERE text LIKE '%wrong endpoint%'").map(
      (r) => r[0],
    );
    assert.equal(g.human.rm(fact as number).text, `deleted #${fact}`);
    const again = flow(tmp, new FakeBrain(), "memory.db", store);
    assert.ok(!again.memory.fresh);
    again.orch.rememberAll();
    assert.equal(again.memory.agents.recall(DEV, "wrong endpoint"), NOTHING_RECALLED);
  }
});

const ROUTE = {
  department: "it-department",
  model: "sonnet",
  effort: "medium",
  flow: "none",
  featureId: "",
  approved: false,
  reason: "",
};

test("test_the_lobby_developer_can_remember_and_is_told_what_is_known", async () => {
  // the lobby developer can remember and is told what is known
  const brain = new FakeBrain(
    newBrainResult({ sessionId: "s-r", text: "", structured: ROUTE }),
    newBrainResult({ sessionId: "s-dev", text: "done" }),
  );
  const human = new FakeChatHumans();
  const sessions = new InMemorySessionStore();
  const g = new Memory(path.join(tmpDir(), "memory.db"), null);
  const orch = new Orchestrator(
    new EventStore(),
    brain,
    sessions,
    human,
    {},
    { ...lobbyDeps(), memory: g },
  );
  const lobby = newLobby(orch, brain, sessions, human, {
    ...lobbyDeps(),
    memory: g,
  });
  g.agents.remember(new Caller("developer", { chat: "web:0" }), {
    text: "PDF export uses wkhtmltopdf",
    kind: "project",
    about: ["PDF export"],
    source: "inferred",
  });

  lobby.say("why does the PDF export look wrong", { chat: "web:1" });
  await orch.waitIdle();

  const dev = brain.requests[1];
  const names = new Set(dev.functions.map((f) => f.name));
  for (const n of ["recall", "remember", "forget"]) assert.ok(names.has(n), n);
  assert.ok(dev.instruction.includes("PDF export uses wkhtmltopdf"));
});
