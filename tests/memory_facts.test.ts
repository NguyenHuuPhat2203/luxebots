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
import { tmpDir } from "./support/helpers.ts";

/** Rows of a query on the graph's file, read through a second connection. */
function query(tmp: string, sql: string, ...p: (string | number)[]): unknown[][] {
  const db = new DatabaseSync(path.join(tmp, "memory.db"));
  try {
    return rows(db, sql, ...p);
  } finally {
    db.close();
  }
}

const A = "aaaaaaaa";
const B = "bbbbbbbb";
const DEV = new Caller("developer", { chat: "web:1" });

function graph(tmp: string): Memory {
  const repo = path.join(tmp, "repo");
  mkdirSync(path.join(repo, "src"), { recursive: true });
  writeFileSync(path.join(repo, "src", "api.py"), "LIMIT = 10\n", "utf-8");
  return new Memory(path.join(tmp, "memory.db"), repo);
}

/** The ids of the facts that wait to be retired. */
function retiring(tmp: string): number[] {
  return query(tmp, "SELECT id FROM fact WHERE retiring IS NOT NULL").map((r) => Number(r[0]));
}

/** Rows of a query as arrays, from a second connection to the same file. */
function rows(db: DatabaseSync, sql: string, ...p: (string | number)[]): unknown[][] {
  return db
    .prepare(sql)
    .all(...p)
    .map((row) => Object.values(row));
}

test("test_retirements_are_cleared_or_handed_to_the_human", () => {
  // dropping a feature clears retirements that pointed at its pending fact
  const tmp = tmpDir();
  const g = graph(tmp);
  g.harness.feature(A, "Export PDF");
  g.harness.feature(B, "Faster export");
  g.agents.remember(DEV, {
    text: "LIMIT is 10",
    kind: "project",
    about: ["src/api.py:1"],
    source: "read",
  }); // #1, kept
  const writer = new Caller("software-engineer", { feature: A, task: "t1", gated: true });
  g.agents.remember(writer, {
    text: "limit is raised",
    kind: "project",
    about: ["src/api.py"],
    source: "read",
  }); // #2, A's, pending
  const asker = new Caller("software-engineer", { feature: B, task: "t1", gated: true });
  g.agents.forget(asker, 1, "the limit moved", 2); // B asks to retire #1 in favour of #2
  assert.deepEqual(retiring(tmp), [1]);
  g.harness.dropFeature(A); // A is discarded: #2 is gone, so nothing may wait for it
  assert.deepEqual(retiring(tmp), []);
  assert.deepEqual(g.human.unownedRequests(), []);
  // facts hand a retirement to the human clear it or keep the fact
  const { store, entities, facts } = core(tmpDir());
  const about = new Map<string, number | null>([[entities.resolve("billing")[0], null]]);
  const rec = {
    text: "t",
    kind: "project" as const,
    source: "inferred" as const,
    role: "r",
    at: 1,
    state: "kept" as const,
    confirmed: false,
  };
  const id = facts.add(rec, about);
  const who = new Caller("software-engineer", { feature: A, task: "t1", gated: true });
  const requested = () => store.one<{ r: string | null }>("SELECT retiring AS r FROM fact").r;
  facts.close(who, id, "moved", null, 5);
  const [waiting] = facts.retireRequests(A, "t1");
  assert.deepEqual(facts.unowned(), []);
  facts.releaseRequest(waiting);
  assert.equal(waiting.request.feature, A); // the request it was handed is not changed
  assert.equal(
    requested(),
    '{"feature":"","task":"t1","why":"moved","by":"software-engineer","replacedBy":null,"at":5}',
  );
  assert.deepEqual(facts.retireRequests(A, "t1"), []);
  assert.deepEqual(
    facts.unowned().map((w) => w.fact),
    [id],
  );
  assert.equal(facts.keep(id), true);
  assert.equal(facts.keep(id), false);
  facts.close(who, id, "moved", null, 5);
  facts.clearRequests(B); // another feature's: nothing changes
  assert.notEqual(requested(), null);
  facts.clearRequests(A);
  assert.equal(requested(), null);
});

