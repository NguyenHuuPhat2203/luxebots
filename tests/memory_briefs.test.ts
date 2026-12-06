import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Memory, Who } from "../src/memory/index.ts";
import { tmpDir } from "./support/helpers.ts";

const A = "aaaaaaaa";
const B = "bbbbbbbb";
const DEV = new Who("developer", { chat: "web:1" });

function graph(tmp: string): Memory {
  const repo = path.join(tmp, "repo");
  mkdirSync(path.join(repo, "src"), { recursive: true });
  writeFileSync(path.join(repo, "src", "api.py"), "LIMIT = 10\n", "utf-8");
  return new Memory(path.join(tmp, "memory.db"), repo);
}

function limit(g: Memory): void {
  g.agents.remember(DEV, {
    text: "LIMIT is 10",
    kind: "project",
    about: ["src/api.py:1"],
    source: "read",
  });
}

/** The counts of fact `id` as the web UI lists them. */
function counts(g: Memory, id: number): [number, number, number] {
  const f = g.human.list().find((r) => r.id === id);
  assert.ok(f);
  return [f.briefed, f.passed, f.rejected];
}

test("test_a_chat_reject_with_a_reason_is_briefed_to_the_next_agent_on_that_file", () => {
  const g = graph(tmpDir());
  const reason = "no retry loop in the route, use callJson";
  g.harness.chatAnswered("web:1", 12, false, reason, ["src/api.py", "../outside.py"]);
  g.harness.chatAnswered("web:1", 12, false, reason, ["src/api.py"]); // the same change again
  const brief = g.agents.briefFiles(new Who("developer", { chat: "web:2" }), ["src/api.py"]);
  assert.equal(brief.split("\n").length, 2, brief); // the head and one fact
  assert.ok(brief.includes(`chat change #12: rejected: ${reason}`), brief);
  assert.ok(brief.includes("human") && brief.includes("decided"), brief);
});

test("test_a_chat_answer_without_a_reason_is_no_fact", () => {
  const g = graph(tmpDir());
  g.harness.chatAnswered("web:1", 1, false, "  ", ["src/api.py"]);
  g.harness.chatAnswered("web:1", 2, true, "", ["src/api.py"]);
  assert.deepEqual(g.human.list(), []);
});

test("test_a_chat_that_was_briefed_counts_one_verdict_per_brief_answered", () => {
  const g = graph(tmpDir());
  limit(g);
  const dev = new Who("developer", { chat: "web:2" });
  g.agents.briefFiles(dev, ["src/api.py"]);
  g.agents.briefFiles(dev, ["src/api.py"]); // two briefs, one answer
  g.harness.chatAnswered("web:2", 1, false, "", []);
  assert.deepEqual(counts(g, 1), [2, 0, 1]);
  g.harness.chatAnswered("web:2", 2, true, "", []); // nothing was briefed since: no count
  assert.deepEqual(counts(g, 1), [2, 0, 1]);
  g.agents.briefFiles(dev, ["src/api.py"]);
  g.harness.chatAnswered("web:2", 3, true, "", []);
  assert.deepEqual(counts(g, 1), [3, 1, 1]);
  assert.match(g.human.show("#1"), /briefed 3 · passed 1 · rejected 1/);
  const other = new Who("developer", { chat: "web:9" });
  g.agents.briefFiles(other, ["src/api.py"]);
  g.harness.chatAnswered("web:2", 4, false, "", []); // another chat's answer
  assert.deepEqual(counts(g, 1), [4, 1, 1]);
});

