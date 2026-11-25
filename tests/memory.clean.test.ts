import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { distance, gistOf, isClose, isDuplicate, jaccard } from "../src/memory/cleanup.ts";
import { Entities } from "../src/memory/entities.ts";
import { Facts } from "../src/memory/facts.ts";
import { Store } from "../src/memory/store.ts";
import { BRIEF_HEAD, Memory, NOTHING, norm, Who } from "../src/memory.ts";
import { exportVault } from "../src/memory_export.ts";
import { memoryTools } from "../src/memory_tools.ts";
import { tmpDir } from "./helpers.ts";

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
const DEV = new Who("developer", { chat: "web:1" });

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

test("test_dropping_a_feature_clears_retirements_that_pointed_at_its_pending_fact", () => {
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
  const writer = new Who("software-engineer", { feature: A, task: "t1", gated: true });
  g.agents.remember(writer, {
    text: "limit is raised",
    kind: "project",
    about: ["src/api.py"],
    source: "read",
  }); // #2, A's, pending
  const asker = new Who("software-engineer", { feature: B, task: "t1", gated: true });
  g.agents.forget(asker, 1, "the limit moved", 2); // B asks to retire #1 in favour of #2
  assert.deepEqual(retiring(tmp), [1]);
  g.harness.dropFeature(A); // A is discarded: #2 is gone, so nothing may wait for it
  assert.deepEqual(retiring(tmp), []);
  assert.deepEqual(g.human.unownedRequests(), []);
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
  const first = g.agents.remember(DEV, {
    text: "LIMIT is 10",
    kind: "project",
    about: ["src/api.py:1"],
    source: "read",
  });
  assert.deepEqual(first, { id: 1, done: true, text: "remembered #1" });
  const wrong = g.agents.remember(DEV, {
    text: "x",
    kind: "user",
    about: ["topic"],
    source: "inferred",
  });
  assert.equal(wrong.id, null);
  assert.equal(wrong.done, false);
  assert.ok(wrong.text.startsWith("error: kind"));
  const writer = new Who("software-engineer", { feature: A, task: "t1", gated: true });
  const requested = g.agents.forget(writer, 1, "moved");
  assert.deepEqual(requested, {
    id: 1,
    done: false,
    text: "#1 will be retired if the human approves at the next gate",
  });
  assert.deepEqual(g.agents.forget(DEV, 99, "x"), {
    id: 99,
    done: false,
    text: "error: no fact #99",
  });
  g.human.keep(1); // the human declines the retirement request
  assert.deepEqual(g.agents.forget(DEV, 1, "moved"), { id: 1, done: true, text: "forgot #1" });
});

test("test_a_human_forget_confirms_the_replacement_and_an_agents_does_not", () => {
  const tmp = tmpDir();
  const confirmed = (fact: number): unknown =>
    query(tmp, "SELECT confirmed FROM fact WHERE id = ?", fact)[0][0];
  const g = graph(tmp);
  g.agents.remember(DEV, {
    text: "LIMIT is 10",
    kind: "project",
    about: ["src/api.py:1"],
    source: "read",
  }); // #1
  g.agents.remember(DEV, {
    text: "LIMIT is 20",
    kind: "project",
    about: ["src/api.py:1"],
    source: "inferred",
  }); // #2, not confirmed
  g.agents.forget(DEV, 1, "moved", 2); // an agent retires #1 for #2
  assert.equal(confirmed(2), 0);
  g.agents.remember(DEV, {
    text: "LIMIT is 30",
    kind: "project",
    about: ["src/api.py:1"],
    source: "inferred",
  }); // #3
  g.agents.remember(DEV, {
    text: "LIMIT is 40",
    kind: "project",
    about: ["src/api.py:1"],
    source: "inferred",
  }); // #4
  const asker = new Who("software-engineer", { feature: A, task: "t1", gated: true });
  g.agents.forget(asker, 3, "moved", 4);
  g.harness.settle(A, "t1", { approved: true, human: true }); // the human approves: #3 retires, #4 is confirmed
  assert.equal(confirmed(4), 1);
});

