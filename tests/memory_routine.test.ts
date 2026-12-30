import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { InMemorySessionStore } from "../src/brains/sessions.ts";
import { Changes } from "../src/chat/changes.ts";
import { FakeChatHumans } from "../src/chat/humans.ts";
import { type BrainResult, newBrainResult, Role } from "../src/core/domain.ts";
import { Secrets } from "../src/core/secrets.ts";
import { UiLog } from "../src/core/uilog.ts";
import { Caller, Memory } from "../src/memory/index.ts";
import { Orchestrator } from "../src/orchestrator/orchestrator.ts";
import { EventKind, Gate, newEvent } from "../src/orchestrator/state.ts";
import { EventStore, FeatureChats } from "../src/orchestrator/store.ts";
import { NEVER_REFUSED } from "../src/repo/checks.ts";
import { Retro } from "../src/reports/retro.ts";
import { Routines } from "../src/reports/routines.ts";
import { routineCommand } from "../src/server/commands/inbox.ts";
import { Commands } from "../src/server/commands/index.ts";
import { memoryCommands } from "../src/server/commands/memory.ts";
import { retroCommands } from "../src/server/commands/retro.ts";
import { lobbyDependencies, temporaryFolder, WEB_OWNER_CALL } from "./support/helpers.ts";

interface RoutineRig {
  readonly routines: Routines;
  readonly notes: string[];
  readonly commands: Commands;
  readonly said: string[];
}

const DEV = new Caller("developer", { chat: "web:1" });
const FEATURE_A = "aaaaaaaa";

function graph(tmp: string, notes = false, now?: () => number): Memory {
  const repo = path.join(tmp, "repo");
  mkdirSync(path.join(repo, "src"), { recursive: true });
  writeFileSync(path.join(repo, "src", "api.py"), "LIMIT = 10\n", "utf-8");
  return new Memory(path.join(tmp, "memory.db"), repo, notes ? path.join(tmp, "notes") : null, {
    now,
  });
}

function linted(tmp: string): Memory {
  let clock = Date.now() / 1000;
  const memory = graph(tmp, true, () => clock);
  const human = new Caller("human", { chat: "web:1" });
  memory.agents.remember(DEV, {
    text: "LIMIT is 10",
    kind: "project",
    about: ["src/api.py"],
    source: "read",
  });
  writeFileSync(path.join(tmp, "repo", "src", "api.py"), "LIMIT = 20\n", "utf-8");
  const say = (text: string, kind: string, about: string): void => {
    memory.agents.remember(human, { text, kind, about: [about], source: "inferred" });
  };
  say("Billing runs nightly", "project", "billing");
  say("billing runs nightly!", "project", "billing");
  say("PDF is built in a queue", "project", "pdf export");
  say("PDF fonts are embedded", "project", "pdf exports");
  clock -= 31 * 86400;
  say("Vendor allows ten calls a second", "reference", "vendor");
  clock += 31 * 86400;
  say("Staging is slow on Mondays", "project", "staging");
  const who = new Caller("software-engineer", {
    feature: FEATURE_A,
    task: "api",
    writesWaitForGate: true,
  });
  memory.agents.remember(DEV, {
    text: "Cache lives in Redis",
    kind: "project",
    about: ["cache"],
    source: "inferred",
  });
  memory.agents.forget(who, 8, "gone");
  memory.harness.settle(FEATURE_A, "api", { approved: true, human: false });
  mkdirSync(path.join(tmp, "notes"), { recursive: true });
  writeFileSync(path.join(tmp, "notes", "api.md"), "The limit is in `src/api.py`.\n", "utf-8");
  return memory;
}

test("test_retro_apply_records_the_fact_even_when_develop_does_nothing", async () => {
  const tmp = temporaryFolder();
  const memory = graph(tmp);
  const store = new EventStore();
  for (const fid of ["f1", "f2"]) {
    store.append(newEvent(fid, EventKind.REQUESTED, { request: "r" }));
    const spec = { title: "T", userStories: ["s"], acceptanceCriteria: [], questions: [] };
    store.append(
      newEvent(fid, EventKind.AGENT_FINISHED, {
        role: Role.BUSINESS_ANALYST,
        output: spec,
        costUsd: 0,
      }),
    );
    store.append(newEvent(fid, EventKind.REJECTED, { gate: Gate.SPEC, reason: "lint drift" }));
  }
  const orch = new Orchestrator(
    store,
    new FakeBrain(),
    new InMemorySessionStore(),
    new FakeChatHumans(),
    null,
    { ...lobbyDependencies(), memory },
  );
  const pattern = { kind: "check", problem: "lint drift", seen: 1, proposal: "run ruff" };
  const changes = new Changes({
    databaseFile: ":memory:",
    stateDir: tmp,
    repoDir: tmp,
    host: new FakeChatHumans(),
    refusal: NEVER_REFUSED,
  });
  const retro = new Retro(
    orch,
    new FakeBrain(
      newBrainResult({ sessionId: "s", text: "", structured: { patterns: [pattern] } }),
    ),
    tmp,
    changes,
  );
  await retro.report();
  const asked: string[] = [];
  const develop = async (_chat: string, text: string): Promise<void> => {
    asked.push(text);
  };
  const say = async (): Promise<void> => {};
  const commands = new Commands([retroCommands(orch, retro, changes, memory, develop)], say);
  await commands.run("/retro apply 1", { ...WEB_OWNER_CALL, chat: "web:1" });
  assert.ok(asked.length > 0);
  const out = memory.agents.recall(DEV, { query: "run ruff" });
  assert.ok(out.includes("the human chose to add this check: run ruff (problem: lint drift)"));
});

