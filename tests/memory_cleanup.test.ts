import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import {
  distance,
  gistOf,
  isClose,
  isDuplicate,
  jaccard,
  MemoryCleanUp,
} from "../src/memory/cleanup.ts";
import { Entities } from "../src/memory/entities.ts";
import { Facts } from "../src/memory/facts.ts";
import { Caller, Memory, normalizeName } from "../src/memory/index.ts";
import { MemoryStore } from "../src/memory/memory_store.ts";
import { Notes } from "../src/memory/notes.ts";
import { tmpDir } from "./support/helpers.ts";

const files = new WeakMap<Memory, string>(); // the file each graph of these tests keeps

const DEV = new Caller("developer", { chat: "web:1" });
const A = "aaaaaaaa";

function graph(tmp: string, notes = false, now?: () => number): Memory {
  const repo = path.join(tmp, "repo");
  mkdirSync(path.join(repo, "src"), { recursive: true });
  writeFileSync(path.join(repo, "src", "api.py"), "LIMIT = 10\n", "utf-8");
  const file = path.join(tmp, "memory.db");
  const g = new Memory(file, repo, notes ? path.join(tmp, "notes") : null, { now });
  files.set(g, file);
  return g;
}

/** Run `fn` on a second connection to the graph's file. */
function second<T>(g: Memory, fn: (db: DatabaseSync) => T): T {
  const file = files.get(g);
  assert.ok(file);
  const db = new DatabaseSync(file);
  try {
    return fn(db);
  } finally {
    db.close();
  }
}

/** Rows of a query as arrays (`fetchall()`). */
function q(g: Memory, sql: string, ...params: (string | number)[]): unknown[][] {
  return second(g, (db) =>
    db
      .prepare(sql)
      .all(...params)
      .map((row) => Object.values(row)),
  );
}

test("test_facts_and_topic_names_are_close_by_words_letters_and_spelling", () => {
  // jaccard is the share of the words two facts have in common
  const set = (...w: string[]) => new Set(w);
  assert.equal(jaccard(set("a", "b"), set("a", "b")), 1);
  assert.equal(jaccard(set("a", "b"), set("c")), 0);
  assert.equal(jaccard(set("a", "b", "c"), set("b", "c", "d")), 0.5);
  assert.equal(jaccard(set(), set()), 0);
  // two facts are duplicates when they read alike or share most words
  const gist = gistOf;
  assert.ok(isDuplicate(gist("Billing runs nightly"), gist("billing runs nightly!")));
  assert.ok(!isDuplicate(gist("Billing runs nightly"), gist("PDF fonts are embedded")));
  const nine = "one two three four five six seven eight nine";
  assert.ok(isDuplicate(gist(`${nine} ten`), gist(`${nine} eleven`))); // 9 of 11 words: 0.82
  assert.ok(!isDuplicate(gist("one two three four"), gist("one two five six"))); // 2 of 6: 0.33
  // no words at all (punctuation only): only the same text makes them one
  assert.ok(isDuplicate(gist("!!"), gist("??")));
  assert.equal(normalizeName("Rate Limit"), "rate limit");
  assert.equal(normalizeName("rate-limit"), "rate limit");
  assert.equal(normalizeName("  Rate_Limit!! "), "rate limit");
  assert.equal(normalizeName("ＰＤＦ export"), "pdf export");
  assert.equal(distance("pdf", "pdf"), 0);
  assert.equal(distance("pdf", "pdfs"), 1);
  assert.equal(distance("kitten", "sitting"), 3);
  assert.equal(distance("", "abc"), 3);
  assert.ok(isClose("pdf export", "pdf exports"));
  assert.ok(isClose("pdf", "pdf export")); // one holds the other
  assert.ok(isClose("billing", "bilxing")); // distance 1
  assert.ok(!isClose("billing", "staging"));
});