test("test_the_remember_tool_tells_the_chat_what_was_kept_and_not_what_failed", async () => {
  const g = graph(tmpDir());
  const told: string[] = [];
  const who = new Who("developer", { chat: "web:1" });
  const say = async (line: string): Promise<void> => void told.push(line);
  const tools = new Map(memoryTools(g.agents, who, true, say).map((t) => [t.name, t]));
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
  g.harness.feature(A, "Export PDF", "export the report");
  g.harness.planned(A, [["api", "software-engineer", ["src/api.py"]]]);
  g.agents.remember(DEV, {
    text: "LIMIT is 10",
    kind: "project",
    about: ["src/api.py:1"],
    source: "read",
  });
  const { entities } = g.human.vault();
  const file = entities.find((e) => e.id === "file:src/api.py");
  assert.equal(file?.facts[0].text, "LIMIT is 10");
  assert.deepEqual(
    file?.links.map((l) => [l.rel, l.to, l.label]),
    [["<- touches", `task:${A}/api`, `${A}/api`]],
  );
  const vault = path.join(tmp, "vault");
  assert.equal(exportVault(g.human, vault), entities.length);
  const page = readFileSync(path.join(vault, "files", "src", "api.py.md"), "utf-8");
  assert.ok(page.includes("- [project] LIMIT is 10 (#1, read, "));
  assert.ok(page.includes("- <- touches [aaaaaaaa/api](../../tasks/aaaaaaaa/api.md)"));
});

/** The tools of `who` by name. */
function toolsOf(g: Memory, who: Who) {
  return new Map(memoryTools(g.agents, who, true, null).map((t) => [t.name, t]));
}

