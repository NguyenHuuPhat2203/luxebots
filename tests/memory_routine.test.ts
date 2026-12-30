import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { InMemorySessionStore } from "../src/brains/sessions.ts";
import { Changes } from "../src/chat/changes.ts";
import { FakeChatHumans } from "../src/chat/humans.ts";
import { type BrainResult, newBrainResult, Role } from "../src/core/domain.ts";
import { UiLog } from "../src/core/uilog.ts";
import { Caller, Memory } from "../src/memory/index.ts";
import { Orchestrator } from "../src/orchestrator/orchestrator.ts";
import { EventKind, Gate, newEvent } from "../src/orchestrator/state.ts";
import { EventStore, Links } from "../src/orchestrator/store.ts";
import { Retro } from "../src/reports/retro.ts";
import { Routines } from "../src/reports/routines.ts";
import { routineCommand } from "../src/server/commands/inbox.ts";
import { Commands } from "../src/server/commands/index.ts";
import { memoryCommands } from "../src/server/commands/memory.ts";
import { retroCommands } from "../src/server/commands/retro.ts";
import { lobbyDeps, tmpDir, WEB_OWNER_CALL } from "./support/helpers.ts";

const DEV = new Caller("developer", { chat: "web:1" });
const A = "aaaaaaaa";

function graph(tmp: string, notes = false, now?: () => number): Memory {
  const repo = path.join(tmp, "repo");
  mkdirSync(path.join(repo, "src"), { recursive: true });
  writeFileSync(path.join(repo, "src", "api.py"), "LIMIT = 10\n", "utf-8");
  return new Memory(path.join(tmp, "memory.db"), repo, notes ? path.join(tmp, "notes") : null, {
    now,
  });
}

function linted(tmp: string): Memory {
  let t = Date.now() / 1000; // the memory's clock: a fact said 31 days ago is a fact said when it read so
  const g = graph(tmp, true, () => t);
  const h = new Caller("human", { chat: "web:1" });
  g.agents.remember(DEV, {
    text: "LIMIT is 10",
    kind: "project",
    about: ["src/api.py"],
    source: "read",
  }); // 1: goes stale
  writeFileSync(path.join(tmp, "repo", "src", "api.py"), "LIMIT = 20\n", "utf-8");
  const say = (text: string, kind: string, about: string) =>
    g.agents.remember(h, { text, kind, about: [about], source: "inferred" });
  say("Billing runs nightly", "project", "billing"); // 2
  say("billing runs nightly!", "project", "billing"); // 3: duplicate of 2
  say("PDF is built in a queue", "project", "pdf export"); // 4
  say("PDF fonts are embedded", "project", "pdf exports"); // 5
  t -= 31 * 86400;
  say("Vendor allows ten calls a second", "reference", "vendor"); // 6
  t += 31 * 86400;
  say("Staging is slow on Mondays", "project", "staging"); // 7
  const who = new Caller("software-engineer", { feature: A, task: "api", gated: true });
  g.agents.remember(DEV, {
    text: "Cache lives in Redis",
    kind: "project",
    about: ["cache"],
    source: "inferred",
  }); // 8
  g.agents.forget(who, 8, "gone");
  g.harness.settle(A, "api", { approved: true, human: false }); // the gate passed on its own: waits for a human
  mkdirSync(path.join(tmp, "notes"), { recursive: true });
  writeFileSync(path.join(tmp, "notes", "api.md"), "The limit is in `src/api.py`.\n", "utf-8");
  return g;
}

test("test_retro_apply_records_the_fact_even_when_develop_does_nothing", async () => {
  // retro apply records the fact even when develop does nothing
  const tmp = tmpDir();
  const g = graph(tmp);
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
    {},
    { ...lobbyDeps(), memory: g },
  );
  const pattern = { kind: "check", problem: "lint drift", seen: 1, proposal: "run ruff" };
  const changes = new Changes(":memory:", tmp, tmp, new FakeChatHumans());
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
  const cmds = new Commands([retroCommands(orch, retro, changes, g, develop)], say);
  await cmds.run("/retro apply 1", { ...WEB_OWNER_CALL, chat: "web:1" });
  assert.ok(asked.length > 0);
  const out = g.agents.recall(DEV, "run ruff");
  assert.ok(out.includes("the human chose to add this check: run ruff (problem: lint drift)"));
});

