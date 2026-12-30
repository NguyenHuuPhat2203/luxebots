import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type BrainResult,
  BugKind,
  type FeatureSpec,
  type Finding,
  newBrainResult,
  Role,
} from "../src/core/domain.ts";
import { promptJson } from "../src/orchestrator/slips.ts";
import {
  type Action,
  AskHuman,
  BringUpStaging,
  Deploy,
  DropUndo,
  EventKind,
  Feature,
  type FeatureEvent,
  Gate,
  newEvent,
  newLimits,
  payloadOf,
  planOf,
  type Review,
  RunAgent,
  State,
  step,
  taskOf,
} from "../src/orchestrator/state.ts";

const SPEC: FeatureSpec = {
  title: "T",
  userStories: ["s"],
  acceptanceCriteria: [{ text: "ac1", verify: "read" }],
  questions: [],
};
const PLAN = {
  tasks: [
    { id: "api", role: "software-engineer", instruction: "api", dependsOn: [], files: ["api.py"] },
    { id: "model", role: "ai-engineer", instruction: "model", dependsOn: [], files: ["model.py"] },
    {
      id: "screen",
      role: "ui-engineer",
      instruction: "ui",
      dependsOn: ["api"],
      files: ["ui.tsx"],
    },
  ],
};
const API: (typeof PLAN.tasks)[number] = PLAN.tasks[0];
const CHANGE = { status: "changed", summary: "done" };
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
const SERVICE_BUG: Record<string, unknown> = {
  findings: [FINDING],
  unverified: [],
  summary: "broken",
};
const _RUN = { text: "ac2", verify: "run" };

function finished(
  fid: string,
  role: Role,
  output: Record<string, unknown>,
  taskId: string | null = null,
  cost = 1.0,
): FeatureEvent {
  return newEvent(fid, EventKind.AGENT_FINISHED, { role, taskId, output, costUsd: cost });
}

function approved(
  fid: string,
  gate: Gate,
  taskId: string | null = null,
  output: Record<string, unknown> | null = null,
): FeatureEvent {
  const payload = { gate, taskId, ...(output ? { output } : {}) };
  return newEvent(fid, EventKind.APPROVED, payload);
}

const tasks = (xs: Action[]): (string | null)[] => xs.map((a) => (a as RunAgent).taskId);

const _result = (structured: unknown): BrainResult =>
  newBrainResult({ sessionId: "s", text: "", structured });

const _BUG: Finding = {
  title: "500",
  body: "x",
  priority: 1,
  confidence: 0.9,
  location: "api.py:3",
  kind: BugKind.SERVICE,
  owner: Role.SOFTWARE_ENGINEER,
};