/** What a model that passes bad arguments is told: each tool, its arguments, and the exact text. */
const BAD_ARGUMENTS: [string, string, Record<string, unknown>, string][] = [
  [
    "empty text",
    "remember",
    { text: "", kind: "project", about: ["a"], source: "inferred" },
    "error: text is 1 to 500 characters",
  ],
  [
    "long text",
    "remember",
    { text: "x".repeat(501), kind: "project", about: ["a"], source: "inferred" },
    "error: text is 1 to 500 characters",
  ],
  [
    "kind",
    "remember",
    { text: "x", kind: "user", about: ["a"], source: "inferred" },
    "error: kind is project, reference or decision; the human and how they like to work go in your auto memory",
  ],
  [
    "source",
    "remember",
    { text: "x", kind: "project", about: ["a"], source: "guess" },
    "error: source is said, read, decided or inferred",
  ],
  [
    "no about",
    "remember",
    { text: "x", kind: "project", source: "inferred" },
    "error: about names 1 to 6 things: file paths (with :line), feature ids, topic names",
  ],
  [
    "seven about",
    "remember",
    { text: "x", kind: "project", about: ["a", "b", "c", "d", "e", "f", "g"], source: "inferred" },
    "error: about names 1 to 6 things: file paths (with :line), feature ids, topic names",
  ],
  [
    "read about a topic",
    "remember",
    { text: "x", kind: "project", about: ["a"], source: "read" },
    "error: read needs a file in about",
  ],
  [
    "decided about a topic",
    "remember",
    { text: "x", kind: "decision", about: ["a"], source: "decided" },
    "error: decided needs a feature id in about",
  ],
  [
    "said without a quote",
    "remember",
    { text: "x", kind: "project", about: ["a"], source: "said" },
    "error: said needs quote: the human's exact words",
  ],
  [
    "said with a blank quote",
    "remember",
    { text: "x", kind: "project", about: ["a"], source: "said", quote: "  " },
    "error: said needs quote: the human's exact words",
  ],
  [
    "said with words nobody wrote",
    "remember",
    { text: "x", kind: "project", about: ["a"], source: "said", quote: "never said" },
    "error: that quote is not in what the human wrote here; use source inferred, or quote them exactly",
  ],
  [
    "a file that is not there",
    "remember",
    { text: "x", kind: "project", about: ["src/nope.py"], source: "read" },
    "error: no such file in the repo: src/nope.py (name a topic instead, or write the file first)",
  ],
  [
    "a path outside the repo",
    "remember",
    { text: "x", kind: "project", about: ["../out.py"], source: "inferred" },
    "error: ../out.py is outside the repo",
  ],
  [
    "a skill that is no skill name",
    "remember",
    { text: "x", kind: "project", about: ["skill:Bad"], source: "inferred" },
    "error: skill names are lowercase-kebab-case",
  ],
  [
    "a name that is no name",
    "remember",
    { text: "x", kind: "project", about: ["!!"], source: "inferred" },
    "error: about names 1 to 6 things: file paths (with :line), feature ids, topic names",
  ],
  [
    "replaces a string that is no number",
    "remember",
    { text: "x", kind: "project", about: ["a"], source: "inferred", replaces: "x" },
    "error: invalid literal for int() with base 10: 'x'",
  ],
  [
    "replaces a list of strings",
    "remember",
    { text: "x", kind: "project", about: ["a"], source: "inferred", replaces: ["1", "two"] },
    "error: invalid literal for int() with base 10: 'two'",
  ],
  [
    "replaces holds null",
    "remember",
    { text: "x", kind: "project", about: ["a"], source: "inferred", replaces: [null] },
    "error: int() argument must be a string, a real number, or a bytes-like object, not 'NoneType'",
  ],
  [
    "replaces holds a list",
    "remember",
    { text: "x", kind: "project", about: ["a"], source: "inferred", replaces: [[1]] },
    "error: int() argument must be a string, a real number, or a bytes-like object, not 'list'",
  ],
  [
    "replaces holds a dict",
    "remember",
    { text: "x", kind: "project", about: ["a"], source: "inferred", replaces: [{}] },
    "error: int() argument must be a string, a real number, or a bytes-like object, not 'dict'",
  ],
  [
    "replaces is a number",
    "remember",
    { text: "x", kind: "project", about: ["a"], source: "inferred", replaces: 5 },
    "error: 'int' object is not iterable",
  ],
  [
    "replaces is a float",
    "remember",
    { text: "x", kind: "project", about: ["a"], source: "inferred", replaces: 1.5 },
    "error: 'float' object is not iterable",
  ],
  [
    "replaces is a dict",
    "remember",
    { text: "x", kind: "project", about: ["a"], source: "inferred", replaces: {} },
    "error: 'dict' object is not iterable",
  ],
  [
    "replaces is true",
    "remember",
    { text: "x", kind: "project", about: ["a"], source: "inferred", replaces: true },
    "error: 'bool' object is not iterable",
  ],
  [
    "replaces is infinite",
    "remember",
    {
      text: "x",
      kind: "project",
      about: ["a"],
      source: "inferred",
      replaces: [Number.POSITIVE_INFINITY],
    },
    "error: cannot convert float Infinity to integer",
  ],
  [
    "replaces a fact that is not there",
    "remember",
    { text: "x", kind: "project", about: ["a"], source: "inferred", replaces: [99] },
    "error: no fact #99",
  ],
  ["forget a fact that is not there", "forget", { id: 99, why: "w" }, "error: no fact #99"],
  ["forget without an id", "forget", { why: "w" }, "error: no fact #0"],
  [
    "forget an id that is no number",
    "forget",
    { id: "x", why: "w" },
    "error: invalid literal for int() with base 10: 'x'",
  ],
  [
    "forget an id that is a list",
    "forget",
    { id: [1], why: "w" },
    "error: int() argument must be a string, a real number, or a bytes-like object, not 'list'",
  ],
  [
    "forget an id that is a dict",
    "forget",
    { id: {}, why: "w" },
    "error: int() argument must be a string, a real number, or a bytes-like object, not 'dict'",
  ],
  [
    "forget with a replacement that is no number",
    "forget",
    { id: 1, why: "w", replaced_by: "y" },
    "error: invalid literal for int() with base 10: 'y'",
  ],
  [
    "forget with a replacement that is not there",
    "forget",
    { id: 1, why: "w", replaced_by: 99 },
    "error: no fact #99",
  ],
  [
    "forget with a long why",
    "forget",
    { id: 1, why: "w".repeat(501) },
    "error: why is at most 500 characters",
  ],
];