function memoryRoutine(tmp: string, brain: FakeBrain, g: Memory) {
  const orch = new Orchestrator(
    new EventStore(),
    brain,
    new InMemorySessionStore(),
    new FakeChatHumans(),
    {},
    { ...lobbyDeps(), memory: g },
  );
  const notes: string[] = [];
  const rs = new Routines(path.join(tmp, "routines.json"), path.join(tmp, "repo"), brain, orch, {
    memory: g,
    links: new Links(),
    notify: (t) => notes.push(t),
  });
  const said: string[] = [];
  const say = async (_chat: string, text: string): Promise<void> => {
    said.push(text);
  };
  const cmds = new Commands([memoryCommands(new UiLog(), g, null, [])], say);
  return { rs, notes, cmds, said };
}

const done = (structured: unknown): BrainResult =>
  newBrainResult({ sessionId: "s", text: "", structured, costUsd: 0.01 });

test("test_the_memory_routine_proposes_applies_and_asks_nothing_of_a_clean_memory", async () => {
  // the memory routine proposes and apply carries one out
  const dir = tmpDir();
  const g = linted(dir);
  const out = {
    new: true,
    report: "2 duplicates",
    proposals: [{ op: "retire", ids: ["#1"], text: "", why: "duplicate" }],
  };
  const brain = new FakeBrain(done(out));
  const { rs, notes, cmds, said } = memoryRoutine(dir, brain, g);

  assert.ok((await routineCommand(rs, "memory daily 08:00")).includes("added"));
  const [added] = rs.status();
  assert.ok(added.kind === "memory" && added.model);
  assert.ok((await routineCommand(rs, `run ${added.id}`)).includes("routine"));
  await cmds.run("/memory apply 1", { ...WEB_OWNER_CALL, chat: "web:1" });

  assert.ok(notes[0].includes("2 duplicates") && notes[0].includes("1. retire #1: duplicate"));
  assert.ok(notes[0].endsWith("/memory apply <n> applies one."));
  const request = brain.requests[0];
  assert.ok(
    request.instruction.includes("#1 project: LIMIT is 10") &&
      request.instruction.includes("Propose at most 10"),
  );
  assert.ok(request.tools.length > 0 && !request.tools.includes("Bash"));
  assert.ok((said.at(-1) as string).startsWith("applied 1"));
  // the memory routine asks nothing of a clean memory
  {
    const tmp = tmpDir();
    const brain = new FakeBrain();
    const { rs, notes } = memoryRoutine(tmp, brain, graph(tmp));

    await routineCommand(rs, "memory daily 08:00 haiku");
    assert.ok((await routineCommand(rs, `run ${rs.status()[0].id}`)).includes("nothing new"));

    assert.deepEqual(brain.requests, []);
    assert.deepEqual(notes, []);
  }
  // the memory routine shows the model the facts of close topics
  {
    const tmp = tmpDir();
    const g = graph(tmp);
    const h = new Caller("human", { chat: "web:1" });
    const say = (text: string, topic: string) =>
      g.agents.remember(h, { text, kind: "project", about: [topic], source: "inferred" });
    say("PDF is built in a queue", "PDF export");
    say("PDF fonts are embedded", "pdf exports");
    const brain = new FakeBrain(done({ new: false, report: "", proposals: [] }));
    const { rs } = memoryRoutine(tmp, brain, g);

    await routineCommand(rs, "memory daily 08:00");
    await routineCommand(rs, `run ${rs.status()[0].id}`);

    const asked = brain.requests[0].instruction;
    assert.ok(asked.includes("close topics PDF export | pdf exports"));
    assert.ok(
      asked.includes("#1 project: PDF is built") && asked.includes("#2 project: PDF fonts"),
    );
  }
});
