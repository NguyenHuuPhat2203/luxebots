import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import * as checks from "../src/checks.ts";
import { planFromDict, Role } from "../src/domain.ts";
import { ChangeGate, FILE } from "../src/flow.ts";
import {
  type AskHuman,
  BringUpStaging,
  EventKind,
  Feature,
  Gate,
  type Notify,
  newEvent,
  RunAgent,
  State,
  step,
  waitingGates,
} from "../src/orchestrator/state.ts";
import { tmpDir } from "./helpers.ts";

const TASK = {
  id: "api",
  role: "software-engineer",
  instruction: "api",
  depends_on: [],
  files: ["api.py"],
};
const CHANGE = { status: "changed", summary: "done", branch: "feat" };
const PASS = { findings: [], unverified: [], summary: "correct" };
const RED = [{ name: "tests", ok: false, output: "1 failed" }];
const GREEN = [{ name: "tests", ok: true, output: "2 passed" }];

function changed(
  results: unknown[],
  files: string[] = [],
  auto = false,
  change: Record<string, unknown> = {},
) {
  const out = { ...CHANGE, ...change, files: [...files], checks: results };
  const payload = { role: Role.SOFTWARE_ENGINEER, task_id: "api", output: out, cost_usd: 0.0 };
  return newEvent("F", EventKind.AGENT_FINISHED, { ...payload, auto });
}

function executing(): Feature {
  const plan = planFromDict({ tasks: [TASK] });
  return new Feature("F", { state: State.EXECUTING, plan, dispatched: new Set(["api"]) });
}

test("test_failed_checks_go_back_to_the_coder_before_a_human_is_asked", () => {
  const f = executing();
  const [again] = step(f, changed(RED, ["api.py"])) as RunAgent[];
  assert.deepEqual(again, new RunAgent(Role.SOFTWARE_ENGINEER, again.instruction, "api"));
  assert.ok(again.instruction.includes("1 failed") && waitingGates(f).length === 0);
  step(f, changed(RED, ["test_api.py"]));
  let [ask] = step(f, changed(RED)) as AskHuman[]; // sent back twice already: now the human decides
  assert.ok(ask.gate === Gate.CHANGE && ask.text.includes("- tests: FAILED\n  1 failed"));
  // The slip names what every run of the task wrote, not only the last one.
  assert.deepEqual(f.changes.get("api")?.files, ["api.py", "test_api.py"]);
  assert.deepEqual(f.check_failed, ["tests", "tests", "tests"]);

  // Sent back by the human: nothing waits (an approve now would pass the old change).
  const rejected = { gate: Gate.CHANGE, task_id: "api", reason: "no" };
  step(f, newEvent("F", EventKind.REJECTED, rejected));
  assert.deepEqual(waitingGates(f), []);
  [ask] = step(f, changed(GREEN)) as AskHuman[]; // green, but the repo did not opt in: the gate stays
  assert.ok(ask.gate === Gate.CHANGE && ask.text.endsWith("Checks:\n- tests: passed"));
});

test("test_a_change_gate_passes_on_its_own_only_with_green_checks_and_the_repos_opt_in", () => {
  const f = executing();
  const [note, staging] = step(f, changed(GREEN, [], true)) as [Notify, BringUpStaging];
  assert.ok(note.text.includes("passed on its own"));
  assert.deepEqual(staging, new BringUpStaging());
  assert.deepEqual(f.decisions, [
    {
      gate: "change",
      task_id: "api",
      approved: true,
      reason: "checks passed: tests",
      by: "checks",
      role: Role.SOFTWARE_ENGINEER,
    },
  ]);
  // Nothing changed, or a check that could not run: a person looks.
  for (const event of [
    changed(GREEN, [], true, { status: "no_change" }),
    changed([{ name: "tests", ok: null, output: "could not run" }], [], true),
  ]) {
    const [ask] = step(executing(), event) as AskHuman[];
    assert.equal(ask.gate, Gate.CHANGE);
  }
});