test("test_a_tool_called_with_bad_arguments_answers_the_exact_error_text", async () => {
  const tmp = tmpDir();
  const g = graph(tmp);
  g.agents.remember(DEV, {
    text: "LIMIT is 10",
    kind: "project",
    about: ["src/api.py"],
    source: "read",
  }); // #1, so forget has one to name
  const tools = toolsOf(g, new Who("developer", { chat: "web:1", heard: () => "the human spoke" }));
  for (const [label, name, args, text] of BAD_ARGUMENTS) {
    const tool = tools.get(name);
    assert.ok(tool, name);
    assert.equal(await tool.handler(args), text, label);
  }
  // none of those wrote a thing: one fact, no topic, no closed fact
  const db = new DatabaseSync(path.join(tmp, "memory.db"));
  assert.deepEqual(rows(db, "SELECT id, state FROM fact"), [[1, "kept"]]);
  assert.deepEqual(rows(db, "SELECT id FROM entity WHERE kind = 'topic'"), []);
  db.close();
});

test("test_the_replaces_of_a_tool_is_read_as_python_reads_numbers", async () => {
  const g = graph(tmpDir());
  const tools = toolsOf(g, DEV);
  const remember = (replaces: unknown) =>
    tools.get("remember")?.handler({
      text: `LIMIT ${String(replaces)}`,
      kind: "project",
      about: ["src/api.py"],
      source: "inferred",
      replaces,
    });
  assert.equal(await remember([]), "remembered #1");
  assert.equal(await remember(["1"]), "remembered #2"); // a numeric string
  assert.equal(await remember([" 2 "]), "remembered #3"); // blanks around it are fine
  assert.equal(await remember([3.9]), "remembered #4"); // a float is cut, as int() does
  assert.equal(await remember([true]), "error: #1 is already retired"); // int(True) is 1, the fact retired above
});

test("test_the_recall_tool_reads_its_arguments_and_answers_as_recall_does", async () => {
  const g = graph(tmpDir());
  g.agents.remember(DEV, {
    text: "LIMIT is 10",
    kind: "project",
    about: ["src/api.py:1"],
    source: "read",
  });
  g.agents.remember(DEV, {
    text: "x is a topic",
    kind: "project",
    about: ["x"],
    source: "inferred",
  });
  g.agents.forget(DEV, 2, "gone");
  const recall = toolsOf(g, DEV).get("recall");
  assert.ok(recall);
  assert.equal(recall.read_only, true);
  assert.equal(await recall.handler({}), "error: give about or query");
  assert.equal(await recall.handler({ query: "limit" }), g.agents.recall(DEV, "limit"));
  assert.equal(
    await recall.handler({ about: ["src/api.py"], retired: true }),
    g.agents.recall(DEV, "", ["src/api.py"], { retired: true }),
  );
  // a string is walked letter by letter, as Python walks it: "xy" names x and y
  assert.equal(await recall.handler({ about: "xy" }), NOTHING);
  assert.equal(
    await recall.handler({ about: "xy", retired: true }),
    g.agents.recall(DEV, "", ["x"], { retired: true }),
  );
  await assert.rejects(recall.handler({ about: 5 }), new TypeError("'int' object is not iterable"));
  await assert.rejects(
    recall.handler({ about: {} }),
    new TypeError("'dict' object is not iterable"),
  );
  await assert.rejects(
    recall.handler({ about: true }),
    new TypeError("'bool' object is not iterable"),
  );
  await assert.rejects(
    recall.handler({ about: 1.5 }),
    new TypeError("'float' object is not iterable"),
  );
});

test("test_a_forget_tool_with_a_replacement_closes_the_fact_and_keeps_the_history", async () => {
  const g = graph(tmpDir());
  g.agents.remember(DEV, {
    text: "LIMIT is 10",
    kind: "project",
    about: ["src/api.py"],
    source: "read",
  });
  g.agents.remember(DEV, {
    text: "LIMIT is 20",
    kind: "project",
    about: ["src/api.py"],
    source: "inferred",
  });
  const forget = toolsOf(g, DEV).get("forget");
  assert.equal(await forget?.handler({ id: "1", why: "moved", replaced_by: "2" }), "forgot #1");
  assert.ok(g.human.show("#1").includes("retired"));
  assert.ok(g.human.show("#1").includes(", replaced by #2"));
});

