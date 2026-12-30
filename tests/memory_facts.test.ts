import assert from "node:assert/strict";
import { mkdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { skillWriter } from "../src/agents/lobby_agents.ts";
import { Entities } from "../src/memory/entities.ts";
import { Facts } from "../src/memory/facts.ts";
import { Caller, Memory } from "../src/memory/index.ts";
import { MemoryStore } from "../src/memory/memory_store.ts";
import { temporaryFolder } from "./support/helpers.ts";

function query(tmp: string, sql: string, ...parameters: (string | number)[]): unknown[][] {
  const database = new DatabaseSync(path.join(tmp, "memory.db"));
  try {
    return rows(database, sql, ...parameters);
  } finally {
    database.close();
  }
}

const FEATURE_A = "aaaaaaaa";
const FEATURE_B = "bbbbbbbb";
const DEVELOPER = new Caller("developer", { chat: "web:1" });

function graph(tmp: string): Memory {
  const repo = path.join(tmp, "repo");
  mkdirSync(path.join(repo, "src"), { recursive: true });
  writeFileSync(path.join(repo, "src", "api.py"), "LIMIT = 10\n", "utf-8");
  return new Memory(path.join(tmp, "memory.db"), repo);
}

function retiring(tmp: string): number[] {
  return query(tmp, "SELECT id FROM fact WHERE retiring IS NOT NULL").map((r) => Number(r[0]));
}

function rows(
  database: DatabaseSync,
  sql: string,
  ...parameters: (string | number)[]
): unknown[][] {
  return database
    .prepare(sql)
    .all(...parameters)
    .map((row) => Object.values(row));
}

test("test_retirements_are_cleared_or_handed_to_the_human", () => {
  const tmp = temporaryFolder();
  const memory = graph(tmp);
  memory.harness.recordFeature(FEATURE_A, "Export PDF");
  memory.harness.recordFeature(FEATURE_B, "Faster export");
  memory.agents.remember(DEVELOPER, {
    text: "LIMIT is 10",
    kind: "project",
    about: ["src/api.py:1"],
    source: "read",
  });
  const writer = new Caller("software-engineer", {
    feature: FEATURE_A,
    task: "t1",
    writesWaitForGate: true,
  });
  memory.agents.remember(writer, {
    text: "limit is raised",
    kind: "project",
    about: ["src/api.py"],
    source: "read",
  });
  const asker = new Caller("software-engineer", {
    feature: FEATURE_B,
    task: "t1",
    writesWaitForGate: true,
  });
  memory.agents.forget(asker, 1, "the limit moved", 2);
  assert.deepEqual(retiring(tmp), [1]);
  memory.harness.dropFeature(FEATURE_A);
  assert.deepEqual(retiring(tmp), []);
  assert.deepEqual(memory.human.unownedRequests(), []);
  const { store, entities, facts } = core(temporaryFolder());
  const about = new Map<string, number | null>([[entities.resolve("billing").entity, null]]);
  const rec = {
    text: "t",
    kind: "project" as const,
    source: "inferred" as const,
    role: "r",
    writtenAt: 1,
    state: "kept" as const,
    confirmed: false,
  };
  const id = facts.add(rec, about);
  const who = new Caller("software-engineer", {
    feature: FEATURE_A,
    task: "t1",
    writesWaitForGate: true,
  });
  const requested = (): unknown => store.getRequired("SELECT retiring FROM fact").retiring;
  facts.close(who, { fact: id, why: "moved", replacedBy: null, retiredAt: 5 });
  const [waiting] = facts.retireRequests(FEATURE_A, "t1");
  assert.deepEqual(facts.unowned(), []);
  facts.releaseRequest(waiting);
  assert.equal(waiting.request.feature, FEATURE_A, "the request it was handed is not changed");
  assert.equal(
    requested(),
    '{"feature":"","task":"t1","why":"moved","by":"software-engineer","replacedBy":null,"at":5}',
  );
  assert.deepEqual(facts.retireRequests(FEATURE_A, "t1"), []);
  assert.deepEqual(
    facts.unowned().map((w) => w.fact),
    [id],
  );
  assert.equal(facts.declineRetirement(id), true);
  assert.equal(facts.declineRetirement(id), false);
  facts.close(who, { fact: id, why: "moved", replacedBy: null, retiredAt: 5 });
  facts.clearRequests(FEATURE_B);
  assert.notEqual(requested(), null);
  facts.clearRequests(FEATURE_A);
  assert.equal(requested(), null);
});

function core(tmp: string): { store: MemoryStore; entities: Entities; facts: Facts } {
  const repo = path.join(tmp, "repo");
  mkdirSync(path.join(repo, "src"), { recursive: true });
  writeFileSync(path.join(repo, "src", "api.py"), "LIMIT = 10\n", "utf-8");
  const store = new MemoryStore(path.join(tmp, "memory.db"));
  const entities = new Entities(store, repo);
  return { store, entities, facts: new Facts(store, entities) };
}

test("test_store_transactions_and_entity_lookups_fail_loudly_or_never_create", () => {
  const { store } = core(temporaryFolder());
  store.run("INSERT INTO entity(id, kind, name) VALUES ('topic:a', 'topic', 'a')");
  const row = store.getRequired("SELECT name FROM entity WHERE id = ?", "topic:a");
  assert.equal(row.name, "a");
  assert.throws(
    () => store.getRequired("SELECT name FROM entity WHERE id = ?", "topic:b"),
    /no row: SELECT name FROM entity WHERE id = \? \[topic:b\]/,
  );
  const aTransactionInsideAnotherCommitsOrRollsBackWithTheOuterOne = (): void => {
    const { store } = core(temporaryFolder());
    const count = (): unknown => store.getRequired("SELECT COUNT(*) AS n FROM edge").n;
    store.transaction(() => {
      store.transaction(() => store.run("INSERT INTO edge VALUES ('a', 'r', 'b')"));
    });
    assert.equal(count(), 1);
    assert.throws(() => {
      store.transaction(() => {
        store.transaction(() => store.run("INSERT INTO edge VALUES ('c', 'r', 'd')"));
        throw new Error("boom");
      });
    }, /boom/);
    assert.equal(count(), 1);
  };
  aTransactionInsideAnotherCommitsOrRollsBackWithTheOuterOne();
  const { entities } = core(temporaryFolder());
  assert.equal(entities.find("rate limits"), null);
  assert.equal(entities.find("src/api.py"), null, "a file is an entity once something is about it");
  assert.deepEqual(entities.resolve("src/api.py:7"), { entity: "file:src/api.py", line: 7 });
  assert.deepEqual(entities.find("src/api.py"), { entity: "file:src/api.py", line: null });
  assert.deepEqual(entities.resolve("Rate  Limits"), { entity: "topic:rate limits", line: null });
  assert.deepEqual(entities.find("rate-limits"), { entity: "topic:rate limits", line: null });
  assert.equal(entities.find("../outside.py"), null, "not this repo's file: no entity");
  assert.throws(() => entities.resolve("../outside.py"), /is outside the repo/);
});

test("test_facts_are_hashed_keyed_and_a_skill_saved_again_replaces_its_old_fact", async () => {
  const { store, entities, facts } = core(temporaryFolder());
  const about = new Map<string, number | null>([
    [entities.resolve("src/api.py:3").entity, 3],
    [entities.resolve("billing").entity, 9],
  ]);
  const rec = {
    text: "t",
    kind: "project" as const,
    role: "r",
    writtenAt: 1,
    state: "kept" as const,
    confirmed: false,
  };
  const hashed = (id: number): Record<string, unknown>[] =>
    store.all("SELECT entity, line, sha FROM about WHERE fact = ? ORDER BY rowid", id);
  const read = hashed(facts.add({ ...rec, source: "read" }, about));
  assert.deepEqual(
    read.map((a) => [a.entity, a.line, a.sha !== null]),
    [
      ["file:src/api.py", 3, true],
      ["topic:billing", null, false],
    ],
  );
  const inferred = hashed(facts.add({ ...rec, source: "inferred" }, about))[0].sha;
  assert.equal(inferred, read[0].sha);
  for (const source of ["said", "decided"] as const) {
    assert.equal(hashed(facts.add({ ...rec, source }, about))[0].sha, null);
  }
  const found = store.all("SELECT ref FROM search WHERE search MATCH 'billing'");
  assert.ok(found.length >= 5, "the topic and every fact about it are searchable");
  const factsAddWithAKeyWritesItOnce = (): void => {
    const { store, entities, facts } = core(temporaryFolder());
    const about = new Map<string, number | null>([[entities.resolve("billing").entity, null]]);
    const rec = {
      key: "decision:x:0",
      text: "t",
      kind: "decision" as const,
      source: "decided" as const,
      role: "human",
      writtenAt: 1,
      state: "kept" as const,
      confirmed: true,
    };
    assert.equal(facts.add(rec, about), 1);
    assert.equal(facts.add(rec, about), null);
    assert.equal(store.getRequired("SELECT COUNT(*) AS n FROM fact").n, 1);
    assert.equal(store.getRequired("SELECT COUNT(*) AS n FROM about").n, 1);
  };
  factsAddWithAKeyWritesItOnce();
  const memory = graph(temporaryFolder());
  memory.harness.skillSaved("deploy-app", "first", "web:1");
  memory.harness.skillSaved("deploy-app", "second", "web:1");
  memory.harness.skillSaved("deploy-app", "third", "web:1");
  const shown = memory.human.show("skill:deploy-app");
  assert.ok(shown.includes("- #3 reference: skill deploy-app: third"));
  assert.ok(shown.includes("#1 reference: skill deploy-app: first"));
  assert.ok(shown.includes("skill saved again, replaced by #2"));
  assert.ok(shown.includes("skill saved again, replaced by #3"));
  const aSavedSkillIsAFactLinkedToItsChat = async (): Promise<void> => {
    const tmp = temporaryFolder();
    const memory = graph(tmp);
    const got: [string, string][] = [];

    const saved = (name: string, about: string): void => {
      got.push([name, about]);
      memory.harness.skillSaved(name, about, "web:1");
    };

    const save = skillWriter(tmp, saved).handler;
    const args = { name: "release-notes", description: "when releasing", body: "do it" };
    assert.equal(await save(args), "saved .claude/skills/release-notes/SKILL.md");
    assert.ok(statSync(path.join(tmp, ".claude/skills/release-notes/SKILL.md")).isFile());
    assert.deepEqual(got, [["release-notes", "when releasing"]]);
    const shown = memory.human.show("skill:release-notes");
    assert.ok(shown.includes("skill release-notes: when releasing"));
    assert.ok(shown.includes("learned_from -> web:1"));
  };
  await aSavedSkillIsAFactLinkedToItsChat();
});

test("test_context_and_lint_hold_the_ids_of_what_each_line_is_about", () => {
  const memory = graph(temporaryFolder());
  memory.harness.recordFeature(FEATURE_A, "Export PDF");
  memory.harness.recordPlan(FEATURE_A, [{ id: "api", role: "software-engineer", files: [] }]);
  for (let i = 0; i < 16; i++) {
    memory.agents.remember(DEVELOPER, {
      text: `item${i} ${"xyz".repeat(i)}`,
      kind: "project",
      about: [`task:${FEATURE_A}/api`],
      source: "inferred",
    });
  }
  const context = memory.cleanup.context(memory.cleanup.lint());
  assert.equal(context.split("\n").length, 16);
  assert.ok(context.startsWith("#1 project: item0 "));
  const contextHoldsTheFactOfATopicWhoseNameHasABar = (): void => {
    const memory = graph(temporaryFolder());
    memory.agents.remember(DEVELOPER, {
      text: "burst is five",
      kind: "project",
      about: ["rate | limit"],
      source: "inferred",
    });
    memory.agents.remember(DEVELOPER, {
      text: "window is a minute",
      kind: "project",
      about: ["rate limits"],
      source: "inferred",
    });
    const context = memory.cleanup.context(memory.cleanup.lint());
    assert.ok(context.includes("burst is five"));
    assert.ok(context.includes("window is a minute"));
  };
  contextHoldsTheFactOfATopicWhoseNameHasABar();
  const lintFindingsKeepTheIdsOfWhatEachLineIsAbout = (): void => {
    const memory = graph(temporaryFolder());
    memory.agents.remember(DEVELOPER, {
      text: "burst is five",
      kind: "project",
      about: ["rate | limit"],
      source: "inferred",
    });
    memory.agents.remember(DEVELOPER, {
      text: "window is a minute",
      kind: "project",
      about: ["rate limits"],
      source: "inferred",
    });
    assert.deepEqual(memory.cleanup.lint(), [
      {
        line: "close topics rate | limit | rate limits",
        facts: [],
        entities: ["topic:rate limit", "topic:rate limits"],
      },
    ]);
  };
  lintFindingsKeepTheIdsOfWhatEachLineIsAbout();
});
