import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { Role, type Spec } from "../src/core/domain.ts";
import {
  type Action,
  AskHuman,
  BringUpStaging,
  Deploy,
  EventKind,
  Feature,
  Gate,
  newEvent,
  newLimits,
  RunAgent,
  State,
  step,
} from "../src/orchestrator/state.ts";
import { Links } from "../src/orchestrator/store.ts";
import { tmpDir } from "./support/helpers.ts";

const SPEC: Spec = {
  title: "T",
  user_stories: ["s"],
  acceptance_criteria: [{ text: "ac1", verify: "read" }],
  questions: [],
};
const PLAN = {
  tasks: [
    { id: "api", role: "software-engineer", instruction: "api", depends_on: [], files: ["api.py"] },
    { id: "model", role: "ai-engineer", instruction: "model", depends_on: [], files: ["model.py"] },
    {
      id: "screen",
      role: "ui-engineer",
      instruction: "ui",
      depends_on: ["api"],
      files: ["ui.tsx"],
    },
  ],
};
const CHANGE = { status: "changed", summary: "done", branch: "feat" };
const PASS = { findings: [], unverified: [], summary: "correct" };
const FINDING = {
  title: "500",
  body: "x",
  priority: 1,
  confidence: 0.9,
  location: "api.py:3",
  kind: "service",
  owner: "software-engineer",
};
const SERVICE_BUG = { findings: [FINDING], unverified: [], summary: "broken" };

function finished(
  fid: string,
  role: Role,
  output: Record<string, unknown>,
  task_id: string | null = null,
  cost = 1.0,
) {
  return newEvent(fid, EventKind.AGENT_FINISHED, { role, task_id, output, cost_usd: cost });
}

function approved(
  fid: string,
  gate: Gate,
  task_id: string | null = null,
  output: Record<string, unknown> | null = null,
) {
  const payload = { gate, task_id, ...(output ? { output } : {}) };
  return newEvent(fid, EventKind.APPROVED, payload);
}

const tasks = (xs: Action[]) => xs.map((a) => (a as RunAgent).task_id);

test("test_gated_happy_path_with_dag_parallelism_and_service_fix_loop", () => {
  const f = new Feature("F1");
  assert.deepEqual(step(f, newEvent("F1", EventKind.REQUESTED, { request: "add X" })), [
    new RunAgent(Role.BUSINESS_ANALYST, "add X"),
  ]);
  const [ask] = step(f, finished("F1", Role.BUSINESS_ANALYST, SPEC)) as AskHuman[];
  assert.ok(ask.gate === Gate.SPEC && ask.data === f.spec);
  assert.deepEqual(ask.data, SPEC);
  assert.equal(f.state, State.SPEC_GATE);

  const edited = { ...SPEC, title: "T2" };
  assert.equal(
    (step(f, approved("F1", Gate.SPEC, null, edited))[0] as RunAgent).role,
    Role.TECH_LEAD,
  );
  assert.deepEqual(f.spec, edited);
  assert.ok(step(f, finished("F1", Role.TECH_LEAD, PLAN))[0] instanceof AskHuman);

  // api and model have no deps and disjoint files → dispatched together; screen waits for api
  const actions = step(f, approved("F1", Gate.PLAN));
  assert.deepEqual(new Set(tasks(actions)), new Set(["api", "model"]));

  step(f, finished("F1", Role.SOFTWARE_ENGINEER, CHANGE, "api"));
  assert.deepEqual(step(f, approved("F1", Gate.CHANGE, "api")), [
    new RunAgent(Role.UI_ENGINEER, "ui", "screen"),
  ]);
  step(f, finished("F1", Role.AI_ENGINEER, CHANGE, "model"));
  assert.deepEqual(step(f, approved("F1", Gate.CHANGE, "model")), []);
  step(f, finished("F1", Role.UI_ENGINEER, CHANGE, "screen"));
  assert.deepEqual(step(f, approved("F1", Gate.CHANGE, "screen")), [new BringUpStaging()]);

  assert.equal(
    (step(f, newEvent("F1", EventKind.STAGING_READY))[0] as RunAgent).role,
    Role.QUALITY_ASSURANCE,
  );
  assert.ok(step(f, finished("F1", Role.QUALITY_ASSURANCE, SERVICE_BUG))[0] instanceof AskHuman);
  assert.equal(f.state, State.BUGS_GATE);

  // service bug → only the owner reworks, then straight back to staging/QA
  const fix = step(f, approved("F1", Gate.BUGS)) as RunAgent[];
  assert.deepEqual(fix, [
    new RunAgent(Role.SOFTWARE_ENGINEER, fix[0].instruction, "fix1-software-engineer"),
  ]);
  assert.equal(f.fix_round, 1);
  step(f, finished("F1", Role.SOFTWARE_ENGINEER, CHANGE, "fix1-software-engineer"));
  assert.deepEqual(step(f, approved("F1", Gate.CHANGE, "fix1-software-engineer")), [
    new BringUpStaging(),
  ]);
  step(f, newEvent("F1", EventKind.STAGING_READY));
  const [sec] = step(f, finished("F1", Role.QUALITY_ASSURANCE, PASS)) as RunAgent[];
  // security never saw this feature: it gets every approved change, the fix included
  assert.equal(sec.role, Role.DEVOPS_ENGINEER);
  for (const t of ["api", "model", "screen", "fix1-software-engineer"]) {
    assert.ok(sec.instruction.includes(t));
  }
  const [done] = step(f, finished("F1", Role.DEVOPS_ENGINEER, PASS)) as AskHuman[];
  assert.equal(done.gate, Gate.DONE);
  assert.deepEqual(step(f, approved("F1", Gate.DONE)), [new Deploy()]);
  step(f, newEvent("F1", EventKind.DEPLOYED));
  assert.equal(f.state, State.DEPLOYED);
});

