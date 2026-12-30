import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Caller, Memory, NOTHING_RECALLED } from "../src/memory/index.ts";
import { memoryTools } from "../src/memory/tools.ts";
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
const DEV = new Caller("developer", { chat: "web:1" });

function graph(tmp: string): Memory {
  const repo = path.join(tmp, "repo");
  mkdirSync(path.join(repo, "src"), { recursive: true });
  writeFileSync(path.join(repo, "src", "api.py"), "LIMIT = 10\n", "utf-8");
  return new Memory(path.join(tmp, "memory.db"), repo);
}

/** Rows of a query as arrays, from a second connection to the same file. */
function rows(db: DatabaseSync, sql: string, ...p: (string | number)[]): unknown[][] {
  return db
    .prepare(sql)
    .all(...p)
    .map((row) => Object.values(row));
}

test("test_remember_and_forget_answer_with_the_fact_and_say_it_in_the_chat", async () => {
  // remember and forget answer with the fact and whether it was done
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
  const writer = new Caller("software-engineer", { feature: A, task: "t1", gated: true });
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
  // a human forget confirms the replacement and an agents does not
  {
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
    const asker = new Caller("software-engineer", { feature: A, task: "t1", gated: true });
    g.agents.forget(asker, 3, "moved", 4);
    g.harness.settle(A, "t1", { approved: true, human: true }); // the human approves: #3 retires, #4 is confirmed
    assert.equal(confirmed(4), 1);
  }
  // the remember tool tells the chat what was kept and not what failed
  {
    const g = graph(tmpDir());
    const told: string[] = [];
    const who = new Caller("developer", { chat: "web:1" });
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
  }
});

/** The tools of `who` by name. */
function toolsOf(g: Memory, who: Caller) {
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
    { id: 1, why: "w", replacedBy: "y" },
    "error: invalid literal for int() with base 10: 'y'",
  ],
  [
    "forget with a replacement that is not there",
    "forget",
    { id: 1, why: "w", replacedBy: 99 },
    "error: no fact #99",
  ],
  [
    "forget with a long why",
    "forget",
    { id: 1, why: "w".repeat(501) },
    "error: why is at most 500 characters",
  ],
];

test("test_the_tools_read_their_arguments_as_python_reads_them_and_answer_exact_errors", async () => {
  // a tool called with bad arguments answers the exact error text
  const tmp = tmpDir();
  const g = graph(tmp);
  g.agents.remember(DEV, {
    text: "LIMIT is 10",
    kind: "project",
    about: ["src/api.py"],
    source: "read",
  }); // #1, so forget has one to name
  const tools = toolsOf(
    g,
    new Caller("developer", { chat: "web:1", heard: () => "the human spoke" }),
  );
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
  // the replaces of a tool is read as python reads numbers
  {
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
  }
  // the recall tool reads its arguments and answers as recall does
  {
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
    assert.equal(recall.readOnly, true);
    assert.equal(await recall.handler({}), "error: give about or query");
    assert.equal(await recall.handler({ query: "limit" }), g.agents.recall(DEV, "limit"));
    assert.equal(
      await recall.handler({ about: ["src/api.py"], retired: true }),
      g.agents.recall(DEV, "", ["src/api.py"], { retired: true }),
    );
    // a string is walked letter by letter, as Python walks it: "xy" names x and y
    assert.equal(await recall.handler({ about: "xy" }), NOTHING_RECALLED);
    assert.equal(
      await recall.handler({ about: "xy", retired: true }),
      g.agents.recall(DEV, "", ["x"], { retired: true }),
    );
    await assert.rejects(
      recall.handler({ about: 5 }),
      new TypeError("'int' object is not iterable"),
    );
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
  }
  // a forget tool with a replacement closes the fact and keeps the history
  {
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
    assert.equal(await forget?.handler({ id: "1", why: "moved", replacedBy: "2" }), "forgot #1");
    assert.ok(g.human.show("#1").includes("retired"));
    assert.ok(g.human.show("#1").includes(", replaced by #2"));
  }
});

test("test_the_tools_say_what_they_always_said", () => {
  // the tools say what they always said
  const g = graph(tmpDir());
  // what the model is told: not the handler, nor the file a call writes or the shell command it
  // runs (none of these do), nor that a call keeps something (the two that write do)
  const spec = memoryTools(g.agents, DEV, true, null).map(
    ({ handler: _, writes, shell, keeps, ...rest }) => {
      assert.equal(writes, null);
      assert.equal(shell, null);
      assert.equal(keeps, rest.name !== "recall");
      return rest;
    },
  );
  const file = path.join(import.meta.dirname, "support", "fixtures", "memory_tools.json");
  assert.deepEqual(spec, JSON.parse(readFileSync(file, "utf-8")));
  assert.deepEqual(
    memoryTools(g.agents, DEV, false, null).map((t) => t.name),
    ["recall"],
  );
});