test("test_proposals_retire_rewrite_and_merge_when_applied_and_a_stale_one_says_so", () => {
  // a proposal that no longer holds says it is out of date
  const g = graph(tmpDir());
  const h = new Caller("human", { chat: "web:1" });
  const say = (text: string, topic: string) =>
    g.agents.remember(h, { text, kind: "project", about: [topic], source: "inferred" });
  say("Billing runs nightly", "billing"); // 1
  say("billing runs nightly!", "billing"); // 2
  say("PDF is built in a queue", "pdf export"); // 3
  say("PDF fonts are embedded", "pdf exports"); // 4
  const shown = g.cleanup.propose([
    { op: "rewrite", ids: ["#1", "#2"], text: "Billing runs nightly", why: "dup" },
    { op: "merge", ids: ["pdf export", "pdf exports"], why: "same thing" },
    { op: "merge", ids: ["pdf export", "pdf exports"], why: "same thing, said twice" },
    { op: "retire", ids: ["#3", "#99"], why: "ignored: #99 is no fact" },
  ]);
  assert.equal(shown.length, 3);
  g.human.forget(2, "gone"); // one of the rewrite's facts is no longer live
  assert.equal(g.cleanup.apply(1), "proposal #1 is out of date: one of #1 #2 changed");
  assert.ok(g.cleanup.apply(2).startsWith("applied 2: merge pdf export | pdf exports"));
  assert.equal(
    g.cleanup.apply(3),
    "proposal #3 is out of date: a topic of pdf export | pdf exports is gone",
  );
  // proposals retire rewrite and merge when applied
  {
    const g = linted(tmpDir());
    const shown = g.cleanup.propose([
      { op: "retire", ids: ["#1"], why: "code changed" },
      { op: "rewrite", ids: ["2", "#3"], text: "Billing runs nightly", why: "dup" },
      { op: "merge", ids: ["pdf export", "pdf exports"], why: "same thing" },
      { op: "retire", ids: ["#99"], why: "no such fact" },
      { op: "rewrite", ids: ["#4"], why: "no text" },
      { op: "delete", ids: ["#4"], why: "bad op" },
    ]);
    assert.deepEqual(shown, [
      "1. retire #1: code changed",
      "2. rewrite #2 #3: dup → Billing runs nightly",
      "3. merge pdf export | pdf exports: same thing",
    ]);
    assert.ok(g.cleanup.apply(1).startsWith("applied 1: retire"));
    assert.ok(g.human.show("#1").includes("retired"));
    assert.ok(g.cleanup.apply(2).startsWith("applied 2: rewrite"));
    assert.ok(
      g.human.show("#2").includes("replaced by #9") &&
        g.human.show("#3").includes("replaced by #9"),
    );
    const created = g.agents.recall(DEV, "", ["billing"]);
    assert.ok(created.includes("#9 project: Billing runs nightly"));
    assert.ok(created.includes("human, ") && created.includes("· inferred"));
    assert.ok(g.cleanup.apply(3).startsWith("applied 3: merge"));
    assert.ok(g.agents.recall(DEV, "", ["pdf exports"]).includes("#5 project: PDF fonts"));
    assert.ok(g.agents.recall(DEV, "", ["pdf exports"]).includes("#4 project: PDF is built"));
    assert.ok(g.agents.recall(DEV, "", ["pdf export"]).includes("#4 project: PDF is built"));
    assert.ok(!g.cleanup.lint().some((f) => f.line.includes("close topics")));
    assert.equal(g.cleanup.apply(3), "no proposal #3 (run the memory routine first)");
    assert.equal(g.cleanup.apply(9), "no proposal #9 (run the memory routine first)");
  }
  // a new run of proposals replaces the old
  {
    const g = linted(tmpDir());
    g.cleanup.propose([{ op: "retire", ids: ["#1"], why: "a" }]);
    g.cleanup.propose([{ op: "retire", ids: ["#2"], why: "b" }]);
    assert.equal(g.cleanup.apply(1), "applied 1: retire #2");
    assert.ok(g.cleanup.apply(2).startsWith("no proposal #2"));
  }
  // propose never raises on what a model wrote
  {
    const g = linted(tmpDir());
    const shown = g.cleanup.propose([
      { op: "merge", ids: ["skill:Bad Name", "../x.py"], why: "bad names" },
      "not a dict",
      { op: "retire", ids: "#1", why: "ids is not a list" },
      { op: "retire", ids: ["#1"], why: "code changed" },
    ]);
    assert.deepEqual(shown, ["1. retire #1: code changed"]);
  }
  // apply changes all of a proposal or nothing
  {
    const tmp = tmpDir();
    const g = linted(tmp);
    g.cleanup.propose([{ op: "retire", ids: ["#2", "#3"], why: "dup" }]);
    // the parts over the same file, with the second closing of a fact failing
    const store = new MemoryStore(path.join(tmp, "memory.db"));
    const entities = new Entities(store, path.join(tmp, "repo"));
    const facts = new Facts(store, entities);
    const cleanup = new MemoryCleanUp(store, entities, new Notes(store, entities, null), facts);
    const real = facts.humanClose.bind(facts);
    const calls: number[] = [];
    facts.humanClose = (fact, why) => {
      calls.push(fact);
      if (calls.length === 2) throw new Error("boom");
      return real(fact, why);
    };
    assert.throws(() => cleanup.apply(1), /boom/);
    assert.deepEqual(q(g, "SELECT state FROM fact WHERE id IN (2, 3)"), [["kept"], ["kept"]]);
    facts.humanClose = real;
    assert.ok(cleanup.apply(1).startsWith("applied 1"));
  }
});