test("test_the_tools_say_what_they_always_said", () => {
  const g = graph(tmpDir());
  // what the model is told: not the handler, nor the file a call writes or the shell command it
  // runs (none of these do)
  const spec = memoryTools(g.agents, DEV, true, null).map(
    ({ handler: _, writes, shell, ...rest }) => {
      assert.equal(writes, null);
      assert.equal(shell, null);
      return rest;
    },
  );
  const file = path.join(import.meta.dirname, "fixtures", "memory_tools.json");
  assert.deepEqual(spec, JSON.parse(readFileSync(file, "utf-8")));
  assert.deepEqual(
    memoryTools(g.agents, DEV, false, null).map((t) => t.name),
    ["recall"],
  );
});

/** Rows of a query as arrays, from a second connection to the same file. */
function rows(db: DatabaseSync, sql: string, ...p: (string | number)[]): unknown[][] {
  return db
    .prepare(sql)
    .all(...p)
    .map((row) => Object.values(row));
}

test("test_a_brief_longer_than_its_cap_ends_in_a_more_line_and_counts_only_what_it_shows", () => {
  const tmp = tmpDir();
  const g = graph(tmp);
  for (let i = 0; i < 40; i++) {
    g.agents.remember(DEV, {
      text: `fact number ${i} ${"q".repeat(i)}`,
      kind: "project",
      about: ["src/api.py"],
      source: "inferred",
    });
  }
  const coder = new Who("software-engineer", { feature: B, task: "t1" });
  const lines = g.agents.briefFiles(coder, ["src/api.py"]).split("\n");
  assert.equal(lines.length, 31); // the head, 29 facts, the more line
  assert.equal(lines[0], BRIEF_HEAD);
  assert.ok(lines[1].startsWith("- src/api.py · #"));
  assert.equal(lines[30], "...11 more: recall(about=[...])");
  const db = new DatabaseSync(path.join(tmp, "memory.db"));
  assert.deepEqual(rows(db, "SELECT COUNT(*) FROM fact WHERE used = 1"), [[29]]);
  db.close();
});

test("test_a_request_brief_counts_the_reads_of_the_decisions_and_facts_it_shows", () => {
  const tmp = tmpDir();
  const g = graph(tmp);
  rejected(g);
  g.agents.remember(DEV, {
    text: "the monthly report is slow",
    kind: "project",
    about: ["reports"],
    source: "inferred",
  });
  const out = g.agents.briefRequest(
    new Who("business-analyst", { feature: B }),
    "monthly report PDF",
  );
  assert.deepEqual(out.replace(/\d{4}-\d\d-\d\d/g, "DATE").split("\n"), [
    BRIEF_HEAD,
    `- feature ${A} "Export PDF": change gate (task api): rejected: do not call the API in the loop`,
    "- #2 project: the monthly report is slow · about reports · developer in chat, DATE · inferred",
  ]);
  const db = new DatabaseSync(path.join(tmp, "memory.db"));
  assert.deepEqual(rows(db, "SELECT id, used FROM fact ORDER BY id"), [
    [1, 1],
    [2, 1],
  ]);
  db.close();
});

test("test_a_human_forgetting_a_pending_fact_deletes_it_for_good", () => {
  const tmp = tmpDir();
  const g = graph(tmp);
  const writer = new Who("software-engineer", { feature: A, task: "api", gated: true });
  g.agents.remember(writer, {
    text: "the client retries twice",
    kind: "project",
    about: ["src/api.py"],
    source: "inferred",
  });
  assert.equal(g.human.forget(1, "no").text, "forgot #1");
  const db = new DatabaseSync(path.join(tmp, "memory.db"));
  assert.deepEqual(rows(db, "SELECT COUNT(*) FROM fact"), [[0]]);
  assert.deepEqual(rows(db, "SELECT COUNT(*) FROM about"), [[0]]);
  assert.deepEqual(rows(db, "SELECT COUNT(*) FROM search WHERE ref = 'fact:1'"), [[0]]);
  db.close();
  assert.equal(g.agents.recall(writer, "retries"), NOTHING);
});

test("test_a_proposal_that_no_longer_holds_says_it_is_out_of_date", () => {
  const g = graph(tmpDir());
  const h = new Who("human", { chat: "web:1" });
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
});

