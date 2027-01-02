import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Caller, Memory } from "../src/memory/index.ts";
import { temporaryFolder } from "./support/helpers.ts";

const FEATURE_A = "aaaaaaaa";
const FEATURE_B = "bbbbbbbb";
const DEVELOPER = new Caller("developer", { chat: "web:1" });

function graph(tmp: string): Memory {
  const repo = path.join(tmp, "repo");
  mkdirSync(path.join(repo, "src"), { recursive: true });
  writeFileSync(path.join(repo, "src", "api.py"), "LIMIT = 10\n", "utf-8");
  return new Memory(path.join(tmp, "memory.db"), repo);
}

function limit(memory: Memory): void {
  memory.agents.remember(DEVELOPER, {
    text: "LIMIT is 10",
    kind: "project",
    about: ["src/api.py:1"],
    source: "read",
  });
}

function counts(memory: Memory, id: number): [number, number, number] {
  const fact = memory.human.list().find((r) => r.id === id);
  assert.ok(fact);
  return [fact.briefed, fact.passed, fact.rejected];
}

test("test_a_chats_answers_are_briefed_to_the_next_agent_only_with_a_reason", () => {
  const memory = graph(temporaryFolder());
  const reason = "no retry loop in the route, use callJson";
  memory.harness.chatAnswered({
    chat: "web:1",
    change: 12,
    verdict: "rejected",
    reason,
    files: ["src/api.py", "../outside.py"],
  });
  memory.harness.chatAnswered({
    chat: "web:1",
    change: 12,
    verdict: "rejected",
    reason,
    files: ["src/api.py"],
  });
  const brief = memory.agents.briefFiles(new Caller("developer", { chat: "web:2" }), [
    "src/api.py",
  ]);
  assert.equal(brief.split("\n").length, 2, `the head and one fact:\n${brief}`);
  assert.ok(brief.includes(`chat change #12: rejected: ${reason}`), brief);
  assert.ok(brief.includes("human") && brief.includes("decided"), brief);
  const aChatAnswerWithoutAReasonIsNoFact = (): void => {
    const memory = graph(temporaryFolder());
    memory.harness.chatAnswered({
      chat: "web:1",
      change: 1,
      verdict: "rejected",
      reason: "  ",
      files: ["src/api.py"],
    });
    memory.harness.chatAnswered({
      chat: "web:1",
      change: 2,
      verdict: "approved",
      reason: "",
      files: ["src/api.py"],
    });
    assert.deepEqual(memory.human.list(), []);
  };
  aChatAnswerWithoutAReasonIsNoFact();
});

test("test_briefed_facts_count_one_verdict_per_answer_and_a_rejected_one_is_linted", () => {
  const memory = graph(temporaryFolder());
  limit(memory);
  const dev = new Caller("developer", { chat: "web:2" });
  memory.agents.briefFiles(dev, ["src/api.py"]);
  memory.agents.briefFiles(dev, ["src/api.py"]);
  memory.harness.chatAnswered({
    chat: "web:2",
    change: 1,
    verdict: "rejected",
    reason: "",
    files: [],
  });
  assert.deepEqual(counts(memory, 1), [2, 0, 1]);
  memory.harness.chatAnswered({
    chat: "web:2",
    change: 2,
    verdict: "approved",
    reason: "",
    files: [],
  });
  assert.deepEqual(counts(memory, 1), [2, 0, 1]);
  memory.agents.briefFiles(dev, ["src/api.py"]);
  memory.harness.chatAnswered({
    chat: "web:2",
    change: 3,
    verdict: "approved",
    reason: "",
    files: [],
  });
  assert.deepEqual(counts(memory, 1), [3, 1, 1]);
  assert.match(memory.human.show("#1"), /briefed 3 · passed 1 · rejected 1/);
  const other = new Caller("developer", { chat: "web:9" });
  memory.agents.briefFiles(other, ["src/api.py"]);
  memory.harness.chatAnswered({
    chat: "web:2",
    change: 4,
    verdict: "rejected",
    reason: "",
    files: [],
  });
  assert.deepEqual(counts(memory, 1), [4, 1, 1]);
  const aGateAnswerCountsForTheFactsItsTaskWasBriefedWith = (): void => {
    const memory = graph(temporaryFolder());
    limit(memory);
    const coder = new Caller("software-engineer", { feature: FEATURE_B, task: "t1" });
    memory.agents.briefFiles(coder, ["src/api.py"]);
    memory.harness.settle(FEATURE_B, "t2", { approved: false, human: true });
    assert.deepEqual(counts(memory, 1), [1, 0, 0]);
    memory.harness.settle(FEATURE_B, "t1", { approved: true, human: true });
    assert.deepEqual(counts(memory, 1), [1, 1, 0]);
    memory.harness.settle(FEATURE_B, "t1", { approved: false, human: true });
    assert.deepEqual(counts(memory, 1), [1, 1, 0], "the brief counted once");
    const planner = new Caller("tech-lead", { feature: FEATURE_B });
    memory.agents.briefRequest(planner, "what is the LIMIT");
    memory.harness.settle(FEATURE_B, null, { approved: false, human: true });
    assert.deepEqual(counts(memory, 1), [2, 1, 1]);
  };
  aGateAnswerCountsForTheFactsItsTaskWasBriefedWith();
  const aFactOftenBriefedAndMostlyRejectedAfterIsALintFinding = (): void => {
    const memory = graph(temporaryFolder());
    limit(memory);
    const coder = new Caller("software-engineer", { feature: FEATURE_B, task: "t1" });
    const round = (approved: boolean): void => {
      memory.agents.briefFiles(coder, ["src/api.py"]);
      memory.harness.settle(FEATURE_B, "t1", { approved, human: true });
    };
    for (let i = 0; i < 3; i++) round(false);
    assert.deepEqual(memory.cleanup.lint(), [], "briefed 3 times: too few");
    round(true);
    const [found] = memory.cleanup.lint();
    assert.equal(
      found.line,
      "#1 handed to 4 runs, 3 were rejected after it: read it again, or forget it",
    );
    assert.deepEqual(found.facts, [1]);
    round(true);
    round(true);
    assert.deepEqual(memory.cleanup.lint(), [], "3 rejected against 3 passed");
  };
  aFactOftenBriefedAndMostlyRejectedAfterIsALintFinding();
});