test("test_gated_happy_path_with_dag_parallelism_and_service_fix_loop", () => {
  const feature = new Feature("F1");
  assert.deepEqual(step(feature, newEvent("F1", EventKind.REQUESTED, { request: "add X" })), [
    new RunAgent({ role: Role.BUSINESS_ANALYST, instruction: "add X" }),
  ]);
  const [ask] = step(feature, finished("F1", Role.BUSINESS_ANALYST, SPEC)) as AskHuman[];
  assert.ok(ask.gate === Gate.SPEC && ask.editable === feature.spec);
  assert.deepEqual(ask.editable, SPEC);
  assert.equal(feature.state, State.SPEC_GATE);

  const edited = { ...SPEC, title: "T2" };
  assert.equal(
    (step(feature, approved("F1", Gate.SPEC, null, edited))[0] as RunAgent).role,
    Role.TECH_LEAD,
  );
  assert.deepEqual(feature.spec, edited);
  assert.ok(step(feature, finished("F1", Role.TECH_LEAD, PLAN))[0] instanceof AskHuman);

  const actions = step(feature, approved("F1", Gate.PLAN));
  assert.deepEqual(new Set(tasks(actions)), new Set(["api", "model"]));

  step(feature, finished("F1", Role.SOFTWARE_ENGINEER, CHANGE, "api"));
  assert.deepEqual(step(feature, approved("F1", Gate.CHANGE, "api")), [
    new RunAgent({ role: Role.UI_ENGINEER, instruction: "ui", taskId: "screen" }),
  ]);
  step(feature, finished("F1", Role.AI_ENGINEER, CHANGE, "model"));
  assert.deepEqual(step(feature, approved("F1", Gate.CHANGE, "model")), []);
  step(feature, finished("F1", Role.UI_ENGINEER, CHANGE, "screen"));
  assert.deepEqual(step(feature, approved("F1", Gate.CHANGE, "screen")), [new BringUpStaging()]);

  assert.equal(
    (step(feature, newEvent("F1", EventKind.STAGING_READY))[0] as RunAgent).role,
    Role.QUALITY_ASSURANCE,
  );
  assert.ok(
    step(feature, finished("F1", Role.QUALITY_ASSURANCE, SERVICE_BUG))[0] instanceof AskHuman,
  );
  assert.equal(feature.state, State.BUGS_GATE);

  const fix = step(feature, approved("F1", Gate.BUGS)) as [DropUndo, RunAgent];
  assert.deepEqual(fix, [
    new DropUndo(),
    new RunAgent({
      role: Role.SOFTWARE_ENGINEER,
      instruction: fix[1].instruction,
      taskId: "fix1-software-engineer",
    }),
  ]);
  assert.equal(feature.fixRound, 1);
  step(feature, finished("F1", Role.SOFTWARE_ENGINEER, CHANGE, "fix1-software-engineer"));
  assert.deepEqual(step(feature, approved("F1", Gate.CHANGE, "fix1-software-engineer")), [
    new BringUpStaging(),
  ]);
  step(feature, newEvent("F1", EventKind.STAGING_READY));
  const [sec] = step(feature, finished("F1", Role.QUALITY_ASSURANCE, PASS)) as RunAgent[];
  assert.equal(
    sec.role,
    Role.DEVOPS_ENGINEER,
    "security never saw this feature: it gets every approved change, the fix included",
  );
  for (const taskId of ["api", "model", "screen", "fix1-software-engineer"]) {
    assert.ok(sec.instruction.includes(taskId));
  }
  const [done] = step(feature, finished("F1", Role.DEVOPS_ENGINEER, PASS)) as AskHuman[];
  assert.equal(done.gate, Gate.DONE);
  assert.deepEqual(step(feature, approved("F1", Gate.DONE)), [new Deploy()]);
  step(feature, newEvent("F1", EventKind.DEPLOYED));
  assert.equal(feature.state, State.DEPLOYED);
});

