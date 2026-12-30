import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import type { HarnessTool } from "../src/core/domain.ts";
import { Caller, Memory, NOTHING_RECALLED } from "../src/memory/index.ts";
import { memoryTools } from "../src/memory/tools.ts";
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
const DEVELOPER = new Caller("developer", { chat: "web:1" });

function graph(tmp: string): Memory {
  const repo = path.join(tmp, "repo");
  mkdirSync(path.join(repo, "src"), { recursive: true });
  writeFileSync(path.join(repo, "src", "api.py"), "LIMIT = 10\n", "utf-8");
  return new Memory(path.join(tmp, "memory.db"), repo);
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

test("test_remember_and_forget_answer_with_the_fact_and_say_it_in_the_chat", async () => {
  const memory = graph(temporaryFolder());
  const first = memory.agents.remember(DEVELOPER, {
    text: "LIMIT is 10",
    kind: "project",
    about: ["src/api.py:1"],
    source: "read",
  });
  assert.deepEqual(first, { id: 1, done: true, text: "remembered #1" });
  const wrong = memory.agents.remember(DEVELOPER, {
    text: "x",
    kind: "user",
    about: ["topic"],
    source: "inferred",
  });
  assert.equal(wrong.id, null);
  assert.equal(wrong.done, false);
  assert.ok(wrong.text.startsWith("error: kind"));
  const writer = new Caller("software-engineer", {
    feature: FEATURE_A,
    task: "t1",
    writesWaitForGate: true,
  });
  const requested = memory.agents.forget(writer, 1, "moved");
  assert.deepEqual(requested, {
    id: 1,
    done: false,
    text: "#1 will be retired if the human approves at the next gate",
  });
  assert.deepEqual(memory.agents.forget(DEVELOPER, 99, "x"), {
    id: 99,
    done: false,
    text: "error: no fact #99",
  });
  memory.human.declineRetirement(1);
  assert.deepEqual(memory.agents.forget(DEVELOPER, 1, "moved"), {
    id: 1,
    done: true,
    text: "forgot #1",
  });
  const aHumanForgetConfirmsTheReplacementAndAnAgentsDoesNot = (): void => {
    const tmp = temporaryFolder();
    const confirmed = (fact: number): unknown =>
      query(tmp, "SELECT confirmed FROM fact WHERE id = ?", fact)[0][0];
    const memory = graph(tmp);
    memory.agents.remember(DEVELOPER, {
      text: "LIMIT is 10",
      kind: "project",
      about: ["src/api.py:1"],
      source: "read",
    });
    memory.agents.remember(DEVELOPER, {
      text: "LIMIT is 20",
      kind: "project",
      about: ["src/api.py:1"],
      source: "inferred",
    });
    memory.agents.forget(DEVELOPER, 1, "moved", 2);
    assert.equal(confirmed(2), 0);
    memory.agents.remember(DEVELOPER, {
      text: "LIMIT is 30",
      kind: "project",
      about: ["src/api.py:1"],
      source: "inferred",
    });
    memory.agents.remember(DEVELOPER, {
      text: "LIMIT is 40",
      kind: "project",
      about: ["src/api.py:1"],
      source: "inferred",
    });
    const asker = new Caller("software-engineer", {
      feature: FEATURE_A,
      task: "t1",
      writesWaitForGate: true,
    });
    memory.agents.forget(asker, 3, "moved", 4);
    memory.harness.settle(FEATURE_A, "t1", { approved: true, human: true });
    assert.equal(confirmed(4), 1);
  };
  aHumanForgetConfirmsTheReplacementAndAnAgentsDoesNot();
  const theRememberToolTellsTheChatWhatWasKeptAndNotWhatFailed = async (): Promise<void> => {
    const memory = graph(temporaryFolder());
    const told: string[] = [];
    const who = new Caller("developer", { chat: "web:1" });
    const say = async (line: string): Promise<void> => void told.push(line);
    const tools = new Map(
      memoryTools(memory.agents, who, { canWrite: true, told: say }).map((t) => [t.name, t]),
    );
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
  };
  await theRememberToolTellsTheChatWhatWasKeptAndNotWhatFailed();
});

function toolsOf(memory: Memory, who: Caller): Map<string, HarnessTool> {
  return new Map(
    memoryTools(memory.agents, who, { canWrite: true, told: null }).map((t) => [t.name, t]),
  );
}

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
  const tmp = temporaryFolder();
  const memory = graph(tmp);
  memory.agents.remember(DEVELOPER, {
    text: "LIMIT is 10",
    kind: "project",
    about: ["src/api.py"],
    source: "read",
  });
  const tools = toolsOf(
    memory,
    new Caller("developer", { chat: "web:1", humanWords: () => "the human spoke" }),
  );
  for (const [label, name, args, text] of BAD_ARGUMENTS) {
    const tool = tools.get(name);
    assert.ok(tool, name);
    assert.equal(await tool.handler(args), text, label);
  }
  const database = new DatabaseSync(path.join(tmp, "memory.db"));
  assert.deepEqual(rows(database, "SELECT id, state FROM fact"), [[1, "kept"]]);
  assert.deepEqual(rows(database, "SELECT id FROM entity WHERE kind = 'topic'"), []);
  database.close();
  const theReplacesOfAToolIsReadAsPythonReadsNumbers = async (): Promise<void> => {
    const memory = graph(temporaryFolder());
    const tools = toolsOf(memory, DEVELOPER);
    const remember = (replaces: unknown): Promise<string> | undefined =>
      tools.get("remember")?.handler({
        text: `LIMIT ${String(replaces)}`,
        kind: "project",
        about: ["src/api.py"],
        source: "inferred",
        replaces,
      });
    assert.equal(await remember([]), "remembered #1");
    assert.equal(await remember(["1"]), "remembered #2", "a numeric string");
    assert.equal(await remember([" 2 "]), "remembered #3", "blanks around it are fine");
    assert.equal(await remember([3.9]), "remembered #4", "a float is cut, as int() does");
    assert.equal(
      await remember([true]),
      "error: #1 is already retired",
      "int(True) is 1, the fact retired above",
    );
  };
  await theReplacesOfAToolIsReadAsPythonReadsNumbers();
  const theRecallToolReadsItsArgumentsAndAnswersAsRecallDoes = async (): Promise<void> => {
    const memory = graph(temporaryFolder());
    memory.agents.remember(DEVELOPER, {
      text: "LIMIT is 10",
      kind: "project",
      about: ["src/api.py:1"],
      source: "read",
    });
    memory.agents.remember(DEVELOPER, {
      text: "x is a topic",
      kind: "project",
      about: ["x"],
      source: "inferred",
    });
    memory.agents.forget(DEVELOPER, 2, "gone");
    const recall = toolsOf(memory, DEVELOPER).get("recall");
    assert.ok(recall);
    assert.equal(recall.readOnly, true);
    assert.equal(await recall.handler({}), "error: give about or query");
    assert.equal(
      await recall.handler({ query: "limit" }),
      memory.agents.recall(DEVELOPER, { query: "limit" }),
    );
    assert.equal(
      await recall.handler({ about: ["src/api.py"], retired: true }),
      memory.agents.recall(DEVELOPER, { about: ["src/api.py"], retired: true }),
    );
    assert.equal(await recall.handler({ about: "xy" }), NOTHING_RECALLED);
    assert.equal(
      await recall.handler({ about: "xy", retired: true }),
      memory.agents.recall(DEVELOPER, { about: ["x"], retired: true }),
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
  };
  await theRecallToolReadsItsArgumentsAndAnswersAsRecallDoes();
  const aForgetToolWithAReplacementClosesTheFactAndKeepsTheHistory = async (): Promise<void> => {
    const memory = graph(temporaryFolder());
    memory.agents.remember(DEVELOPER, {
      text: "LIMIT is 10",
      kind: "project",
      about: ["src/api.py"],
      source: "read",
    });
    memory.agents.remember(DEVELOPER, {
      text: "LIMIT is 20",
      kind: "project",
      about: ["src/api.py"],
      source: "inferred",
    });
    const forget = toolsOf(memory, DEVELOPER).get("forget");
    assert.equal(await forget?.handler({ id: "1", why: "moved", replacedBy: "2" }), "forgot #1");
    assert.ok(memory.human.show("#1").includes("retired"));
    assert.ok(memory.human.show("#1").includes(", replaced by #2"));
  };
  await aForgetToolWithAReplacementClosesTheFactAndKeepsTheHistory();
});

test("test_the_tools_say_what_they_always_said", () => {
  const memory = graph(temporaryFolder());
  const spec = memoryTools(memory.agents, DEVELOPER, { canWrite: true, told: null }).map(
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
    memoryTools(memory.agents, DEVELOPER, { canWrite: false, told: null }).map((t) => t.name),
    ["recall"],
  );
});
