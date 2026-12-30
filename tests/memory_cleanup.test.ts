import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import {
  editDistance,
  factWordsOf,
  isDuplicate,
  jaccard,
  MemoryCleanUp,
  mayBeOneTopic,
} from "../src/memory/cleanup.ts";
import { Entities } from "../src/memory/entities.ts";
import { Facts } from "../src/memory/facts.ts";
import { Caller, Memory, normalizeName, type WriteOutcome } from "../src/memory/index.ts";
import { MemoryStore } from "../src/memory/memory_store.ts";
import { Notes } from "../src/memory/notes.ts";
import { temporaryFolder } from "./support/helpers.ts";

const files = new WeakMap<Memory, string>();

const DEVELOPER = new Caller("developer", { chat: "web:1" });
const FEATURE_A = "aaaaaaaa";

function graph(tmp: string, notes = false, now?: () => number): Memory {
  const repo = path.join(tmp, "repo");
  mkdirSync(path.join(repo, "src"), { recursive: true });
  writeFileSync(path.join(repo, "src", "api.py"), "LIMIT = 10\n", "utf-8");
  const file = path.join(tmp, "memory.db");
  const memory = new Memory(file, repo, notes ? path.join(tmp, "notes") : null, { now });
  files.set(memory, file);
  return memory;
}

function second<T>(memory: Memory, work: (database: DatabaseSync) => T): T {
  const file = files.get(memory);
  assert.ok(file);
  const database = new DatabaseSync(file);
  try {
    return work(database);
  } finally {
    database.close();
  }
}

function queryRows(memory: Memory, sql: string, ...params: (string | number)[]): unknown[][] {
  return second(memory, (database) =>
    database
      .prepare(sql)
      .all(...params)
      .map((row) => Object.values(row)),
  );
}

test("test_facts_and_topic_names_are_close_by_words_letters_and_spelling", () => {
  const set = (...words: string[]): Set<string> => new Set(words);
  assert.equal(jaccard(set("a", "b"), set("a", "b")), 1);
  assert.equal(jaccard(set("a", "b"), set("c")), 0);
  assert.equal(jaccard(set("a", "b", "c"), set("b", "c", "d")), 0.5);
  assert.equal(jaccard(set(), set()), 0);
  const factWords = factWordsOf;
  assert.ok(isDuplicate(factWords("Billing runs nightly"), factWords("billing runs nightly!")));
  assert.ok(!isDuplicate(factWords("Billing runs nightly"), factWords("PDF fonts are embedded")));
  const nine = "one two three four five six seven eight nine";
  assert.ok(
    isDuplicate(factWords(`${nine} ten`), factWords(`${nine} eleven`)),
    "9 of 11 words: 0.82",
  );
  assert.ok(
    !isDuplicate(factWords("one two three four"), factWords("one two five six")),
    "2 of 6: 0.33",
  );
  assert.ok(isDuplicate(factWords("!!"), factWords("??")));
  assert.equal(normalizeName("Rate Limit"), "rate limit");
  assert.equal(normalizeName("rate-limit"), "rate limit");
  assert.equal(normalizeName("  Rate_Limit!! "), "rate limit");
  assert.equal(normalizeName("ＰＤＦ export"), "pdf export");
  assert.equal(editDistance("pdf", "pdf"), 0);
  assert.equal(editDistance("pdf", "pdfs"), 1);
  assert.equal(editDistance("kitten", "sitting"), 3);
  assert.equal(editDistance("", "abc"), 3);
  assert.ok(mayBeOneTopic("pdf export", "pdf exports"));
  assert.ok(mayBeOneTopic("pdf", "pdf export"), "one holds the other");
  assert.ok(mayBeOneTopic("billing", "bilxing"), "distance 1");
  assert.ok(!mayBeOneTopic("billing", "staging"));
});

