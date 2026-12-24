import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type BrainResult,
  BugKind,
  type Finding,
  newBrainResult,
  Role,
  type Spec,
} from "../src/core/domain.ts";
import { dump } from "../src/orchestrator/slips.ts";
import {
  type Action,
  AskHuman,
  BringUpStaging,
  Deploy,
  DropUndo,
  EventKind,
  Feature,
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

const SPEC = {
  title: "T",
  user_stories: ["s"],
  acceptance_criteria: [{ text: "ac1", verify: "read" }],
  questions: [],
} satisfies Spec;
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
const API = PLAN.tasks[0];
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
const SERVICE_BUG = { findings: [FINDING], unverified: [], summary: "broken" };
const _RUN = { text: "ac2", verify: "run" };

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

const _result = (structured: unknown): BrainResult =>
  newBrainResult({ session_id: "s", text: "", structured });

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
  const fix = step(f, approved("F1", Gate.BUGS)) as [DropUndo, RunAgent];
  assert.deepEqual(fix, [
    new DropUndo(), // the first round's changes are decided
    new RunAgent(Role.SOFTWARE_ENGINEER, fix[1].instruction, "fix1-software-engineer"),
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

test("test_findings_replan_stop_looping_or_wait_below_the_bar_and_coders_run_together_only_on_disjoint_files", () => {
  // an integration finding replans, and used up rounds reach the done gate
  const f2 = new Feature("F2", { bypass: true, state: State.QA, spec: SPEC });
  const integration = { ...SERVICE_BUG, findings: [{ ...FINDING, kind: "integration" }] };
  step(f2, finished("F2", Role.QUALITY_ASSURANCE, integration));
  assert.equal((step(f2, approved("F2", Gate.BUGS))[0] as RunAgent).role, Role.TECH_LEAD);
  assert.equal(f2.state, State.PLANNING);
  // Rounds used up: no halt and no new round; security, then the human decides.
  f2.state = State.QA;
  const other = { ...SERVICE_BUG, findings: [{ ...FINDING, title: "still 500 on empty body" }] };
  const limits = newLimits({ max_fix_rounds: 1 });
  const out = step(f2, finished("F2", Role.QUALITY_ASSURANCE, other), limits);
  assert.ok((out.at(-1) as RunAgent).role === Role.DEVOPS_ENGINEER && f2.fix_round === 1);
  const [done2] = step(f2, finished("F2", Role.DEVOPS_ENGINEER, PASS), limits) as AskHuman[];
  assert.ok(done2.gate === Gate.DONE && done2.text.includes("still 500 on empty body"));

  // a fix round that changes none of the findings moves on: the reviewer re-checks only its own
  // findings and the fix, and the same findings again mean the loop is stuck
  const f9 = new Feature("F9", { state: State.QA, spec: SPEC });
  step(f9, finished("F9", Role.QUALITY_ASSURANCE, SERVICE_BUG));
  step(f9, approved("F9", Gate.BUGS));
  step(f9, finished("F9", Role.SOFTWARE_ENGINEER, CHANGE, "fix1-software-engineer"));
  step(f9, approved("F9", Gate.CHANGE, "fix1-software-engineer"));
  const [again] = step(f9, newEvent("F9", EventKind.STAGING_READY)) as RunAgent[];
  assert.ok(
    again.instruction.includes('"500"') && again.instruction.includes("fix1-software-engineer"),
  );
  assert.ok(!again.instruction.includes("ac1")); // scoped: not the whole spec again
  step(f9, finished("F9", Role.QUALITY_ASSURANCE, SERVICE_BUG));
  assert.ok(f9.state === State.SECURITY && f9.fix_round === 1);
  const [done9] = step(f9, finished("F9", Role.DEVOPS_ENGINEER, PASS)) as AskHuman[];
  assert.ok(done9.gate === Gate.DONE && done9.text.includes("500"));

  // findings below the bar do not block and reach the done gate
  const human = { text: "fits a phone screen", verify: "human" as const };
  const spec = { ...SPEC, acceptance_criteria: [...SPEC.acceptance_criteria, human] };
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

  // a reviewer that looks again is given its notes and what it left to a person: only what it repeats is listed
  const again10 = new Feature("F10", { state: State.STAGING, spec: SPEC, fix_round: 1 });
  again10.reports.push(
    [Role.QUALITY_ASSURANCE, { ...report, verified: [] } as Review],
    [Role.DEVOPS_ENGINEER, { ...PASS, unverified: ["rotate the key"], verified: [] }],
  );
  const [qa10] = step(again10, newEvent("F10", EventKind.STAGING_READY)) as RunAgent[];
  assert.match(qa10.instruction, /leave out what is settled now:\n- pytest stays green$/);
  assert.ok(qa10.instruction.includes(`leave out what is settled now:\n${dump([nit, unsure])}\n`));
  const still = { ...PASS, findings: [nit] };
  const [sec10] = step(again10, finished("F10", Role.QUALITY_ASSURANCE, still)) as RunAgent[];
  assert.match(sec10.instruction, /leave out what is settled now:\n- rotate the key$/);
  assert.ok(!sec10.instruction.includes("also reported"));
  const kept = { ...PASS, unverified: ["rotate the key"] };
  const [last10] = step(again10, finished("F10", Role.DEVOPS_ENGINEER, kept)) as AskHuman[];
  assert.ok(last10.text.includes("- rotate the key") && !last10.text.includes("pytest stays"));
  assert.ok(last10.text.includes("rename handler") && !last10.text.includes("maybe a 500"));

  // the findings a round is about are not given twice to the reviewer that filed them; its notes are
  const mixed = { ...report, findings: [FINDING, nit], unverified: [], verified: [] };
  const round = {
    state: State.STAGING,
    spec: SPEC,
    fix_round: 1,
    findings: [FINDING],
    findings_by: Role.QUALITY_ASSURANCE,
    reports: [[Role.QUALITY_ASSURANCE, mixed]] as [Role, typeof mixed][],
  } as ConstructorParameters<typeof Feature>[1];
  const [mine] = step(new Feature("F10", round), newEvent("F10", EventKind.STAGING_READY));
  const told = (mine as RunAgent).instruction;
  assert.equal(told.split(dump([FINDING])).length, 2);
  assert.ok(told.endsWith(`leave out what is settled now:\n${dump([nit])}`), told);

  // coders run together only on disjoint files, two of one role each in a conversation of its own
  const f11 = new Feature("F11", { bypass: true, state: State.PLANNING });
  const plan = {
    tasks: [
      { id: "a", role: "software-engineer", instruction: "a", depends_on: [], files: ["app.py"] },
      // the same file, written another way
      { id: "b", role: "ai-engineer", instruction: "b", depends_on: [], files: ["./APP.py"] },
      { id: "c", role: "ui-engineer", instruction: "c", depends_on: [], files: [] },
      // own file, a's role
      { id: "d", role: "software-engineer", instruction: "d", depends_on: [], files: ["d.py"] },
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
  assert.deepEqual(step(f11, approved("F11", Gate.CHANGE, "b")), []); // c lists no files: waits for d
  step(f11, finished("F11", Role.SOFTWARE_ENGINEER, CHANGE, "d"));
  assert.deepEqual(tasks(step(f11, approved("F11", Gate.CHANGE, "d"))), ["c"]); // alone

  // a conversation is free again once its task's change is approved, not before: a rework goes on in it
  const f12 = new Feature("F13", { bypass: true, state: State.PLANNING });
  const own = (id: string, depends_on: string[] = []) => ({
    id,
    role: "software-engineer",
    instruction: id,
    depends_on,
    files: [`${id}.py`],
  });
  const chain = { tasks: [own("a"), own("b"), own("c", ["b"]), own("d", ["a"])] };
  step(f12, finished("F13", Role.TECH_LEAD, chain));
  step(f12, finished("F13", Role.SOFTWARE_ENGINEER, CHANGE, "a"));
  step(f12, finished("F13", Role.SOFTWARE_ENGINEER, CHANGE, "b"));
  step(f12, approved("F13", Gate.CHANGE, "b")); // a still waits at its gate
  step(f12, approved("F13", Gate.CHANGE, "a"));
  assert.deepEqual(Object.fromEntries(f12.lanes), { a: 1, b: 2, c: 2, d: 1 });
});

test("test_the_state_machine_halts_for_cost_declines_at_the_done_gate_and_refuses_what_names_no_plan_task_or_change", () => {
  // a halt for cost shows cost and limit the same way
  const f = new Feature("F3", { state: State.SPEC_DRAFTING });
  const [halt] = step(
    f,
    finished("F3", Role.BUSINESS_ANALYST, SPEC, null, 99),
    newLimits({ max_cost_usd: 10 }),
  );
  assert.equal((halt as { text: string }).text, "HALTED: cost 99.00 USD over limit 10.00");
  const ignored = step(new Feature("F4"), newEvent("F4", EventKind.DEPLOYED));
  assert.ok((ignored[0] as { text: string }).text.startsWith("ignored"));

  // a plan of a feature that does not bypass its gates waits at the plan gate
  const gated = new Feature("F12", { state: State.PLANNING });
  assert.ok(step(gated, finished("F12", Role.TECH_LEAD, PLAN))[0] instanceof AskHuman);
  assert.equal(gated.state, State.PLAN_GATE);

  // a no at the done gate declines the feature and is no halt
  const g = new Feature("F7", { state: State.DONE_GATE });
  const [said] = step(g, newEvent("F7", EventKind.REJECTED, { gate: "done", reason: "not today" }));
  assert.equal(g.state, State.DECLINED);
  assert.equal(g.halted, "not today");
  assert.ok(said.kind === "notify" && said.text.includes("not today"));

  // a handler that needs a plan says which feature has none
  const noPlan = new Feature("F7");
  assert.throws(() => planOf(noPlan), /feature F7 has no plan yet/);
  assert.throws(() => taskOf(noPlan, "api"), /feature F7 has no plan yet/);
  noPlan.state = State.EXECUTING;
  assert.throws(
    () => step(noPlan, newEvent("F7", EventKind.APPROVED, { gate: "change", task_id: "api" })),
    /feature F7 has no plan yet/,
  );

  // rejecting a task the plan lacks names the task
  const p = new Feature("F8", { bypass: true, state: State.PLANNING });
  step(
    p,
    newEvent("F8", EventKind.AGENT_FINISHED, { role: "tech-lead", output: { tasks: [API] } }),
  );
  assert.equal(p.state, State.EXECUTING);
  assert.equal(taskOf(p, "api").role, Role.SOFTWARE_ENGINEER);
  assert.throws(
    () => step(p, newEvent("F8", EventKind.REJECTED, { gate: "change", task_id: "zz" })),
    /feature F8: its plan has no task zz/,
  );
  // approving a change the task never made throws instead of shipping nothing
  assert.throws(
    () => step(p, newEvent("F8", EventKind.APPROVED, { gate: "change", task_id: "api" })),
    /feature F8: task api has no change to approve/,
  );
  assert.equal(p.shipped.size, 0);
  assert.equal(p.done_tasks.size, 0);
  // a task event that names no task throws
  assert.throws(
    () => step(p, newEvent("F8", EventKind.APPROVED, { gate: "change" })),
    /feature F8: the event names no task/,
  );
  assert.equal(p.state, State.EXECUTING);

  // an event of a kind with no payload carries an empty one, and one read as another kind throws
  assert.deepEqual(newEvent("F", EventKind.DEPLOYED).payload, {});
  assert.deepEqual(newEvent("F", EventKind.STAGING_READY).payload, {});
  const e = newEvent("F", EventKind.AGENT_FINISHED, { role: Role.BUSINESS_ANALYST, output: {} });
  assert.equal(payloadOf(e, EventKind.AGENT_FINISHED).role, Role.BUSINESS_ANALYST);
  assert.throws(
    () => payloadOf(e, EventKind.APPROVED),
    /feature F: agent_finished event read as approved/,
  );
});
