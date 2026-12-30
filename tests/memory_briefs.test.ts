import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { Caller, Memory } from "../src/memory/index.ts";
import { tmpDir } from "./support/helpers.ts";

const A = "aaaaaaaa";
const B = "bbbbbbbb";
const DEV = new Caller("developer", { chat: "web:1" });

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

test("test_a_chats_answers_are_briefed_to_the_next_agent_only_with_a_reason", () => {
  // a chat reject with a reason is briefed to the next agent on that file
  const g = graph(tmpDir());
  const reason = "no retry loop in the route, use callJson";
  g.harness.chatAnswered("web:1", 12, false, reason, ["src/api.py", "../outside.py"]);
  g.harness.chatAnswered("web:1", 12, false, reason, ["src/api.py"]); // the same change again
  const brief = g.agents.briefFiles(new Caller("developer", { chat: "web:2" }), ["src/api.py"]);
  assert.equal(brief.split("\n").length, 2, brief); // the head and one fact
  assert.ok(brief.includes(`chat change #12: rejected: ${reason}`), brief);
  assert.ok(brief.includes("human") && brief.includes("decided"), brief);
  // a chat answer without a reason is no fact
  {
    const g = graph(tmpDir());
    g.harness.chatAnswered("web:1", 1, false, "  ", ["src/api.py"]);
    g.harness.chatAnswered("web:1", 2, true, "", ["src/api.py"]);
    assert.deepEqual(g.human.list(), []);
  }
});

test("test_briefed_facts_count_one_verdict_per_answer_and_a_rejected_one_is_linted", () => {
  // a chat that was briefed counts one verdict per brief answered
  const g = graph(tmpDir());
  limit(g);
  const dev = new Caller("developer", { chat: "web:2" });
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
  const other = new Caller("developer", { chat: "web:9" });
  g.agents.briefFiles(other, ["src/api.py"]);
  g.harness.chatAnswered("web:2", 4, false, "", []); // another chat's answer
  assert.deepEqual(counts(g, 1), [4, 1, 1]);
  // a gate answer counts for the facts its task was briefed with
  {
    const g = graph(tmpDir());
    limit(g);
    const coder = new Caller("software-engineer", { feature: B, task: "t1" });
    g.agents.briefFiles(coder, ["src/api.py"]);
    g.harness.settle(B, "t2", { approved: false, human: true }); // another task's gate
    assert.deepEqual(counts(g, 1), [1, 0, 0]);
    g.harness.settle(B, "t1", { approved: true, human: true });
    assert.deepEqual(counts(g, 1), [1, 1, 0]);
    g.harness.settle(B, "t1", { approved: false, human: true });
    assert.deepEqual(counts(g, 1), [1, 1, 0]); // the brief counted once
    const planner = new Caller("tech-lead", { feature: B });
    g.agents.briefRequest(planner, "what is the LIMIT");
    g.harness.settle(B, null, { approved: false, human: true });
    assert.deepEqual(counts(g, 1), [2, 1, 1]);
  }
  // a fact often briefed and mostly rejected after is a lint finding
  {
    const g = graph(tmpDir());
    limit(g);
    const coder = new Caller("software-engineer", { feature: B, task: "t1" });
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
  }
});

test("test_a_request_brief_ranks_decisions_and_a_check_retires_the_decisions_it_came_from", () => {
  // a request brief puts a confirmed decision before a better matching guess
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
    new Caller("tech-lead", { feature: B }),
    "login session cookies",
  );
  const lines = brief.split("\n");
  assert.ok(lines[1].includes("#2 decision"), brief);
  assert.ok(lines[2].includes("#1 project"), brief);
  // enforcing a check retires the decisions it came from with why and the replacement
  {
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
    const brief = g.agents.briefFiles(new Caller("developer", { chat: "web:2" }), ["src/api.py"]);
    assert.ok(!brief.includes("#1 ") && !brief.includes("#2 "), brief);
    assert.ok(brief.includes("unrelated") && brief.includes("no-console"), brief);
    const old = g.agents.recall(DEV, "", ["src/api.py"], { retired: true });
    assert.ok(
      old.includes(`retired`) && old.includes(`enforced by check no-console, replaced by #${by}`),
      old,
    );
  }
});
