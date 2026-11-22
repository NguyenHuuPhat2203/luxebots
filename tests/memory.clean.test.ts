import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import {
  distance,
  Graph,
  gistOf,
  isClose,
  isDuplicate,
  jaccard,
  norm,
  Who,
} from "../src/memory.ts";
import { exportVault } from "../src/memory_export.ts";
import { memoryTools } from "../src/memory_tools.ts";
import { tmpDir } from "./helpers.ts";

/** What the tests reach into. */
interface Internals {
  db: DatabaseSync;
}
const internals = (g: Graph) => g as unknown as Internals;

const A = "aaaaaaaa";
const B = "bbbbbbbb";
const DEV = new Who("developer", { chat: "web:1" });

function graph(tmp: string): Graph {
  const repo = path.join(tmp, "repo");
  mkdirSync(path.join(repo, "src"), { recursive: true });
  writeFileSync(path.join(repo, "src", "api.py"), "LIMIT = 10\n", "utf-8");
  return new Graph(path.join(tmp, "memory.db"), repo);
}

/** The ids of the facts that wait to be retired. */
function retiring(g: Graph): number[] {
  const found = internals(g).db.prepare("SELECT id FROM fact WHERE retiring IS NOT NULL").all();
  return found.map((r) => Number(r.id));
}

test("test_dropping_a_feature_clears_retirements_that_pointed_at_its_pending_fact", () => {
  const g = graph(tmpDir());
  g.feature(A, "Export PDF");
  g.feature(B, "Faster export");
  g.remember(DEV, "LIMIT is 10", "project", ["src/api.py:1"], "read"); // #1, kept
  const writer = new Who("software-engineer", { feature: A, task: "t1", pending: true });
  g.remember(writer, "limit is raised", "project", ["src/api.py"], "read"); // #2, A's, pending
  const asker = new Who("software-engineer", { feature: B, task: "t1", pending: true });
  g.forget(asker, 1, "the limit moved", 2); // B asks to retire #1 in favour of #2
  assert.deepEqual(retiring(g), [1]);
  g.dropFeature(A); // A is discarded: #2 is gone, so nothing may wait for it
  assert.deepEqual(retiring(g), []);
  assert.deepEqual(g.waiting(), []);
});

test("test_jaccard_is_the_share_of_the_words_two_facts_have_in_common", () => {
  const set = (...w: string[]) => new Set(w);
  assert.equal(jaccard(set("a", "b"), set("a", "b")), 1);
  assert.equal(jaccard(set("a", "b"), set("c")), 0);
  assert.equal(jaccard(set("a", "b", "c"), set("b", "c", "d")), 0.5);
  assert.equal(jaccard(set(), set()), 0);
});

test("test_two_facts_are_duplicates_when_they_read_alike_or_share_most_words", () => {
  const gist = gistOf;
  assert.ok(isDuplicate(gist("Billing runs nightly"), gist("billing runs nightly!")));
  assert.ok(!isDuplicate(gist("Billing runs nightly"), gist("PDF fonts are embedded")));
  const nine = "one two three four five six seven eight nine";
  assert.ok(isDuplicate(gist(`${nine} ten`), gist(`${nine} eleven`))); // 9 of 11 words: 0.82
  assert.ok(!isDuplicate(gist("one two three four"), gist("one two five six"))); // 2 of 6: 0.33
  // no words at all (punctuation only): only the same text makes them one
  assert.ok(isDuplicate(gist("!!"), gist("??")));
});

test("test_norm_makes_spellings_of_a_name_one", () => {
  assert.equal(norm("Rate Limit"), "rate limit");
  assert.equal(norm("rate-limit"), "rate limit");
  assert.equal(norm("  Rate_Limit!! "), "rate limit");
  assert.equal(norm("ＰＤＦ export"), "pdf export");
});

test("test_distance_counts_the_letters_that_differ", () => {
  assert.equal(distance("pdf", "pdf"), 0);
  assert.equal(distance("pdf", "pdfs"), 1);
  assert.equal(distance("kitten", "sitting"), 3);
  assert.equal(distance("", "abc"), 3);
});

test("test_topic_names_are_close_when_one_holds_the_other_or_a_slip_apart", () => {
  assert.ok(isClose("pdf export", "pdf exports"));
  assert.ok(isClose("pdf", "pdf export")); // one holds the other
  assert.ok(isClose("billing", "bilxing")); // distance 1
  assert.ok(!isClose("billing", "staging"));
});