test("test_what_a_change_touches_keeps_its_gate_for_a_human", () => {
  const rules = new ChangeGate(["auth/", ".env*", "**/migrations/**"], 3);
  assert.deepEqual(
    rules.held(["auth/login.py", "web/.env.local", "migrations/001.sql", "api.py"]),
    [
      "touches auth/login.py (auth/)",
      "touches web/.env.local (.env*)", // a bare name: in any folder
      "touches migrations/001.sql (**/migrations/**)", // a leading **/: also at the root
      "changes 4 files (more than 3)",
    ],
  );
  assert.deepEqual(rules.held(["src/auth.py", "api.py"]), []); // auth/ is a folder from the root
  const dir = tmpDir();
  mkdirSync(path.join(dir, ".luxebots"));
  writeFileSync(path.join(dir, FILE), '[change_gate]\npaths = "auth/"\n', "utf-8");
  assert.throws(() => checks.load(dir), /change_gate\.paths/); // not each letter of a string

  // Green, and the repo lets green changes through: held all the same, with why.
  let f = executing();
  const marks = {
    held: ["touches auth/login.py (auth/)"],
    hints: ["adds tests: t/test_a.py (+3)"],
  };
  let [ask] = step(f, changed(GREEN, [], true, marks)) as AskHuman[];
  assert.ok(ask.gate === Gate.CHANGE && f.decisions.length === 0);
  assert.ok(
    ask.text.endsWith(
      "Look at these first (it would have passed on its own: checks passed: tests):\n" +
        "- touches auth/login.py (auth/)\n\nAlso:\n- adds tests: t/test_a.py (+3)",
    ),
  );
  // A flow that keeps no change gate: held too.
  f = executing();
  f.flow = "docs";
  f.gates = new Set([Gate.DONE]);
  [ask] = step(
    f,
    changed([], [], false, { held: ["changes 12 files (more than 10)"] }),
  ) as AskHuman[];
  assert.ok(
    ask.text.includes("it would have passed on its own: the docs flow keeps no change gate"),
  );
});

test("test_a_flow_picks_the_steps_a_feature_runs_and_the_gates_a_human_signs", () => {
  const f = new Feature("F");
  const flow = { name: "hotfix", steps: ["plan", "code", "qa"], gates: ["plan", "done"] };
  const [plan] = step(
    f,
    newEvent("F", EventKind.REQUESTED, { request: "fix the 500", flow }),
  ) as RunAgent[];
  assert.ok(plan.role === Role.TECH_LEAD && plan.instruction.includes("fix the 500")); // no spec step
  const planned = { role: Role.TECH_LEAD, output: { tasks: [TASK] }, cost_usd: 0.0 };
  const [ask0] = step(f, newEvent("F", EventKind.AGENT_FINISHED, planned)) as AskHuman[];
  assert.equal(ask0.gate, Gate.PLAN);
  step(f, newEvent("F", EventKind.APPROVED, { gate: Gate.PLAN }));
  const [note, staging] = step(f, changed([])) as [Notify, BringUpStaging]; // no change gate
  assert.ok(note.text.includes("keeps no change gate"));
  assert.deepEqual(staging, new BringUpStaging());
  const [qa] = step(f, newEvent("F", EventKind.STAGING_READY)) as RunAgent[];
  assert.equal(qa.role, Role.QUALITY_ASSURANCE);
  const bug = {
    title: "500",
    body: "x",
    priority: 1,
    confidence: 0.9,
    location: "api.py:3",
    kind: "service",
    owner: "software-engineer",
  };
  const found = { findings: [bug], unverified: [], summary: "broken" };
  const review = { role: Role.QUALITY_ASSURANCE, cost_usd: 0.0 };
  // No bugs gate either: the fix round starts by itself.
  const [note2, fix] = step(
    f,
    newEvent("F", EventKind.AGENT_FINISHED, { ...review, output: found }),
  ) as [Notify, RunAgent];
  assert.ok(note2.text.includes("keeps no bugs gate") && fix.task_id === "fix1-software-engineer");
  const fixed = {
    role: Role.SOFTWARE_ENGINEER,
    task_id: fix.task_id,
    cost_usd: 0.0,
    output: { ...CHANGE, files: [] },
  };
  const after = step(f, newEvent("F", EventKind.AGENT_FINISHED, fixed));
  assert.deepEqual(after.at(-1), new BringUpStaging());
  step(f, newEvent("F", EventKind.STAGING_READY));
  const [done] = step(
    f,
    newEvent("F", EventKind.AGENT_FINISHED, { ...review, output: PASS }),
  ) as AskHuman[];
  assert.ok(done.gate === Gate.DONE && done.text.startsWith("QA passed.")); // no security step
  assert.deepEqual(
    f.decisions.map((d) => [d.gate, d.by]),
    [
      ["plan", "human"],
      ["change", "flow"],
      ["bugs", "flow"],
      ["change", "flow"],
    ],
  );

  // A check that could not run keeps the change gate, whatever the flow says.
  const g = executing();
  g.gates = new Set([Gate.DONE]);
  const [ask] = step(
    g,
    changed([{ name: "checks", ok: null, output: "edits the checks" }]),
  ) as AskHuman[];
  assert.equal(ask.gate, Gate.CHANGE);
  // A flow with no reviewer goes from the last approved change to the done gate.
  const h = executing();
  h.flow = "docs";
  h.steps = new Set(["plan", "code"]);
  step(h, changed([]));
  const [done2] = step(
    h,
    newEvent("F", EventKind.APPROVED, { gate: Gate.CHANGE, task_id: "api" }),
  ) as AskHuman[];
  assert.ok(done2.gate === Gate.DONE && done2.text.includes("The docs flow has no review"));
});