test("test_a_note_that_cites_a_feature_id_mentions_it_in_lint", () => {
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
});

test("test_the_vault_copies_the_auto_memory_notes_as_they_are", () => {
  const tmp = tmpDir();
  const g = new Memory(path.join(tmp, "memory.db"), null, path.join(tmp, "notes"));
  mkdirSync(path.join(tmp, "notes"));
  const body = "---\ndescription: answer in Vietnamese\n---\nThe human wants Vietnamese.\n";
  writeFileSync(path.join(tmp, "notes", "lang.md"), body, "utf-8");
  const vault = path.join(tmp, "vault");
  assert.equal(exportVault(g.human, vault), 1);
  assert.equal(readFileSync(path.join(vault, "notes", "lang.md"), "utf-8"), body);
});

function rejected(g: Memory, fid = A): void {
  g.harness.feature(fid, "Export PDF", "export the report as PDF");
  g.harness.planned(fid, [["api", "software-engineer", ["src/api.py"]]]);
  g.harness.decided(
    fid,
    0,
    {
      gate: "change",
      task: "api",
      approved: false,
      by: "human",
      reason: "do not call the API in the loop",
    },
    ["src/api.py"],
  );
}

/** The tables a graph keeps, as lines, without the clocks (what is stored must not change). */
function dump(file: string): string[] {
  const db = new DatabaseSync(file);
  const out: string[] = [];
  const table = (name: string, sql: string) => {
    out.push(`-- ${name}`);
    for (const row of rows(db, sql)) out.push(JSON.stringify(row));
  };
  table("entity", "SELECT id, kind, name, aliases, body FROM entity ORDER BY id");
  table(
    "fact",
    "SELECT id, key, text, kind, source, quote, role, feature, task, chat, state, replaced_by, " +
      "why, retiring, confirmed, used FROM fact ORDER BY id",
  );
  table("about", "SELECT fact, entity, line, sha FROM about ORDER BY fact, entity");
  table("edge", "SELECT src, rel, dst FROM edge ORDER BY src, rel, dst");
  table("search", "SELECT ref, body FROM search ORDER BY ref");
  table("proposal", "SELECT n, op, ids, text, why FROM proposal ORDER BY n");
  db.close();
  return out.map((l) => l.replace(/"at\\?":[0-9.e+-]+/g, '"at":0'));
}