/** The core of a graph, built without it: the store, the entities of a repo and the facts. */
function core(tmp: string) {
  const repo = path.join(tmp, "repo");
  mkdirSync(path.join(repo, "src"), { recursive: true });
  writeFileSync(path.join(repo, "src", "api.py"), "LIMIT = 10\n", "utf-8");
  const store = new MemoryStore(path.join(tmp, "memory.db"));
  const entities = new Entities(store, repo);
  return { store, entities, facts: new Facts(store, entities) };
}

test("test_store_transactions_and_entity_lookups_fail_loudly_or_never_create", () => {
  // store one answers the row and fails loudly when there is none
  const { store } = core(tmpDir());
  store.run("INSERT INTO entity(id, kind, name) VALUES ('topic:a', 'topic', 'a')");
  const row = store.one<{ name: string }>("SELECT name FROM entity WHERE id = ?", "topic:a");
  assert.equal(row.name, "a");
  assert.throws(
    () => store.one("SELECT name FROM entity WHERE id = ?", "topic:b"),
    /no row: SELECT name FROM entity WHERE id = \? \[topic:b\]/,
  );
  // a transaction inside another commits or rolls back with the outer one
  {
    const { store } = core(tmpDir());
    const count = () => store.one<{ n: number }>("SELECT COUNT(*) AS n FROM edge").n;
    store.tx(() => {
      store.tx(() => store.run("INSERT INTO edge VALUES ('a', 'r', 'b')"));
    });
    assert.equal(count(), 1);
    assert.throws(() => {
      store.tx(() => {
        store.tx(() => store.run("INSERT INTO edge VALUES ('c', 'r', 'd')"));
        throw new Error("boom");
      });
    }, /boom/);
    assert.equal(count(), 1);
  }
  // entities find never makes what resolve makes
  const { entities } = core(tmpDir());
  assert.equal(entities.find("rate limits"), null);
  assert.equal(entities.find("src/api.py"), null); // a file is an entity once something is about it
  assert.deepEqual(entities.resolve("src/api.py:7"), ["file:src/api.py", 7]);
  assert.deepEqual(entities.find("src/api.py"), ["file:src/api.py", null]);
  assert.deepEqual(entities.resolve("Rate  Limits"), ["topic:rate limits", null]);
  assert.deepEqual(entities.find("rate-limits"), ["topic:rate limits", null]);
  assert.equal(entities.find("../outside.py"), null); // not this repo's file: no entity
  assert.throws(() => entities.resolve("../outside.py"), /is outside the repo/);
});

