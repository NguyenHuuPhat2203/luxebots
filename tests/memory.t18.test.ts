import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { ClaudeAuth } from "../src/auth.ts";
import { FakeBrain } from "../src/brain.ts";
import type { Context } from "../src/context.ts";
import { type BrainResult, newBrainResult, Role } from "../src/domain.ts";
import { Graph, Who } from "../src/memory.ts";
import { FakeHumanChannel } from "../src/orchestrator/ports.ts";
import { Orchestrator } from "../src/orchestrator/service.ts";
import { EventKind, Gate, newEvent } from "../src/orchestrator/state.ts";
import { EventStore, Links } from "../src/orchestrator/store.ts";
import type { Roster } from "../src/roster.ts";
import { Routines } from "../src/routines.ts";
import { InMemorySessionStore } from "../src/sessions.ts";
import { Settings } from "../src/settings.ts";
import { Steer } from "../src/steer.ts";
import { Commands } from "../src/ui/commands.ts";
import { tmpDir } from "./helpers.ts";

const DEV = new Who("developer", { chat: "web:1" });
const A = "aaaaaaaa";

function graph(tmp: string, notes = false): Graph {
  const repo = path.join(tmp, "repo");
  mkdirSync(path.join(repo, "src"), { recursive: true });
  writeFileSync(path.join(repo, "src", "api.py"), "LIMIT = 10\n", "utf-8");
  return new Graph(path.join(tmp, "memory.db"), repo, notes ? path.join(tmp, "notes") : null);
}

function linted(tmp: string): Graph {
  const g = graph(tmp, true);
  const h = new Who("human", { chat: "web:1" });
  g.agents.remember(DEV, "LIMIT is 10", "project", ["src/api.py"], "read"); // 1: goes stale
  writeFileSync(path.join(tmp, "repo", "src", "api.py"), "LIMIT = 20\n", "utf-8");
  g.agents.remember(h, "Billing runs nightly", "project", ["billing"], "inferred"); // 2
  g.agents.remember(h, "billing runs nightly!", "project", ["billing"], "inferred"); // 3: duplicate of 2
  g.agents.remember(h, "PDF is built in a queue", "project", ["pdf export"], "inferred"); // 4
  g.agents.remember(h, "PDF fonts are embedded", "project", ["pdf exports"], "inferred"); // 5
  g.agents.remember(h, "Vendor allows ten calls a second", "reference", ["vendor"], "inferred"); // 6
  const db = new DatabaseSync(path.join(tmp, "memory.db"));
  db.prepare("UPDATE fact SET used_at = ? WHERE id = 6").run(Date.now() / 1000 - 31 * 86400);
  db.close();
  g.agents.remember(h, "Staging is slow on Mondays", "project", ["staging"], "inferred"); // 7
  const who = new Who("software-engineer", { feature: A, task: "api", pending: true });
  g.agents.remember(DEV, "Cache lives in Redis", "project", ["cache"], "inferred"); // 8
  g.agents.forget(who, 8, "gone");
  g.harness.settle(A, "api", { approved: true, human: false }); // the gate passed on its own: waits for a human
  mkdirSync(path.join(tmp, "notes"), { recursive: true });
  writeFileSync(path.join(tmp, "notes", "api.md"), "The limit is in `src/api.py`.\n", "utf-8");
  return g;
}

const none = null as never;

test("test_steer_apply_records_the_fact_even_when_develop_does_nothing", async () => {
  const tmp = tmpDir();
  const g = graph(tmp);
  const store = new EventStore();
  for (const fid of ["f1", "f2"]) {
    store.append(newEvent(fid, EventKind.REQUESTED, { request: "r" }));
    const spec = { title: "T", user_stories: ["s"], acceptance_criteria: [], questions: [] };
    store.append(
      newEvent(fid, EventKind.AGENT_FINISHED, {
        role: Role.BUSINESS_ANALYST,
        output: spec,
        cost_usd: 0,
      }),
    );
    store.append(newEvent(fid, EventKind.REJECTED, { gate: Gate.SPEC, reason: "lint drift" }));
  }
  const orch = new Orchestrator(
    store,
    new FakeBrain(),
    new InMemorySessionStore(),
    new FakeHumanChannel(),
    {},
    { memory: g },
  );
  const pattern = { kind: "check", problem: "lint drift", seen: 1, proposal: "run ruff" };
  const steer = new Steer(
    orch,
    new FakeBrain(
      newBrainResult({ session_id: "s", text: "", structured: { patterns: [pattern] } }),
    ),
    tmp,
  );
  await steer.report();
  const asked: string[] = [];
  const develop = async (_chat: string, text: string): Promise<void> => {
    asked.push(text);
  };
  const say = async (): Promise<void> => {};
  const cmds = new Commands(
    none as ClaudeAuth,
    none as Settings,
    none as Roster,
    g,
    none as Context,
    orch,
    say,
    () => {},
    {
      steer,
      develop,
    },
  );
  await cmds.run("/steer apply 1", "web:1");
  assert.ok(asked.length > 0);
  const out = g.agents.recall(DEV, "run ruff");
  assert.ok(out.includes("the human chose to add this check: run ruff (problem: lint drift)"));
});