test("test_integration_finding_replans_and_used_up_rounds_reach_the_done_gate", () => {
  const f = new Feature("F2", { bypass: true, state: State.QA, spec: SPEC });
  const integration = { ...SERVICE_BUG, findings: [{ ...FINDING, kind: "integration" }] };
  step(f, finished("F2", Role.QUALITY_ASSURANCE, integration));
  assert.equal((step(f, approved("F2", Gate.BUGS))[0] as RunAgent).role, Role.TECH_LEAD);
  assert.equal(f.state, State.PLANNING);

  // Rounds used up: no halt and no new round; security, then the human decides.
  f.state = State.QA;
  const other = { ...SERVICE_BUG, findings: [{ ...FINDING, title: "still 500 on empty body" }] };
  const limits = newLimits({ max_fix_rounds: 1 });
  const out = step(f, finished("F2", Role.QUALITY_ASSURANCE, other), limits);
  assert.ok((out.at(-1) as RunAgent).role === Role.DEVOPS_ENGINEER && f.fix_round === 1);
  const [done] = step(f, finished("F2", Role.DEVOPS_ENGINEER, PASS), limits) as AskHuman[];
  assert.ok(done.gate === Gate.DONE && done.text.includes("still 500 on empty body"));
});

test("test_a_fix_round_that_changes_none_of_the_findings_moves_on", () => {
  // After a fix the reviewer re-checks only its own findings and the fix; the same
  // findings again mean the loop is stuck: the flow moves on instead of another round.
  const f = new Feature("F9", { state: State.QA, spec: SPEC });
  step(f, finished("F9", Role.QUALITY_ASSURANCE, SERVICE_BUG));
  step(f, approved("F9", Gate.BUGS));
  step(f, finished("F9", Role.SOFTWARE_ENGINEER, CHANGE, "fix1-software-engineer"));
  step(f, approved("F9", Gate.CHANGE, "fix1-software-engineer"));
  const [again] = step(f, newEvent("F9", EventKind.STAGING_READY)) as RunAgent[];
  assert.ok(
    again.instruction.includes('"500"') && again.instruction.includes("fix1-software-engineer"),
  );
  assert.ok(!again.instruction.includes("ac1")); // scoped: not the whole spec again
  step(f, finished("F9", Role.QUALITY_ASSURANCE, SERVICE_BUG));
  assert.ok(f.state === State.SECURITY && f.fix_round === 1);
  const [done] = step(f, finished("F9", Role.DEVOPS_ENGINEER, PASS)) as AskHuman[];
  assert.ok(done.gate === Gate.DONE && done.text.includes("500"));
});