test("test_facts_are_hashed_keyed_and_a_skill_saved_again_replaces_its_old_fact", async () => {
  // facts add hashes the files of what was read or inferred and nothing else
  const { store, entities, facts } = core(tmpDir());
  const about = new Map<string, number | null>([
    [entities.resolve("src/api.py:3")[0], 3],
    [entities.resolve("billing")[0], 9],
  ]);
  const rec = {
    text: "t",
    kind: "project" as const,
    role: "r",
    at: 1,
    state: "kept" as const,
    confirmed: false,
  };
  const hashed = (id: number) =>
    store.all<{ entity: string; line: number | null; sha: string | null }>(
      "SELECT entity, line, sha FROM about WHERE fact = ? ORDER BY rowid",
      id,
    );
  const read = hashed(facts.add({ ...rec, source: "read" }, about));
  assert.deepEqual(
    read.map((a) => [a.entity, a.line, a.sha !== null]),
    [
      ["file:src/api.py", 3, true],
      ["topic:billing", null, false], // a line belongs to a file only
    ],
  );
  const inferred = hashed(facts.add({ ...rec, source: "inferred" }, about))[0].sha;
  assert.equal(inferred, read[0].sha);
  for (const source of ["said", "decided"] as const) {
    assert.equal(hashed(facts.add({ ...rec, source }, about))[0].sha, null);
  }
  const found = store.all<{ ref: string }>("SELECT ref FROM search WHERE search MATCH 'billing'");
  assert.ok(found.length >= 5); // the topic and every fact about it are searchable
  // facts add with a key writes it once
  {
    const { store, entities, facts } = core(tmpDir());
    const about = new Map<string, number | null>([[entities.resolve("billing")[0], null]]);
    const rec = {
      key: "decision:x:0",
      text: "t",
      kind: "decision" as const,
      source: "decided" as const,
      role: "human",
      at: 1,
      state: "kept" as const,
      confirmed: true,
    };
    assert.equal(facts.add(rec, about), 1);
    assert.equal(facts.add(rec, about), null);
    assert.equal(store.one<{ n: number }>("SELECT COUNT(*) AS n FROM fact").n, 1);
    assert.equal(store.one<{ n: number }>("SELECT COUNT(*) AS n FROM about").n, 1);
  }
  // a skill saved again retires the older fact and not the new one
  const g = graph(tmpDir());
  g.harness.skillSaved("deploy-app", "first", "web:1");
  g.harness.skillSaved("deploy-app", "second", "web:1");
  g.harness.skillSaved("deploy-app", "third", "web:1");
  const shown = g.human.show("skill:deploy-app");
  assert.ok(shown.includes("- #3 reference: skill deploy-app: third"));
  assert.ok(shown.includes("#1 reference: skill deploy-app: first"));
  assert.ok(shown.includes("skill saved again, replaced by #2"));
  assert.ok(shown.includes("skill saved again, replaced by #3"));
  // a saved skill is a fact linked to its chat
  {
    const tmp = tmpDir();
    const g = graph(tmp);
    const got: [string, string][] = [];

    const saved = (name: string, about: string): void => {
      got.push([name, about]);
      g.harness.skillSaved(name, about, "web:1");
    };

    const save = skillWriter(tmp, saved).handler;
    const args = { name: "release-notes", description: "when releasing", body: "do it" };
    assert.equal(await save(args), "saved .claude/skills/release-notes/SKILL.md");
    assert.ok(statSync(path.join(tmp, ".claude/skills/release-notes/SKILL.md")).isFile());
    assert.deepEqual(got, [["release-notes", "when releasing"]]);
    const shown = g.human.show("skill:release-notes");
    assert.ok(shown.includes("skill release-notes: when releasing"));
    assert.ok(shown.includes("learned_from -> web:1"));
  }
});

test("test_context_and_lint_hold_the_ids_of_what_each_line_is_about", () => {
  // context holds the facts of a crowded task
  const g = graph(tmpDir());
  g.harness.feature(A, "Export PDF");
  g.harness.planned(A, [["api", "software-engineer", []]]);
  for (let i = 0; i < 16; i++) {
    g.agents.remember(DEV, {
      text: `item${i} ${"xyz".repeat(i)}`,
      kind: "project",
      about: [`task:${A}/api`],
      source: "inferred",
    });
  }
  const context = g.cleanup.context(g.cleanup.lint());
  assert.equal(context.split("\n").length, 16);
  assert.ok(context.startsWith("#1 project: item0 "));
  // context holds the fact of a topic whose name has a bar
  {
    const g = graph(tmpDir());
    g.agents.remember(DEV, {
      text: "burst is five",
      kind: "project",
      about: ["rate | limit"],
      source: "inferred",
    });
    g.agents.remember(DEV, {
      text: "window is a minute",
      kind: "project",
      about: ["rate limits"],
      source: "inferred",
    });
    const context = g.cleanup.context(g.cleanup.lint());
    assert.ok(context.includes("burst is five"));
    assert.ok(context.includes("window is a minute"));
  }
  // lint findings keep the ids of what each line is about
  {
    const g = graph(tmpDir());
    g.agents.remember(DEV, {
      text: "burst is five",
      kind: "project",
      about: ["rate | limit"],
      source: "inferred",
    });
    g.agents.remember(DEV, {
      text: "window is a minute",
      kind: "project",
      about: ["rate limits"],
      source: "inferred",
    });
    assert.deepEqual(g.cleanup.lint(), [
      {
        line: "close topics rate | limit | rate limits",
        facts: [],
        entities: ["topic:rate limit", "topic:rate limits"],
      },
    ]);
  }
});