function memoryRoutine(tmp: string, brain: FakeBrain, g: Graph) {
  const orch = new Orchestrator(
    new EventStore(),
    brain,
    new InMemorySessionStore(),
    new FakeHumanChannel(),
    {},
    { memory: g },
  );
  const notes: string[] = [];
  const rs = new Routines(
    path.join(tmp, "routines.json"),
    path.join(tmp, "repo"),
    brain,
    orch,
    g,
    new Links(),
    (t) => notes.push(t),
  );
  const said: string[] = [];
  const say = async (_chat: string, text: string): Promise<void> => {
    said.push(text);
  };
  const cmds = new Commands(
    none as ClaudeAuth,
    new Settings(path.join(tmp, "s.json")),
    none as Roster,
    g,
    none as Context,
    orch,
    say,
    () => {},
  );
  return { rs, notes, cmds, said };
}

const done = (structured: unknown): BrainResult =>
  newBrainResult({ session_id: "s", text: "", structured, cost_usd: 0.01 });

test("test_the_memory_routine_proposes_and_apply_carries_one_out", async () => {
  const dir = tmpDir();
  const g = linted(dir);
  const out = {
    new: true,
    report: "2 duplicates",
    proposals: [{ op: "retire", ids: ["#1"], text: "", why: "duplicate" }],
  };
  const brain = new FakeBrain(done(out));
  const { rs, notes, cmds, said } = memoryRoutine(dir, brain, g);

  assert.ok((await rs.command("memory daily 08:00")).includes("added"));
  assert.ok(rs.list[0].memory && rs.list[0].model);
  assert.ok((await rs.command(`run ${rs.list[0].id}`)).includes("routine"));
  await cmds.run("/memory apply 1", "web:1");

  assert.ok(notes[0].includes("2 duplicates") && notes[0].includes("1. retire #1: duplicate"));
  assert.ok(notes[0].endsWith("/memory apply <n> applies one."));
  const request = brain.requests[0];
  assert.ok(
    request.instruction.includes("#1 project: LIMIT is 10") &&
      request.instruction.includes("Propose at most 10"),
  );
  assert.ok(request.tools.length > 0 && !request.tools.includes("Bash"));
  assert.ok((said.at(-1) as string).startsWith("applied 1"));
});

test("test_the_memory_routine_asks_nothing_of_a_clean_memory", async () => {
  const tmp = tmpDir();
  const brain = new FakeBrain();
  const { rs, notes } = memoryRoutine(tmp, brain, graph(tmp));

  await rs.command("memory daily 08:00 haiku");
  assert.ok((await rs.command(`run ${rs.list[0].id}`)).includes("nothing new"));

  assert.deepEqual(brain.requests, []);
  assert.deepEqual(notes, []);
});

test("test_the_memory_routine_shows_the_model_the_facts_of_close_topics", async () => {
  const tmp = tmpDir();
  const g = graph(tmp);
  const h = new Who("human", { chat: "web:1" });
  g.agents.remember(h, "PDF is built in a queue", "project", ["PDF export"], "inferred");
  g.agents.remember(h, "PDF fonts are embedded", "project", ["pdf exports"], "inferred");
  const brain = new FakeBrain(done({ new: false, report: "", proposals: [] }));
  const { rs } = memoryRoutine(tmp, brain, g);

  await rs.command("memory daily 08:00");
  await rs.command(`run ${rs.list[0].id}`);

  const asked = brain.requests[0].instruction;
  assert.ok(asked.includes("close topics PDF export | pdf exports"));
  assert.ok(asked.includes("#1 project: PDF is built") && asked.includes("#2 project: PDF fonts"));
});