test("test_findings_replan_stop_looping_or_wait_below_the_bar_and_coders_run_together_only_on_disjoint_files", () => {
  const f2 = new Feature("F2", { bypass: true, state: State.QA, spec: SPEC });
  const integration = { ...SERVICE_BUG, findings: [{ ...FINDING, kind: "integration" }] };
  step(f2, finished("F2", Role.QUALITY_ASSURANCE, integration));
  assert.equal((step(f2, approved("F2", Gate.BUGS))[0] as RunAgent).role, Role.TECH_LEAD);
  assert.equal(f2.state, State.PLANNING);
  f2.state = State.QA;
  const other = { ...SERVICE_BUG, findings: [{ ...FINDING, title: "still 500 on empty body" }] };
  const limits = newLimits({ maxFixRounds: 1 });
  const out = step(f2, finished("F2", Role.QUALITY_ASSURANCE, other), limits);
  assert.ok((out.at(-1) as RunAgent).role === Role.DEVOPS_ENGINEER && f2.fixRound === 1);
  const [done2] = step(f2, finished("F2", Role.DEVOPS_ENGINEER, PASS), limits) as AskHuman[];
  assert.ok(done2.gate === Gate.DONE && done2.text.includes("still 500 on empty body"));

  const f9 = new Feature("F9", { state: State.QA, spec: SPEC });
  step(f9, finished("F9", Role.QUALITY_ASSURANCE, SERVICE_BUG));
  step(f9, approved("F9", Gate.BUGS));
  step(f9, finished("F9", Role.SOFTWARE_ENGINEER, CHANGE, "fix1-software-engineer"));
  step(f9, approved("F9", Gate.CHANGE, "fix1-software-engineer"));
  const [again] = step(f9, newEvent("F9", EventKind.STAGING_READY)) as RunAgent[];
  assert.ok(
    again.instruction.includes('"500"') && again.instruction.includes("fix1-software-engineer"),
  );
  assert.ok(!again.instruction.includes("ac1"), "scoped: not the whole spec again");
  step(f9, finished("F9", Role.QUALITY_ASSURANCE, SERVICE_BUG));
  assert.ok(f9.state === State.SECURITY && f9.fixRound === 1);
  const [done9] = step(f9, finished("F9", Role.DEVOPS_ENGINEER, PASS)) as AskHuman[];
  assert.ok(done9.gate === Gate.DONE && done9.text.includes("500"));

  const human = { text: "fits a phone screen", verify: "human" as const };
  const spec = { ...SPEC, acceptanceCriteria: [...SPEC.acceptanceCriteria, human] };
  const f10 = new Feature("F10", { state: State.QA, spec });
  const nit = { ...FINDING, title: "rename handler", priority: 2 };
  const unsure = { ...FINDING, title: "maybe a 500", confidence: 0.5 };
  const report = { findings: [nit, unsure], unverified: ["pytest stays green"], summary: "" };
  assert.equal(
    (step(f10, finished("F10", Role.QUALITY_ASSURANCE, report))[0] as RunAgent).role,
    Role.DEVOPS_ENGINEER,
  );
  const [done10] = step(f10, finished("F10", Role.DEVOPS_ENGINEER, PASS)) as AskHuman[];
  assert.equal(done10.gate, Gate.DONE);
  for (const seen of [
    "rename handler",
    "maybe a 500",
    "pytest stays green",
    "fits a phone screen",
  ]) {
    assert.ok(done10.text.includes(seen));
  }

  const again10 = new Feature("F10", { state: State.STAGING, spec: SPEC, fixRound: 1 });
  again10.reports.push(
    [Role.QUALITY_ASSURANCE, { ...report, verified: [] } as Review],
    [Role.DEVOPS_ENGINEER, { ...PASS, unverified: ["rotate the key"], verified: [] }],
  );
  const [qa10] = step(again10, newEvent("F10", EventKind.STAGING_READY)) as RunAgent[];
  assert.match(qa10.instruction, /leave out what is settled now:\n- pytest stays green$/);
  assert.ok(
    qa10.instruction.includes(`leave out what is settled now:\n${promptJson([nit, unsure])}\n`),
  );
  const still = { ...PASS, findings: [nit] };
  const [sec10] = step(again10, finished("F10", Role.QUALITY_ASSURANCE, still)) as RunAgent[];
  assert.match(sec10.instruction, /leave out what is settled now:\n- rotate the key$/);
  assert.ok(!sec10.instruction.includes("also reported"));
  const kept = { ...PASS, unverified: ["rotate the key"] };
  const [last10] = step(again10, finished("F10", Role.DEVOPS_ENGINEER, kept)) as AskHuman[];
  assert.ok(last10.text.includes("- rotate the key") && !last10.text.includes("pytest stays"));
  assert.ok(last10.text.includes("rename handler") && !last10.text.includes("maybe a 500"));

  const mixed = { ...report, findings: [FINDING, nit], unverified: [], verified: [] };
  const round = {
    state: State.STAGING,
    spec: SPEC,
    fixRound: 1,
    findings: [FINDING],
    findingsBy: Role.QUALITY_ASSURANCE,
    reports: [[Role.QUALITY_ASSURANCE, mixed]] as [Role, typeof mixed][],
  } as ConstructorParameters<typeof Feature>[1];
  const [mine] = step(new Feature("F10", round), newEvent("F10", EventKind.STAGING_READY));
  const told = (mine as RunAgent).instruction;
  assert.equal(told.split(promptJson([FINDING])).length, 2);
  assert.ok(told.endsWith(`leave out what is settled now:\n${promptJson([nit])}`), told);

  const f11 = new Feature("F11", { bypass: true, state: State.PLANNING });
  const plan = {
    tasks: [
      { id: "a", role: "software-engineer", instruction: "a", dependsOn: [], files: ["app.py"] },
      { id: "b", role: "ai-engineer", instruction: "b", dependsOn: [], files: ["./APP.py"] },
      { id: "c", role: "ui-engineer", instruction: "c", dependsOn: [], files: [] },
      { id: "d", role: "software-engineer", instruction: "d", dependsOn: [], files: ["d.py"] },
    ],
  };
  assert.deepEqual(tasks(step(f11, finished("F11", Role.TECH_LEAD, plan))), ["a", "d"]);
  assert.deepEqual(
    [...f11.lanes],
    [
      ["a", 1],
      ["d", 2],
    ],
  );
  step(f11, finished("F11", Role.SOFTWARE_ENGINEER, CHANGE, "a"));
  assert.deepEqual(tasks(step(f11, approved("F11", Gate.CHANGE, "a"))), ["b"]);
  step(f11, finished("F11", Role.AI_ENGINEER, CHANGE, "b"));
  assert.deepEqual(
    step(f11, approved("F11", Gate.CHANGE, "b")),
    [],
    "c lists no files: waits for d",
  );
  step(f11, finished("F11", Role.SOFTWARE_ENGINEER, CHANGE, "d"));
  assert.deepEqual(tasks(step(f11, approved("F11", Gate.CHANGE, "d"))), ["c"], "alone");

  const f12 = new Feature("F13", { bypass: true, state: State.PLANNING });
  const own = (id: string, dependsOn: string[] = []): Record<string, unknown> => ({
    id,
    role: "software-engineer",
    instruction: id,
    dependsOn: dependsOn,
    files: [`${id}.py`],
  });
  const chain = { tasks: [own("a"), own("b"), own("c", ["b"]), own("d", ["a"])] };
  step(f12, finished("F13", Role.TECH_LEAD, chain));
  step(f12, finished("F13", Role.SOFTWARE_ENGINEER, CHANGE, "a"));
  step(f12, finished("F13", Role.SOFTWARE_ENGINEER, CHANGE, "b"));
  step(f12, approved("F13", Gate.CHANGE, "b"));
  step(f12, approved("F13", Gate.CHANGE, "a"));
  assert.deepEqual(Object.fromEntries(f12.lanes), { a: 1, b: 2, c: 2, d: 1 });
});