test("test_findings_below_the_bar_do_not_block_and_reach_the_done_gate", () => {
  const human = { text: "fits a phone screen", verify: "human" as const };
  const spec = { ...SPEC, acceptance_criteria: [...SPEC.acceptance_criteria, human] };
  const f = new Feature("F10", { state: State.QA, spec });
  const nit = { ...FINDING, title: "rename handler", priority: 2 };
  const unsure = { ...FINDING, title: "maybe a 500", confidence: 0.5 };
  const report = { findings: [nit, unsure], unverified: ["pytest stays green"], summary: "" };
  assert.equal(
    (step(f, finished("F10", Role.QUALITY_ASSURANCE, report))[0] as RunAgent).role,
    Role.DEVOPS_ENGINEER,
  );
  const [done] = step(f, finished("F10", Role.DEVOPS_ENGINEER, PASS)) as AskHuman[];
  assert.equal(done.gate, Gate.DONE);
  for (const seen of [
    "rename handler",
    "maybe a 500",
    "pytest stays green",
    "fits a phone screen",
  ]) {
    assert.ok(done.text.includes(seen));
  }
});

test("test_coders_run_together_only_on_disjoint_files_and_different_roles", () => {
  const f = new Feature("F11", { bypass: true, state: State.PLANNING });
  const plan = {
    tasks: [
      { id: "a", role: "software-engineer", instruction: "a", depends_on: [], files: ["app.py"] },
      // the same file, written another way
      { id: "b", role: "ai-engineer", instruction: "b", depends_on: [], files: ["./APP.py"] },
      { id: "c", role: "ui-engineer", instruction: "c", depends_on: [], files: [] },
      // own file, but a's role: one session per role
      { id: "d", role: "software-engineer", instruction: "d", depends_on: [], files: ["d.py"] },
    ],
  };
  assert.deepEqual(tasks(step(f, finished("F11", Role.TECH_LEAD, plan))), ["a"]);
  step(f, finished("F11", Role.SOFTWARE_ENGINEER, CHANGE, "a"));
  assert.deepEqual(tasks(step(f, approved("F11", Gate.CHANGE, "a"))), ["b", "d"]);
  step(f, finished("F11", Role.AI_ENGINEER, CHANGE, "b"));
  assert.deepEqual(step(f, approved("F11", Gate.CHANGE, "b")), []); // c lists no files: waits for d
  step(f, finished("F11", Role.SOFTWARE_ENGINEER, CHANGE, "d"));
  assert.deepEqual(tasks(step(f, approved("F11", Gate.CHANGE, "d"))), ["c"]); // alone
});

test("test_cost_limit_halts_and_unknown_event_is_ignored", () => {
  const f = new Feature("F3", { state: State.SPEC_DRAFTING });
  const out = step(
    f,
    finished("F3", Role.BUSINESS_ANALYST, SPEC, null, 99),
    newLimits({ max_cost_usd: 10 }),
  );
  assert.ok((out[0] as { text: string }).text.startsWith("HALTED"));
  const ignored = step(new Feature("F4"), newEvent("F4", EventKind.DEPLOYED));
  assert.ok((ignored[0] as { text: string }).text.startsWith("ignored"));
});

test("test_a_no_at_the_done_gate_declines_the_feature_and_is_no_halt", () => {
  const f = new Feature("F7", { state: State.DONE_GATE });
  const [said] = step(f, newEvent("F7", EventKind.REJECTED, { gate: "done", reason: "not today" }));
  assert.equal(f.state, State.DECLINED);
  assert.equal(f.halted, "not today");
  assert.ok(said.kind === "notify" && said.text.includes("not today"));
});

test("test_which_chat_a_feature_answers_to_survives_a_restart", () => {
  // Links live on disk: after a restart a chat's "ok" still means its own features'
  // gates, and a feature started in an editor still borrows that editor's tools.
  const file = path.join(tmpDir(), "links.json");
  const links = new Links(file);
  links.touch("vscode:1", "aaaa0000", true);
  links.touch("web:1", "bbbb0000", false);
  links.touch("vscode:1", "cccc0000", true);
  links.web("cccc0000"); // decided on the web card: built-ins next
  const again = new Links(file);
  assert.deepEqual(again.features("vscode:1"), ["cccc0000", "aaaa0000"]);
  assert.deepEqual([again.editor("aaaa0000"), again.editor("cccc0000")], ["vscode:1", null]);
  assert.ok(again.chat("cccc0000") === "vscode:1" && again.features("web:2").length === 0);
});