/** Everything the memory tells an agent or a human, after a run that touches each part of it. */
async function transcript(tmp: string): Promise<string> {
  const g = graph(tmp);
  mkdirSync(path.join(tmp, "notes"), { recursive: true });
  const out: string[] = [];
  const say = (label: string, text: string) => out.push(`## ${label}\n${text}`);
  const said = new Who("developer", { chat: "web:1", heard: () => "keep LIMIT at 10, please" });
  const writer = new Who("software-engineer", { feature: A, task: "api", gated: true });
  const other = new Who("software-engineer", { feature: B, task: "t1" });

  rejected(g);
  g.harness.feature(B, "Faster export", "make the PDF export faster");
  g.harness.decided(
    B,
    0,
    { gate: "spec", task: null, approved: false, by: "human", reason: "too vague" },
    [],
  );
  g.harness.decided(
    B,
    1,
    { gate: "plan", task: null, approved: true, by: "human", reason: "go ahead" },
    [],
  );
  g.harness.decided(
    B,
    2,
    { gate: "plan", task: null, approved: true, by: "checks", reason: "passed" },
    [],
  );
  g.harness.changed(A, "api", ["src/api.py", "../outside.py"]);
  say(
    "read",
    g.agents.remember(DEV, {
      text: "LIMIT is 10",
      kind: "project",
      about: ["src/api.py:1"],
      source: "read",
    }).text,
  );
  say(
    "said",
    g.agents.remember(said, {
      text: "LIMIT stays 10",
      kind: "decision",
      about: ["src/api.py"],
      source: "said",
      quote: "keep  LIMIT at 10",
    }).text,
  );
  say(
    "inferred",
    g.agents.remember(DEV, {
      text: "the vendor allows 10 requests/s",
      kind: "reference",
      about: ["vendor API", "pdf export"],
      source: "inferred",
    }).text,
  );
  say(
    "similar",
    g.agents.remember(DEV, {
      text: "the vendor allows 20 requests/s",
      kind: "reference",
      about: ["vendor-api"],
      source: "inferred",
      replaces: [3],
    }).text,
  );
  say(
    "decided",
    g.agents.remember(writer, {
      text: "PDF export was dropped for the loop",
      kind: "decision",
      about: [A, "src/api.py"],
      source: "decided",
    }).text,
  );
  say(
    "pending",
    g.agents.remember(writer, {
      text: "the client retries twice",
      kind: "project",
      about: ["src/api.py:7", "Retries"],
      source: "inferred",
    }).text,
  );
  say("ask", g.agents.forget(writer, 1, "LIMIT moved", 4).text);
  say("ask again", g.agents.forget(other, 1, "no").text);
  say("forget", g.agents.forget(DEV, 3, "now 20", 4).text);
  say("no replacement", g.agents.forget(DEV, 2, "x", 77).text);
  g.harness.skillSaved("release-notes", "when releasing", "web:1");
  g.harness.skillSaved("release-notes", "when releasing, newer", "web:1");
  g.harness.steered("rule", "tests skipped", "never skip tests", "CLAUDE.md");
  say("recall file", g.agents.recall(DEV, "", ["src/api.py"]));
  say("recall history", g.agents.recall(DEV, "vendor", ["vendor API"], { retired: true }));
  say("recall writer", g.agents.recall(writer, "retries"));
  say("recall none", g.agents.recall(DEV, "unheard of words"));
  say("brief files", g.agents.briefFiles(other, ["src/api.py", "CLAUDE.md", "src/other.py"]));
  say(
    "brief request",
    g.agents.briefRequest(new Who("business-analyst", { feature: B }), "export the PDF report"),
  );
  say("pending text", g.harness.pendingText(A, "api"));
  say("pending text ui", g.harness.pendingText(A, "ui"));
  say("overview", g.human.overview());
  for (const what of [
    "#1",
    "2",
    "src/api.py",
    A,
    `task:${A}/api`,
    "vendor API",
    "skill:release-notes",
    "#99",
    "nope",
  ]) {
    say(`show ${what}`, g.human.show(what));
  }
  writeFileSync(path.join(tmp, "repo", "src", "api.py"), "LIMIT = 20\n", "utf-8");
  writeFileSync(
    path.join(tmp, "notes", "api.md"),
    `---\ndescription: the limit\n---\nIt is in \`src/api.py\`, see ${A}.\n`,
    "utf-8",
  );
  say("overview stale", g.human.overview());
  say("recall stale", g.agents.recall(DEV, "", ["src/api.py"]));
  g.harness.settle(A, "api", { approved: true, human: false });
  say("waiting", g.human.unownedRequests().join("\n"));
  const about = (text: string, topic: string) =>
    g.agents.remember(DEV, { text, kind: "project", about: [topic], source: "inferred" });
  about("Billing runs nightly", "billing");
  about("billing runs nightly!", "billing");
  about("PDF is built in a queue", "pdf exports");
  const found = g.cleanup.lint();
  say("lint", found.map((f) => f.line).join("\n"));
  say("context", g.cleanup.context(found));
  const shown = g.cleanup.propose([
    { op: "retire", ids: ["#8"], why: "code changed" },
    { op: "rewrite", ids: ["13", "#14"], text: "Billing runs nightly", why: "dup" },
    { op: "merge", ids: ["pdf export", "pdf exports"], why: "same thing" },
    { op: "retire", ids: ["#99"], why: "no such fact" },
    { op: "rewrite", ids: ["#4"], why: "no text" },
    { op: "delete", ids: ["#4"], why: "bad op" },
  ]);
  say("propose", shown.join("\n"));
  out.push(...dump(path.join(tmp, "memory.db")));
  say("apply 3 (merge)", g.cleanup.apply(3));
  say("apply 2 (rewrite)", g.cleanup.apply(2));
  say("apply 1 (retire)", g.cleanup.apply(1));
  say("apply 1 again", g.cleanup.apply(1));
  say("human forget", g.human.forget(1, "").text);
  say("keep", g.human.keep(1));
  say("rm", g.human.rm(9).text);
  say("rm again", g.human.rm(9).text);
  g.harness.settle(A, null, { approved: false, human: true });
  out.push(...dump(path.join(tmp, "memory.db")));
  const vault = g.human.vault();
  out.push(
    "-- vault",
    JSON.stringify(
      vault.entities.map((e) => ({
        ...e,
        facts: e.facts.map((f) => ({ ...f, at: 0, until: f.until === null ? null : 0 })),
      })),
    ),
  );
  g.harness.dropFeature(A);
  out.push(...dump(path.join(tmp, "memory.db")));
  return `${out.join("\n").replace(/\d{4}-\d\d-\d\d/g, "DATE")}\n`;
}