test("test_a_gate_answer_counts_for_the_facts_its_task_was_briefed_with", () => {
  const g = graph(tmpDir());
  limit(g);
  const coder = new Who("software-engineer", { feature: B, task: "t1" });
  g.agents.briefFiles(coder, ["src/api.py"]);
  g.harness.settle(B, "t2", { approved: false, human: true }); // another task's gate
  assert.deepEqual(counts(g, 1), [1, 0, 0]);
  g.harness.settle(B, "t1", { approved: true, human: true });
  assert.deepEqual(counts(g, 1), [1, 1, 0]);
  g.harness.settle(B, "t1", { approved: false, human: true });
  assert.deepEqual(counts(g, 1), [1, 1, 0]); // the brief counted once
  const planner = new Who("tech-lead", { feature: B });
  g.agents.briefRequest(planner, "what is the LIMIT");
  g.harness.settle(B, null, { approved: false, human: true });
  assert.deepEqual(counts(g, 1), [2, 1, 1]);
});

test("test_a_fact_often_briefed_and_mostly_rejected_after_is_a_lint_finding", () => {
  const g = graph(tmpDir());
  limit(g);
  const coder = new Who("software-engineer", { feature: B, task: "t1" });
  const round = (approved: boolean) => {
    g.agents.briefFiles(coder, ["src/api.py"]);
    g.harness.settle(B, "t1", { approved, human: true });
  };
  for (let i = 0; i < 3; i++) round(false);
  assert.deepEqual(g.cleanup.lint(), []); // briefed 3 times: too few
  round(true);
  const [found] = g.cleanup.lint();
  assert.equal(
    found.line,
    "#1 handed to 4 runs, 3 were rejected after it: read it again, or forget it",
  );
  assert.deepEqual(found.facts, [1]);
  round(true);
  round(true);
  assert.deepEqual(g.cleanup.lint(), []); // 3 rejected against 3 passed
});

test("test_a_request_brief_puts_a_confirmed_decision_before_a_better_matching_guess", () => {
  const tmp = tmpDir();
  const g = graph(tmp);
  g.agents.remember(DEV, {
    text: "login session cookies expire; login session cookies are renewed",
    kind: "project",
    about: ["src/api.py"],
    source: "inferred",
  });
  g.harness.chatAnswered("web:1", 7, false, "login session must not outlive 30 min", [
    "src/api.py",
  ]);
  const db = new DatabaseSync(path.join(tmp, "memory.db"));
  const order = db
    .prepare("SELECT ref FROM search WHERE search MATCH ? ORDER BY bm25(search)")
    .all('"login" OR "session" OR "cookies"')
    .map((r) => r.ref);
  db.close();
  assert.deepEqual(order, ["fact:1", "fact:2"]); // the guess matches best
  const brief = g.agents.briefRequest(
    new Who("tech-lead", { feature: B }),
    "login session cookies",
  );
  const lines = brief.split("\n");
  assert.ok(lines[1].includes("#2 decision"), brief);
  assert.ok(lines[2].includes("#1 project"), brief);
});

test("test_enforcing_a_check_retires_the_decisions_it_came_from_with_why_and_the_replacement", () => {
  const g = graph(tmpDir());
  g.harness.decided(
    A,
    0,
    { gate: "change", task: "api", approved: false, by: "human", reason: "console.log left" },
    ["src/api.py"],
  );
  g.harness.chatAnswered("web:1", 12, false, "no console output", ["src/api.py"]);
  g.harness.chatAnswered("web:1", 13, false, "unrelated", ["src/api.py"]);
  const by = g.harness.steered("check", "console.log left", "no-console", "src/api.py");
  assert.equal(typeof by, "number");
  const retired = g.harness.enforced(
    [`decision:${A}:0`, "chat-decision:12", "chat-decision:99"],
    "enforced by check no-console",
    by,
  );
  assert.equal(retired, 2);
  assert.equal(g.harness.enforced([`decision:${A}:0`], "again", by), 0); // already retired
  const brief = g.agents.briefFiles(new Who("developer", { chat: "web:2" }), ["src/api.py"]);
  assert.ok(!brief.includes("#1 ") && !brief.includes("#2 "), brief);
  assert.ok(brief.includes("unrelated") && brief.includes("no-console"), brief);
  const old = g.agents.recall(DEV, "", ["src/api.py"], { retired: true });
  assert.ok(
    old.includes(`retired`) && old.includes(`enforced by check no-console, replaced by #${by}`),
    old,
  );
});