test("test_proposals_retire_rewrite_and_merge_when_applied_and_a_stale_one_says_so", () => {
  const memory = graph(temporaryFolder());
  const human = new Caller("human", { chat: "web:1" });
  const say = (text: string, topic: string): WriteOutcome =>
    memory.agents.remember(human, { text, kind: "project", about: [topic], source: "inferred" });
  say("Billing runs nightly", "billing");
  say("billing runs nightly!", "billing");
  say("PDF is built in a queue", "pdf export");
  say("PDF fonts are embedded", "pdf exports");
  const shown = memory.cleanup.propose([
    { op: "rewrite", ids: ["#1", "#2"], text: "Billing runs nightly", why: "dup" },
    { op: "merge", ids: ["pdf export", "pdf exports"], why: "same thing" },
    { op: "merge", ids: ["pdf export", "pdf exports"], why: "same thing, said twice" },
    { op: "retire", ids: ["#3", "#99"], why: "ignored: #99 is no fact" },
  ]);
  assert.equal(shown.length, 3);
  memory.human.forget(2, "gone");
  assert.equal(memory.cleanup.apply(1), "proposal #1 is out of date: one of #1 #2 changed");
  assert.ok(memory.cleanup.apply(2).startsWith("applied 2: merge pdf export | pdf exports"));
  assert.equal(
    memory.cleanup.apply(3),
    "proposal #3 is out of date: a topic of pdf export | pdf exports is gone",
  );
  const proposalsRetireRewriteAndMergeWhenApplied = (): void => {
    const memory = linted(temporaryFolder());
    const shown = memory.cleanup.propose([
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
    assert.ok(memory.cleanup.apply(1).startsWith("applied 1: retire"));
    assert.ok(memory.human.show("#1").includes("retired"));
    assert.ok(memory.cleanup.apply(2).startsWith("applied 2: rewrite"));
    assert.ok(
      memory.human.show("#2").includes("replaced by #9") &&
        memory.human.show("#3").includes("replaced by #9"),
    );
    const created = memory.agents.recall(DEVELOPER, { about: ["billing"] });
    assert.ok(created.includes("#9 project: Billing runs nightly"));
    assert.ok(created.includes("human, ") && created.includes("· inferred"));
    assert.ok(memory.cleanup.apply(3).startsWith("applied 3: merge"));
    assert.ok(
      memory.agents.recall(DEVELOPER, { about: ["pdf exports"] }).includes("#5 project: PDF fonts"),
    );
    assert.ok(
      memory.agents
        .recall(DEVELOPER, { about: ["pdf exports"] })
        .includes("#4 project: PDF is built"),
    );
    assert.ok(
      memory.agents
        .recall(DEVELOPER, { about: ["pdf export"] })
        .includes("#4 project: PDF is built"),
    );
    assert.ok(!memory.cleanup.lint().some((f) => f.line.includes("close topics")));
    assert.equal(memory.cleanup.apply(3), "no proposal #3 (run the memory routine first)");
    assert.equal(memory.cleanup.apply(9), "no proposal #9 (run the memory routine first)");
  };
  proposalsRetireRewriteAndMergeWhenApplied();
  const aNewRunOfProposalsReplacesTheOld = (): void => {
    const memory = linted(temporaryFolder());
    memory.cleanup.propose([{ op: "retire", ids: ["#1"], why: "a" }]);
    memory.cleanup.propose([{ op: "retire", ids: ["#2"], why: "b" }]);
    assert.equal(memory.cleanup.apply(1), "applied 1: retire #2");
    assert.ok(memory.cleanup.apply(2).startsWith("no proposal #2"));
  };
  aNewRunOfProposalsReplacesTheOld();
  const proposeNeverRaisesOnWhatAModelWrote = (): void => {
    const memory = linted(temporaryFolder());
    const shown = memory.cleanup.propose([
      { op: "merge", ids: ["skill:Bad Name", "../x.py"], why: "bad names" },
      "not a dict",
      { op: "retire", ids: "#1", why: "ids is not a list" },
      { op: "retire", ids: ["#1"], why: "code changed" },
    ]);
    assert.deepEqual(shown, ["1. retire #1: code changed"]);
  };
  proposeNeverRaisesOnWhatAModelWrote();
  const applyChangesAllOfAProposalOrNothing = (): void => {
    const tmp = temporaryFolder();
    const memory = linted(tmp);
    memory.cleanup.propose([{ op: "retire", ids: ["#2", "#3"], why: "dup" }]);
    const store = new MemoryStore(path.join(tmp, "memory.db"));
    const entities = new Entities(store, path.join(tmp, "repo"));
    const facts = new Facts(store, entities);
    const cleanup = new MemoryCleanUp(store, entities, new Notes(store, entities, null), facts);
    const real = facts.humanClose.bind(facts);
    const calls: number[] = [];
    facts.humanClose = (fact: number, why: string): WriteOutcome => {
      calls.push(fact);
      if (calls.length === 2) throw new Error("boom");
      return real(fact, why);
    };
    assert.throws(() => cleanup.apply(1), /boom/);
    assert.deepEqual(queryRows(memory, "SELECT state FROM fact WHERE id IN (2, 3)"), [
      ["kept"],
      ["kept"],
    ]);
    facts.humanClose = real;
    assert.ok(cleanup.apply(1).startsWith("applied 1"));
  };
  applyChangesAllOfAProposalOrNothing();
});

test("test_lint_finds_one_of_each_kind_and_context_holds_the_facts_every_line_concerns", () => {
  const tmp = temporaryFolder();
  const memory = new Memory(path.join(tmp, "memory.db"), null, path.join(tmp, "notes"));
  memory.harness.recordFeature(FEATURE_A, "Export PDF", "export the report");
  mkdirSync(path.join(tmp, "notes"));
  writeFileSync(
    path.join(tmp, "notes", "pdf.md"),
    `Decided in ${FEATURE_A}, and not in cccccccc, which is no feature.\n`,
    "utf-8",
  );
  assert.deepEqual(
    memory.cleanup.lint().map((f) => f.line),
    [`note pdf.md mentions ${FEATURE_A}`],
  );
  const lintFindsOneOfEachKind = (): void => {
    const memory = linted(temporaryFolder());
    const found = memory.cleanup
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
  };
  lintFindsOneOfEachKind();
  const lintSaysWhenAnEntityIsCrowded = (): void => {
    const memory = graph(temporaryFolder());
    for (let i = 0; i < 16; i++) {
      memory.agents.remember(DEVELOPER, {
        text: `item${i} ${"xyz".repeat(i)}`,
        kind: "project",
        about: ["big"],
        source: "inferred",
      });
    }
    assert.ok(memory.cleanup.lint().some((f) => f.line === "crowded big: 16 kept facts"));
  };
  lintSaysWhenAnEntityIsCrowded();
  assert.deepEqual(graph(temporaryFolder()).cleanup.lint(), []);
  const aRetiredFactIsNotLintedAndContextShowsLiveLines = (): void => {
    const memory = linted(temporaryFolder());
    memory.human.forget(3, "same");
    assert.ok(!memory.cleanup.lint().some((f) => f.line.includes("#3")));
    const duplicate = { line: "duplicate #2 #3", facts: [2, 3], entities: [] };
    assert.ok(memory.cleanup.context([duplicate]).startsWith("#2 project: Billing runs nightly"));
    assert.ok(!memory.cleanup.context([duplicate]).includes("#3"));
  };
  aRetiredFactIsNotLintedAndContextShowsLiveLines();
  const contextHoldsTheFactsEveryLintLineConcerns = (): void => {
    const memory = linted(temporaryFolder());
    const context = memory.cleanup.context(memory.cleanup.lint());
    for (const fact of [1, 2, 3, 4, 5, 6, 8]) {
      assert.ok(context.includes(`#${fact} `), `ids, close topics, waiting: #${fact}`);
    }
    assert.ok(!context.includes("#7 "));
    const crowded = {
      line: "crowded pdf export: 16 kept facts",
      facts: [],
      entities: ["topic:pdf export"],
    };
    assert.ok(memory.cleanup.context([crowded]).startsWith("#4 "));
    const mention = {
      line: "note api.md mentions src/api.py",
      facts: [],
      entities: ["file:src/api.py"],
    };
    assert.ok(memory.cleanup.context([mention]).startsWith("#1 "));
    assert.equal(memory.cleanup.context([]), "");
  };
  contextHoldsTheFactsEveryLintLineConcerns();
});

function linted(tmp: string): Memory {
  let clock = Date.now() / 1000;
  const memory = graph(tmp, true, () => clock);
  const human = new Caller("human", { chat: "web:1" });
  memory.agents.remember(DEVELOPER, {
    text: "LIMIT is 10",
    kind: "project",
    about: ["src/api.py"],
    source: "read",
  });
  writeFileSync(path.join(tmp, "repo", "src", "api.py"), "LIMIT = 20\n", "utf-8");
  const say = (text: string, kind: string, about: string): WriteOutcome =>
    memory.agents.remember(human, { text, kind, about: [about], source: "inferred" });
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
  memory.agents.remember(DEVELOPER, {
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

test("test_a_graph_is_fresh_only_with_its_file_and_names_reasons_and_paths_keep_to_their_caps", () => {
  const tmp = temporaryFolder();
  assert.ok(new Memory(path.join(tmp, "m.db"), null).fresh);
  assert.ok(!new Memory(path.join(tmp, "m.db"), null).fresh);
  assert.ok(new Memory(":memory:", null).fresh);
  const memory = graph(temporaryFolder());
  const long = "x".repeat(81);
  assert.equal(
    memory.agents.remember(DEVELOPER, {
      text: "t",
      kind: "project",
      about: [long],
      source: "inferred",
    }).text,
    "error: names in about are at most 80 characters",
  );
  assert.ok(
    memory.agents
      .remember(DEVELOPER, {
        text: "t",
        kind: "project",
        about: [`skill:${long}`],
        source: "inferred",
      })
      .text.startsWith("error: names"),
  );
  assert.ok(
    memory.agents
      .remember(DEVELOPER, {
        text: "t",
        kind: "project",
        about: ["x".repeat(80)],
        source: "inferred",
      })
      .text.startsWith("remembered"),
  );
  assert.equal(
    memory.agents.forget(DEVELOPER, 1, "w".repeat(501)).text,
    "error: why is at most 500 characters",
  );
  assert.equal(memory.agents.forget(DEVELOPER, 1, "w".repeat(500)).text, "forgot #1");
  const aFilePathKeepsToItsCapEvenWithoutARepo = (): void => {
    const memory = new Memory(path.join(temporaryFolder(), "server.db"), null);
    const long = `docs/${"x".repeat(256)}.md`;
    assert.equal(
      memory.agents.remember(DEVELOPER, {
        text: "t",
        kind: "project",
        about: [long],
        source: "inferred",
      }).text,
      "error: file paths in about are at most 260 characters",
    );
    assert.ok(
      memory.agents
        .remember(DEVELOPER, {
          text: "t",
          kind: "project",
          about: [`docs/${"x".repeat(200)}.md`],
          source: "inferred",
        })
        .text.startsWith("remembered"),
    );
  };
  aFilePathKeepsToItsCapEvenWithoutARepo();
});