test("test_remember_and_forget_answer_with_the_fact_and_whether_it_was_done", () => {
  const g = graph(tmpDir());
  const first = g.remember(DEV, "LIMIT is 10", "project", ["src/api.py:1"], "read");
  assert.deepEqual(first, { id: 1, done: true, text: "remembered #1" });
  const wrong = g.remember(DEV, "x", "user", ["topic"], "inferred");
  assert.equal(wrong.id, null);
  assert.equal(wrong.done, false);
  assert.ok(wrong.text.startsWith("error: kind"));
  const writer = new Who("software-engineer", { feature: A, task: "t1", pending: true });
  const ask = g.forget(writer, 1, "moved");
  assert.deepEqual(ask, {
    id: 1,
    done: false,
    text: "#1 will be retired if the human approves at the next gate",
  });
  assert.deepEqual(g.forget(DEV, 99, "x"), { id: 99, done: false, text: "error: no fact #99" });
  g.keep(1); // the human declines the ask
  assert.deepEqual(g.forget(DEV, 1, "moved"), { id: 1, done: true, text: "forgot #1" });
});

test("test_a_human_forget_confirms_the_replacement_and_an_agents_does_not", () => {
  const confirmed = (g: Graph, fact: number): unknown =>
    internals(g).db.prepare("SELECT confirmed FROM fact WHERE id = ?").get(fact)?.confirmed;
  const g = graph(tmpDir());
  g.remember(DEV, "LIMIT is 10", "project", ["src/api.py:1"], "read"); // #1
  g.remember(DEV, "LIMIT is 20", "project", ["src/api.py:1"], "inferred"); // #2, not confirmed
  g.forget(DEV, 1, "moved", 2); // an agent retires #1 for #2
  assert.equal(confirmed(g, 2), 0);
  g.remember(DEV, "LIMIT is 30", "project", ["src/api.py:1"], "inferred"); // #3
  g.remember(DEV, "LIMIT is 40", "project", ["src/api.py:1"], "inferred"); // #4
  const asker = new Who("software-engineer", { feature: A, task: "t1", pending: true });
  g.forget(asker, 3, "moved", 4);
  g.settle(A, "t1", true, true); // the human approves: #3 retires, #4 is confirmed
  assert.equal(confirmed(g, 4), 1);
});

test("test_the_remember_tool_tells_the_chat_what_was_kept_and_not_what_failed", async () => {
  const g = graph(tmpDir());
  const told: string[] = [];
  const who = new Who("developer", { chat: "web:1", told: async (line) => void told.push(line) });
  const tools = new Map(memoryTools(g, who, true).map((t) => [t.name, t]));
  const remember = tools.get("remember");
  const forget = tools.get("forget");
  const bad = await remember?.handler({ text: "x", kind: "user", about: ["a"], source: "read" });
  assert.ok(bad?.startsWith("error: kind"));
  assert.deepEqual(told, []);
  await remember?.handler({
    text: "uses a queue",
    kind: "project",
    about: ["pdf"],
    source: "inferred",
  });
  assert.equal(await forget?.handler({ id: 7, why: "no" }), "error: no fact #7");
  assert.equal(
    await forget?.handler({ id: "x", why: "no" }),
    "error: invalid literal for int() with base 10: 'x'",
  );
  assert.deepEqual(told, ["remembered #1: uses a queue"]);
});

test("test_the_vault_is_written_from_the_graphs_reading_api", () => {
  const tmp = tmpDir();
  const g = graph(tmp);
  g.feature(A, "Export PDF", "export the report");
  g.planned(A, [["api", "software-engineer", ["src/api.py"]]]);
  g.remember(DEV, "LIMIT is 10", "project", ["src/api.py:1"], "read");
  const { entities } = g.vault();
  const file = entities.find((e) => e.id === "file:src/api.py");
  assert.equal(file?.facts[0].text, "LIMIT is 10");
  assert.deepEqual(
    file?.links.map((l) => [l.rel, l.to, l.label]),
    [["<- touches", `task:${A}/api`, `${A}/api`]],
  );
  const vault = path.join(tmp, "vault");
  assert.equal(exportVault(g, vault), entities.length);
  const page = readFileSync(path.join(vault, "files", "src", "api.py.md"), "utf-8");
  assert.ok(page.includes("- [project] LIMIT is 10 (#1, read, "));
  assert.ok(page.includes("- <- touches [aaaaaaaa/api](../../tasks/aaaaaaaa/api.md)"));
});