test("test_a_request_brief_ranks_decisions_and_a_check_retires_the_decisions_it_came_from", () => {
  const tmp = temporaryFolder();
  const memory = graph(tmp);
  memory.agents.remember(DEVELOPER, {
    text: "login session cookies expire; login session cookies are renewed",
    kind: "project",
    about: ["src/api.py"],
    source: "inferred",
  });
  memory.harness.chatAnswered({
    chat: "web:1",
    change: 7,
    verdict: "rejected",
    reason: "login session must not outlive 30 min",
    files: ["src/api.py"],
  });
  const database = new DatabaseSync(path.join(tmp, "memory.db"));
  const order = database
    .prepare("SELECT ref FROM search WHERE search MATCH ? ORDER BY bm25(search)")
    .all('"login" OR "session" OR "cookies"')
    .map((r) => r.ref);
  database.close();
  assert.deepEqual(order, ["fact:1", "fact:2"], "the guess matches best");
  const brief = memory.agents.briefRequest(
    new Caller("tech-lead", { feature: FEATURE_B }),
    "login session cookies",
  );
  const lines = brief.split("\n");
  assert.ok(lines[1].includes("#2 decision"), brief);
  assert.ok(lines[2].includes("#1 project"), brief);
  const enforcingACheckRetiresTheDecisionsItCameFromWithWhyAndTheReplacement = (): void => {
    const memory = graph(temporaryFolder());
    memory.harness.recordDecision(
      FEATURE_A,
      0,
      {
        gate: "change",
        task: "api",
        approved: false,
        decidedBy: "human",
        reason: "console.log left",
      },
      ["src/api.py"],
    );
    memory.harness.chatAnswered({
      chat: "web:1",
      change: 12,
      verdict: "rejected",
      reason: "no console output",
      files: ["src/api.py"],
    });
    memory.harness.chatAnswered({
      chat: "web:1",
      change: 13,
      verdict: "rejected",
      reason: "unrelated",
      files: ["src/api.py"],
    });
    const replacedBy = memory.harness.recordRetroChoice(
      "check",
      "console.log left",
      "no-console",
      "src/api.py",
    );
    assert.equal(typeof replacedBy, "number");
    const retired = memory.harness.enforced(
      [`decision:${FEATURE_A}:0`, "chat-decision:12", "chat-decision:99"],
      "enforced by check no-console",
      replacedBy,
    );
    assert.equal(retired, 2);
    assert.equal(
      memory.harness.enforced([`decision:${FEATURE_A}:0`], "again", replacedBy),
      0,
      "already retired",
    );
    const brief = memory.agents.briefFiles(new Caller("developer", { chat: "web:2" }), [
      "src/api.py",
    ]);
    assert.ok(!brief.includes("#1 ") && !brief.includes("#2 "), brief);
    assert.ok(brief.includes("unrelated") && brief.includes("no-console"), brief);
    const old = memory.agents.recall(DEVELOPER, { about: ["src/api.py"], retired: true });
    assert.ok(
      old.includes(`retired`) &&
        old.includes(`enforced by check no-console, replaced by #${replacedBy}`),
      old,
    );
  };
  enforcingACheckRetiresTheDecisionsItCameFromWithWhyAndTheReplacement();
});