function memoryRoutine(tmp: string, brain: FakeBrain, memory: Memory): RoutineRig {
  const orch = new Orchestrator(
    new EventStore(),
    brain,
    new InMemorySessionStore(),
    new FakeChatHumans(),
    null,
    { ...lobbyDependencies(), memory },
  );
  const notes: string[] = [];
  const routines = new Routines(
    path.join(tmp, "routines.json"),
    path.join(tmp, "repo"),
    brain,
    orch,
    {
      memory,
      links: new FeatureChats(),
      secrets: Secrets.inHome(temporaryFolder()),
      refusal: NEVER_REFUSED,
      notify: (text: string): number => notes.push(text),
    },
  );
  const said: string[] = [];
  const say = async (_chat: string, text: string): Promise<void> => {
    said.push(text);
  };
  const commands = new Commands([memoryCommands(new UiLog(), memory, null, [])], say);
  return { routines, notes, commands, said };
}

const done = (structured: unknown): BrainResult =>
  newBrainResult({ sessionId: "s", text: "", structured, costUsd: 0.01 });

test("test_the_memory_routine_proposes_applies_and_asks_nothing_of_a_clean_memory", async () => {
  const dir = temporaryFolder();
  const memory = linted(dir);
  const out = {
    new: true,
    report: "2 duplicates",
    proposals: [{ op: "retire", ids: ["#1"], text: "", why: "duplicate" }],
  };
  const brain = new FakeBrain(done(out));
  const { routines, notes, commands, said } = memoryRoutine(dir, brain, memory);

  assert.ok((await routineCommand(routines, "memory daily 08:00")).includes("added"));
  const [added] = routines.status();
  assert.ok(added.kind === "memory" && added.model);
  assert.ok((await routineCommand(routines, `run ${added.id}`)).includes("routine"));
  await commands.run("/memory apply 1", { ...WEB_OWNER_CALL, chat: "web:1" });

  assert.ok(notes[0].includes("2 duplicates") && notes[0].includes("1. retire #1: duplicate"));
  assert.ok(notes[0].endsWith("/memory apply <n> applies one."));
  const request = brain.requests[0];
  assert.ok(
    request.instruction.includes("#1 project: LIMIT is 10") &&
      request.instruction.includes("Propose at most 10"),
  );
  assert.ok(request.access.tools.length > 0 && !request.access.tools.includes("Bash"));
  assert.ok((said.at(-1) as string).startsWith("applied 1"));
  {
    const tmp = temporaryFolder();
    const brain = new FakeBrain();
    const { routines, notes } = memoryRoutine(tmp, brain, graph(tmp));

    await routineCommand(routines, "memory daily 08:00 haiku");
    assert.ok(
      (await routineCommand(routines, `run ${routines.status()[0].id}`)).includes("nothing new"),
    );

    assert.deepEqual(brain.requests, []);
    assert.deepEqual(notes, []);
  }
  {
    const tmp = temporaryFolder();
    const memory = graph(tmp);
    const human = new Caller("human", { chat: "web:1" });
    const say = (text: string, topic: string): void => {
      memory.agents.remember(human, { text, kind: "project", about: [topic], source: "inferred" });
    };
    say("PDF is built in a queue", "PDF export");
    say("PDF fonts are embedded", "pdf exports");
    const brain = new FakeBrain(done({ new: false, report: "", proposals: [] }));
    const { routines } = memoryRoutine(tmp, brain, memory);

    await routineCommand(routines, "memory daily 08:00");
    await routineCommand(routines, `run ${routines.status()[0].id}`);

    const asked = brain.requests[0].instruction;
    assert.ok(asked.includes("close topics PDF export | pdf exports"));
    assert.ok(
      asked.includes("#1 project: PDF is built") && asked.includes("#2 project: PDF fonts"),
    );
  }
});