test("test_the_state_machine_halts_for_cost_declines_at_the_done_gate_and_refuses_what_names_no_plan_task_or_change", () => {
  const feature = new Feature("F3", { state: State.SPEC_DRAFTING });
  const [halt] = step(
    feature,
    finished("F3", Role.BUSINESS_ANALYST, SPEC, null, 99),
    newLimits({ maxCostUsd: 10 }),
  );
  assert.equal((halt as { text: string }).text, "HALTED: cost 99.00 USD over limit 10.00");
  const ignored = step(new Feature("F4"), newEvent("F4", EventKind.DEPLOYED));
  assert.ok((ignored[0] as { text: string }).text.startsWith("ignored"));

  const gated = new Feature("F12", { state: State.PLANNING });
  assert.ok(step(gated, finished("F12", Role.TECH_LEAD, PLAN))[0] instanceof AskHuman);
  assert.equal(gated.state, State.PLAN_GATE);

  const declined = new Feature("F7", { state: State.DONE_GATE });
  const [said] = step(
    declined,
    newEvent("F7", EventKind.REJECTED, { gate: "done", reason: "not today" }),
  );
  assert.equal(declined.state, State.DECLINED);
  assert.equal(declined.stopReason, "not today");
  assert.ok(said.kind === "notify" && said.text.includes("not today"));

  const noPlan = new Feature("F7");
  assert.throws(() => planOf(noPlan), /feature F7 has no plan yet/);
  assert.throws(() => taskOf(noPlan, "api"), /feature F7 has no plan yet/);
  noPlan.state = State.EXECUTING;
  assert.throws(
    () => step(noPlan, newEvent("F7", EventKind.APPROVED, { gate: "change", taskId: "api" })),
    /feature F7 has no plan yet/,
  );

  const planning = new Feature("F8", { bypass: true, state: State.PLANNING });
  step(
    planning,
    newEvent("F8", EventKind.AGENT_FINISHED, { role: "tech-lead", output: { tasks: [API] } }),
  );
  assert.equal(planning.state, State.EXECUTING);
  assert.equal(taskOf(planning, "api").role, Role.SOFTWARE_ENGINEER);
  assert.throws(
    () => step(planning, newEvent("F8", EventKind.REJECTED, { gate: "change", taskId: "zz" })),
    /feature F8: its plan has no task zz/,
  );
  assert.throws(
    () => step(planning, newEvent("F8", EventKind.APPROVED, { gate: "change", taskId: "api" })),
    /feature F8: task api has no change to approve/,
  );
  assert.equal(planning.shipped.size, 0);
  assert.equal(planning.doneTasks.size, 0);
  assert.throws(
    () => step(planning, newEvent("F8", EventKind.APPROVED, { gate: "change" })),
    /feature F8: the event names no task/,
  );
  assert.equal(planning.state, State.EXECUTING);

  assert.deepEqual(
    newEvent("F", EventKind.DEPLOYED).payload,
    {},
    "an event of a kind with no payload carries an empty one, and one read as another kind throws",
  );
  assert.deepEqual(newEvent("F", EventKind.STAGING_READY).payload, {});
  const event = newEvent("F", EventKind.AGENT_FINISHED, {
    role: Role.BUSINESS_ANALYST,
    output: {},
  });
  assert.equal(payloadOf(event, EventKind.AGENT_FINISHED).role, Role.BUSINESS_ANALYST);
  assert.throws(
    () => payloadOf(event, EventKind.APPROVED),
    /feature F: agent_finished event read as approved/,
  );
});