test("test_lint_finds_one_of_each_kind_and_context_holds_the_facts_every_line_concerns", () => {
  // a note that cites a feature id mentions it in lint
  const tmp = tmpDir();
  const g = new Memory(path.join(tmp, "memory.db"), null, path.join(tmp, "notes"));
  g.harness.feature(A, "Export PDF", "export the report");
  mkdirSync(path.join(tmp, "notes"));
  writeFileSync(
    path.join(tmp, "notes", "pdf.md"),
    `Decided in ${A}, and not in cccccccc, which is no feature.\n`,
    "utf-8",
  );
  assert.deepEqual(
    g.cleanup.lint().map((f) => f.line),
    [`note pdf.md mentions ${A}`],
  );
  // lint finds one of each kind
  {
    const g = linted(tmpDir());
    const found = g.cleanup
      .lint()
      .map((f) => f.line)
      .join("\n");
    assert.ok(found.includes("stale #1: src/api.py changed since"));
    assert.ok(found.includes("duplicate #2 #3"));
    assert.ok(found.includes("close topics pdf export | pdf exports"));
    assert.ok(found.includes("unused #6"));
    assert.ok(found.includes("waiting #8"));
    assert.ok(found.includes("note api.md mentions src/api.py"));
    assert.ok(!found.includes("duplicate #4") && !found.includes("unused #7"));
  }
  // lint says when an entity is crowded
  {
    const g = graph(tmpDir());
    for (let i = 0; i < 16; i++) {
      g.agents.remember(DEV, {
        text: `item${i} ${"xyz".repeat(i)}`,
        kind: "project",
        about: ["big"],
        source: "inferred",
      });
    }
    assert.ok(g.cleanup.lint().some((f) => f.line === "crowded big: 16 kept facts"));
  }
  assert.deepEqual(graph(tmpDir()).cleanup.lint(), []);
  // a retired fact is not linted and context shows live lines
  {
    const g = linted(tmpDir());
    g.human.forget(3, "same");
    assert.ok(!g.cleanup.lint().some((f) => f.line.includes("#3")));
    const duplicate = { line: "duplicate #2 #3", facts: [2, 3], entities: [] };
    assert.ok(g.cleanup.context([duplicate]).startsWith("#2 project: Billing runs nightly"));
    assert.ok(!g.cleanup.context([duplicate]).includes("#3"));
  }
  // context holds the facts every lint line concerns
  {
    const g = linted(tmpDir());
    const context = g.cleanup.context(g.cleanup.lint());
    for (const fact of [1, 2, 3, 4, 5, 6, 8]) {
      assert.ok(context.includes(`#${fact} `), `#${fact}`); // ids, close topics, waiting
    }
    assert.ok(!context.includes("#7 "));
    const crowded = {
      line: "crowded pdf export: 16 kept facts",
      facts: [],
      entities: ["topic:pdf export"],
    };
    assert.ok(g.cleanup.context([crowded]).startsWith("#4 "));
    const mention = {
      line: "note api.md mentions src/api.py",
      facts: [],
      entities: ["file:src/api.py"],
    };
    assert.ok(g.cleanup.context([mention]).startsWith("#1 "));
    assert.equal(g.cleanup.context([]), "");
  }
});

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

test("test_a_graph_is_fresh_only_with_its_file_and_names_reasons_and_paths_keep_to_their_caps", () => {
  // a graph is fresh only when its file is new
  const tmp = tmpDir();
  assert.ok(new Memory(path.join(tmp, "m.db"), null).fresh);
  assert.ok(!new Memory(path.join(tmp, "m.db"), null).fresh);
  assert.ok(new Memory(":memory:", null).fresh);
  // names and reasons keep to their caps
  const g = graph(tmpDir());
  const long = "x".repeat(81);
  assert.equal(
    g.agents.remember(DEV, { text: "t", kind: "project", about: [long], source: "inferred" }).text,
    "error: names in about are at most 80 characters",
  );
  assert.ok(
    g.agents
      .remember(DEV, { text: "t", kind: "project", about: [`skill:${long}`], source: "inferred" })
      .text.startsWith("error: names"),
  );
  assert.ok(
    g.agents
      .remember(DEV, {
        text: "t",
        kind: "project",
        about: ["x".repeat(80)],
        source: "inferred",
      })
      .text.startsWith("remembered"),
  );
  assert.equal(
    g.agents.forget(DEV, 1, "w".repeat(501)).text,
    "error: why is at most 500 characters",
  );
  assert.equal(g.agents.forget(DEV, 1, "w".repeat(500)).text, "forgot #1");
  // a file path keeps to its cap even without a repo
  {
    const g = new Memory(path.join(tmpDir(), "server.db"), null);
    const long = `docs/${"x".repeat(256)}.md`;
    assert.equal(
      g.agents.remember(DEV, { text: "t", kind: "project", about: [long], source: "inferred" })
        .text,
      "error: file paths in about are at most 260 characters",
    );
    assert.ok(
      g.agents
        .remember(DEV, {
          text: "t",
          kind: "project",
          about: [`docs/${"x".repeat(200)}.md`],
          source: "inferred",
        })
        .text.startsWith("remembered"),
    );
  }
});