test("test_the_memory_tells_agents_and_humans_what_it_always_told_and_stores_what_it_always_stored", async () => {
  const text = await transcript(tmpDir());
  const file = path.join(import.meta.dirname, "fixtures", "memory_transcript.txt");
  assert.equal(text, readFileSync(file, "utf-8"));
});

/** The core of a graph, built without it: the store, the entities of a repo and the facts. */
function core(tmp: string) {
  const repo = path.join(tmp, "repo");
  mkdirSync(path.join(repo, "src"), { recursive: true });
  writeFileSync(path.join(repo, "src", "api.py"), "LIMIT = 10\n", "utf-8");
  const store = new Store(path.join(tmp, "memory.db"));
  const entities = new Entities(store, repo);
  return { store, entities, facts: new Facts(store, entities) };
}

test("test_store_one_answers_the_row_and_fails_loudly_when_there_is_none", () => {
  const { store } = core(tmpDir());
  store.run("INSERT INTO entity(id, kind, name) VALUES ('topic:a', 'topic', 'a')");
  const row = store.one<{ name: string }>("SELECT name FROM entity WHERE id = ?", "topic:a");
  assert.equal(row.name, "a");
  assert.throws(
    () => store.one("SELECT name FROM entity WHERE id = ?", "topic:b"),
    /no row: SELECT name FROM entity WHERE id = \? \[topic:b\]/,
  );
});

test("test_a_transaction_inside_another_commits_or_rolls_back_with_the_outer_one", () => {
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
});

test("test_entities_find_never_makes_what_resolve_makes", () => {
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

test("test_facts_add_hashes_the_files_of_what_was_read_or_inferred_and_nothing_else", () => {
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
});

test("test_facts_add_with_a_key_writes_it_once", () => {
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
});

test("test_a_skill_saved_again_retires_the_older_fact_and_not_the_new_one", () => {
  const g = graph(tmpDir());
  g.harness.skillSaved("deploy-app", "first", "web:1");
  g.harness.skillSaved("deploy-app", "second", "web:1");
  g.harness.skillSaved("deploy-app", "third", "web:1");
  const shown = g.human.show("skill:deploy-app");
  assert.ok(shown.includes("- #3 reference: skill deploy-app: third"));
  assert.ok(shown.includes("#1 reference: skill deploy-app: first"));
  assert.ok(shown.includes("skill saved again, replaced by #2"));
  assert.ok(shown.includes("skill saved again, replaced by #3"));
});

test("test_context_holds_the_facts_of_a_crowded_task", () => {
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
});

test("test_context_holds_the_fact_of_a_topic_whose_name_has_a_bar", () => {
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
});

test("test_lint_findings_keep_the_ids_of_what_each_line_is_about", () => {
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
});

test("test_facts_hand_a_retirement_to_the_human_clear_it_or_keep_the_fact", () => {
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
  const who = new Who("software-engineer", { feature: A, task: "t1", gated: true });
  const requested = () => store.one<{ r: string | null }>("SELECT retiring AS r FROM fact").r;
  facts.close(who, id, "moved", null, 5);
  const [waiting] = facts.retireRequests(A, "t1");
  assert.deepEqual(facts.unowned(), []);
  facts.releaseRequest(waiting);
  assert.equal(waiting.request.feature, A); // the request it was handed is not changed
  assert.equal(
    requested(),
    '{"feature":"","task":"t1","why":"moved","by":"software-engineer","replaced_by":null,"at":5}',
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
