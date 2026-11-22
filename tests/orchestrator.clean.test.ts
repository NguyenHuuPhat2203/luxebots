import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { FakeBrain } from "../src/brain.ts";
import { ValueError } from "../src/compat.ts";
import {
  type BrainResult,
  BugKind,
  type Finding,
  newBrainResult,
  Role,
  type Spec,
} from "../src/domain.ts";
import { FakeHumanChannel } from "../src/orchestrator/ports.ts";
import { record } from "../src/orchestrator/record.ts";
import { inAppInstruction } from "../src/orchestrator/runner.ts";
import { Orchestrator } from "../src/orchestrator/service.ts";
import { criterionLine, doneText, dump, leftOpen, specText } from "../src/orchestrator/slips.ts";
import {
  BringUpStaging,
  By,
  DEFAULT_LIMITS,
  EventKind,
  Feature,
  Gate,
  isOpen,
  newEvent,
  newLimits,
  payloadOf,
  planOf,
  RunAgent,
  State,
  step,
  taskOf,
  title,
} from "../src/orchestrator/state.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import { InMemorySessionStore } from "../src/sessions.ts";
import { scorecard } from "../src/stats.ts";
import { lobbyDeps, tmpDir } from "./helpers.ts";

const SPEC = {
  title: "T",
  user_stories: ["s"],
  acceptance_criteria: [{ text: "ac1", verify: "read" }],
  questions: [],
} satisfies Spec;
const API = {
  id: "api",
  role: "software-engineer",
  instruction: "api",
  depends_on: [],
  files: ["api.py"],
};
const CHANGE = { status: "changed", summary: "done", branch: "feat" };
const PASS = { findings: [], unverified: [], summary: "correct" };

const finished = (
  role: Role,
  output: Record<string, unknown>,
  task_id: string | null = null,
  cost = 1.0,
) => newEvent("F", EventKind.AGENT_FINISHED, { role, task_id, output, cost_usd: cost });

const result = (structured: unknown): BrainResult =>
  newBrainResult({ session_id: "s", text: "", structured });

test("test_a_handler_that_needs_a_plan_says_which_feature_has_none", () => {
  const f = new Feature("F7");
  assert.throws(() => planOf(f), /feature F7 has no plan yet/);
  assert.throws(() => taskOf(f, "api"), /feature F7 has no plan yet/);
  f.state = State.EXECUTING;
  assert.throws(
    () => step(f, newEvent("F7", EventKind.APPROVED, { gate: "change", task_id: "api" })),
    /feature F7 has no plan yet/,
  );
});

test("test_rejecting_a_task_the_plan_lacks_names_the_task", () => {
  const f = new Feature("F8", { bypass: true, state: State.PLANNING });
  step(
    f,
    newEvent("F8", EventKind.AGENT_FINISHED, { role: "tech-lead", output: { tasks: [API] } }),
  );
  assert.equal(taskOf(f, "api").role, Role.SOFTWARE_ENGINEER);
  assert.throws(
    () => step(f, newEvent("F8", EventKind.REJECTED, { gate: "change", task_id: "zz" })),
    /feature F8: its plan has no task zz/,
  );
});

test("test_a_halt_for_cost_shows_cost_and_limit_the_same_way", () => {
  const f = new Feature("F3", { state: State.SPEC_DRAFTING });
  const [halt] = step(
    f,
    finished(Role.BUSINESS_ANALYST, SPEC, null, 99),
    newLimits({ max_cost_usd: 10 }),
  );
  assert.equal((halt as { text: string }).text, "HALTED: cost 99.00 USD over limit 10.00");
});

test("test_an_empty_edit_at_the_spec_gate_keeps_the_spec", () => {
  const f = new Feature("F9", { state: State.SPEC_DRAFTING });
  step(f, finished(Role.BUSINESS_ANALYST, SPEC));
  step(f, newEvent("F", EventKind.APPROVED, { gate: "spec", task_id: null, output: {} }));
  assert.deepEqual(f.spec, SPEC);
  assert.equal(f.state, State.PLANNING);
});

test("test_criterion_lines_are_bulleted_or_numbered_the_same_way_everywhere", () => {
  const c = { text: "it works", verify: "run" } as const;
  assert.equal(criterionLine(c), "- [run] it works");
  assert.equal(criterionLine(c, "2."), "2. [run] it works");
  assert.ok(specText({ ...SPEC, acceptance_criteria: [c] }).includes("\n- [run] it works"));
});

const RUN = { text: "ac2", verify: "run" };

test("test_a_spec_of_an_older_log_replays_clean_into_the_slips_and_qas_prompt", () => {
  // plain-string criteria and no `questions`: what an older log holds
  const legacy = { title: "T", user_stories: ["s"], acceptance_criteria: ["it works", RUN] };
  const f = Feature.replay("F", [
    newEvent("F", EventKind.REQUESTED, { request: "r" }),
    finished(Role.BUSINESS_ANALYST, legacy),
  ]);
  const spec = f.spec as Spec;
  assert.deepEqual(spec.acceptance_criteria, [RUN]);
  assert.deepEqual(spec.questions, []);
  assert.ok(!specText(spec).includes("undefined"));
  // the prompt the runner builds for QA in the app
  assert.ok(inAppInstruction("go", f).endsWith("Acceptance criteria by number:\n1. [run] ac2"));
  const left = leftOpen(f, DEFAULT_LIMITS).parts.join("\n");
  assert.ok(left.includes("- ac2") && !left.includes("undefined"), left);
  assert.ok(!record(f).includes("undefined"));
});

test("test_deployed_and_halted_features_are_not_open", () => {
  assert.deepEqual(
    [State.NEW, State.QA, State.DEPLOYING, State.DEPLOYED, State.HALTED].map((state) =>
      isOpen(new Feature("F", { state })),
    ),
    [true, true, true, false, false],
  );
  const features = [State.DEPLOYED, State.HALTED, State.PLANNING].map(
    (state, i) => new Feature(`f${i}`, { state }),
  );
  const spans = new Map<string, [number, number]>(features.map((f) => [f.id, [0, 60]]));
  assert.ok(
    scorecard(features, spans).startsWith("stats: 3 features: 1 deployed, 1 halted, 1 open"),
  );
});

// A log as the code before this clean-up wrote it: Python's separators, no `role` on any
// decision, the first runs without a `run` record, a fix round whose task is `fix1-<role>`.
const OLD_LOG: [string, string][] = [
  [EventKind.REQUESTED, '{"request": "add X", "bypass": true, "model": null, "effort": null}'],
  [
    EventKind.AGENT_FINISHED,
    `{"role": "business-analyst", "task_id": null, "output": ${JSON.stringify(SPEC)}, "cost_usd": 0.1}`,
  ],
  [
    EventKind.AGENT_FINISHED,
    `{"role": "tech-lead", "task_id": null, "output": {"tasks": [${JSON.stringify(API)}]}, "cost_usd": 0.1}`,
  ],
  [
    EventKind.AGENT_FINISHED,
    '{"role": "software-engineer", "task_id": "api", "output": {"status": "changed", "summary": "done",' +
      ' "branch": "feat", "files": ["api.py"], "checks": [{"name": "tests", "ok": true, "output": ""}]},' +
      ' "cost_usd": 0.2, "auto": true}',
  ],
  [EventKind.STAGING_READY, "{}"],
  [
    EventKind.AGENT_FINISHED,
    '{"role": "quality-assurance", "task_id": null, "output": {"findings": [{"title": "500",' +
      ' "body": "x", "priority": 1, "confidence": 0.9, "location": "api.py:3", "kind": "service",' +
      ' "owner": "software-engineer"}], "unverified": [], "summary": "broken", "verified": [],' +
      ' "shots": []}, "cost_usd": 0.1, "run": {"start": 1.5, "at": 9.5, "resumed": false,' +
      ' "usage": {"input": 5, "cache_read": 0, "cache_write": 0, "cache_write_1h": 0, "output": 1,' +
      ' "context": 5}, "model": "m", "tools": [], "changed": []}}',
  ],
  [EventKind.APPROVED, '{"gate": "bugs", "task_id": null, "reason": ""}'],
  [
    EventKind.AGENT_FINISHED,
    '{"role": "software-engineer", "task_id": "fix1-software-engineer", "output": {"status":' +
      ' "changed", "summary": "fixed", "branch": "feat", "files": ["api.py"]}, "cost_usd": 0.1}',
  ],
  [EventKind.APPROVED, '{"gate": "change", "task_id": "fix1-software-engineer", "reason": ""}'],
];

test("test_a_log_written_by_older_code_replays_and_names_the_coder_of_each_change", () => {
  const dir = tmpDir();
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, "events.db");
  const raw = new DatabaseSync(file);
  raw.exec(
    "CREATE TABLE events (id INTEGER PRIMARY KEY, feature_id TEXT NOT NULL, kind TEXT NOT NULL," +
      " payload TEXT NOT NULL, at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))",
  );
  const add = raw.prepare("INSERT INTO events(feature_id, kind, payload) VALUES ('F', ?, ?)");
  for (const [kind, payload] of OLD_LOG) add.run(kind, payload);
  raw.close();

  const f = Feature.replay("F", new EventStore(file).load("F"));
  assert.equal(f.state, State.STAGING);
  assert.equal(f.fix_round, 1);
  assert.ok(Math.abs(f.cost_usd - 0.6) < 1e-9);
  assert.deepEqual(
    f.runs.map((r) => [r.role, r.task_id, r.start]),
    [["quality-assurance", null, 1.5]],
  );
  assert.deepEqual(f.decisions, [
    {
      gate: "change",
      task_id: "api",
      approved: true,
      reason: "checks passed: tests",
      by: "checks",
      role: "software-engineer",
    },
    { gate: "bugs", task_id: null, approved: true, reason: "", by: "human" },
    {
      gate: "change",
      task_id: "fix1-software-engineer",
      approved: true,
      reason: "",
      by: "human",
      role: "software-engineer",
    },
  ]);
  const card = scorecard([f], new Map([["F", [0, 60]]]));
  assert.ok(card.includes("- change · software-engineer: 1/1 (100%)"), card);
  assert.ok(card.includes("- bugs: 1/1 (100%)"), card);
});

test("test_picking_up_after_a_restart_names_staging_in_words", async () => {
  const store = new EventStore();
  for (const e of [
    newEvent("F", EventKind.REQUESTED, { request: "r", bypass: true }),
    finished(Role.BUSINESS_ANALYST, SPEC),
    finished(Role.TECH_LEAD, { tasks: [API] }),
    finished(Role.SOFTWARE_ENGINEER, CHANGE, "api"),
    newEvent("F", EventKind.APPROVED, { gate: "change", task_id: "api" }), // staging never came up
  ]) {
    store.append(e);
  }
  const human = new FakeHumanChannel();
  const orch = new Orchestrator(
    store,
    new FakeBrain(result(PASS), result(PASS)),
    new InMemorySessionStore(),
    human,
    {},
    lobbyDeps(),
  );
  assert.equal(await orch.resume(), 1);
  await orch.waitIdle();
  const kinds = store.load("F").map((e) => e.kind);
  assert.equal(kinds[5], EventKind.STAGING_READY); // right after the approval that cut it off
  assert.ok(human.notices.some((n) => n[1] === "picking up after a restart: staging"));
});

test("test_a_deploy_cut_off_by_a_restart_is_named_in_words", async () => {
  const store = new EventStore();
  for (const e of [
    newEvent("F", EventKind.REQUESTED, { request: "r", bypass: true }),
    finished(Role.BUSINESS_ANALYST, SPEC),
    finished(Role.TECH_LEAD, { tasks: [API] }),
    finished(Role.SOFTWARE_ENGINEER, CHANGE, "api"),
    newEvent("F", EventKind.APPROVED, { gate: "change", task_id: "api" }),
    newEvent("F", EventKind.STAGING_READY),
    finished(Role.QUALITY_ASSURANCE, PASS),
    finished(Role.DEVOPS_ENGINEER, PASS),
    newEvent("F", EventKind.APPROVED, { gate: "done", task_id: null }), // the deploy never ran
  ]) {
    store.append(e);
  }
  const human = new FakeHumanChannel();
  const orch = new Orchestrator(
    store,
    new FakeBrain(),
    new InMemorySessionStore(),
    human,
    {},
    lobbyDeps(),
  );
  assert.equal(orch.feature("F").state, State.DEPLOYING);
  assert.equal(await orch.resume(), 1);
  await orch.waitIdle();
  assert.equal(store.load("F").at(-1)?.kind, EventKind.DEPLOYED);
  assert.equal(orch.feature("F").state, State.DEPLOYED);
  assert.ok(human.notices.some((n) => n[1] === "picking up after a restart: deploy"));
});

test("test_a_log_holding_a_malformed_spec_edit_replays_and_the_bad_items_are_dropped", () => {
  // an edit made before the route checked it: stored data must never stop a replay
  const edit = {
    title: "x",
    user_stories: ["a", {}],
    acceptance_criteria: [{}, "legacy", RUN, { text: "t", verify: "maybe" }],
    questions: [
      { question: "q", options: ["a", "b"], recommended: 5 },
      { question: "q2", options: ["a", "b"], recommended: 1 },
    ],
  };
  const f = Feature.replay("F", [
    newEvent("F", EventKind.REQUESTED, { request: "r" }),
    finished(Role.BUSINESS_ANALYST, SPEC),
    newEvent("F", EventKind.APPROVED, { gate: "spec", task_id: null, output: edit }),
  ]);
  assert.deepEqual(f.spec, {
    title: "x",
    user_stories: ["a"],
    acceptance_criteria: [RUN],
    questions: [{ question: "q2", options: ["a", "b"], recommended: 1 }],
  });
  assert.equal(f.state, State.PLANNING);
});

test("test_a_hand_edited_spec_keeps_only_the_fields_the_type_names", () => {
  const edit = {
    title: "x",
    user_stories: [],
    acceptance_criteria: [{ ...RUN, note: "x" }],
    questions: [
      { question: "q", options: ["a", "b"], recommended: 1, answer: "a", extra: 1 },
      { question: "q2", options: ["a"], recommended: 0, answer: 7 },
    ],
  };
  const f = Feature.replay("F", [
    newEvent("F", EventKind.REQUESTED, { request: "r" }),
    finished(Role.BUSINESS_ANALYST, SPEC),
    newEvent("F", EventKind.APPROVED, { gate: "spec", task_id: null, output: edit }),
  ]);
  assert.deepEqual(f.spec?.acceptance_criteria, [RUN]);
  assert.deepEqual(f.spec?.questions, [
    { question: "q", options: ["a", "b"], recommended: 1, answer: "a" },
    { question: "q2", options: ["a"], recommended: 0 },
  ]);
});

test("test_an_event_the_state_machine_refuses_is_not_written_to_the_log", async () => {
  const store = new EventStore();
  store.append(newEvent("F", EventKind.REQUESTED, { request: "r" }));
  store.append(finished(Role.BUSINESS_ANALYST, SPEC));
  store.append(newEvent("F", EventKind.APPROVED, { gate: "spec", task_id: null }));
  const orch = new Orchestrator(
    store,
    new FakeBrain(),
    new InMemorySessionStore(),
    new FakeHumanChannel(),
    {},
    lobbyDeps(),
  );
  assert.equal(orch.feature("F").state, State.PLANNING);
  await assert.rejects(
    orch.handle(finished(Role.TECH_LEAD, { tasks: "x" })), // a plan `planFromDict` refuses
    (e) => e instanceof ValueError,
  );
  assert.equal(store.load("F").length, 3); // nothing was appended
  assert.equal(orch.feature("F").state, State.PLANNING);
  assert.equal(Feature.replay("F", store.load("F")).state, State.PLANNING); // and it still replays
});

test("test_a_log_that_cannot_be_replayed_halts_its_own_feature_not_the_project", async () => {
  // a plan hand-edited before `planFromDict` checked value types
  const store = new EventStore();
  store.append(newEvent("G", EventKind.REQUESTED, { request: "good" }));
  store.append(newEvent("G", EventKind.AGENT_FINISHED, { role: "business-analyst", output: SPEC }));
  store.append(newEvent("B", EventKind.REQUESTED, { request: "bad" }));
  store.append(newEvent("B", EventKind.AGENT_FINISHED, { role: "business-analyst", output: SPEC }));
  store.append(newEvent("B", EventKind.APPROVED, { gate: "spec", task_id: null }));
  store.append(
    newEvent("B", EventKind.AGENT_FINISHED, {
      role: "tech-lead",
      output: { tasks: [{ ...API, files: "a.ts" }] },
    }),
  );
  const human = new FakeHumanChannel();
  const orch = new Orchestrator(
    store,
    new FakeBrain(),
    new InMemorySessionStore(),
    human,
    {},
    lobbyDeps(),
  );
  const [good, bad] = orch.features();
  assert.equal(good.id, "G");
  assert.equal(good.state, State.SPEC_REVIEW);
  assert.equal(bad.state, State.HALTED);
  assert.ok(bad.halted.startsWith("its event log cannot be replayed: "), bad.halted);
  assert.equal(bad.request, "bad"); // what replayed before the refusal is kept
  assert.equal(await orch.resume(), 0); // neither feature has work in flight; nothing throws
});

test("test_a_spec_edited_at_the_gate_with_no_criteria_or_questions_replays_and_reads_as_empty", () => {
  // a spec edit with fields missing is accepted: `{"title": "x"}` reaches the log as it is
  const log = [
    newEvent("F", EventKind.REQUESTED, { request: "r" }),
    finished(Role.BUSINESS_ANALYST, SPEC),
    newEvent("F", EventKind.APPROVED, { gate: "spec", task_id: null, output: { title: "x" } }),
  ];
  const f = Feature.replay("F", log);
  assert.equal(f.spec?.title, "x");
  assert.deepEqual([f.spec?.acceptance_criteria, f.spec?.questions], [[], []]);
  assert.ok(!specText(f.spec as Spec).includes("undefined"));
  assert.ok(inAppInstruction("go", f).endsWith("Acceptance criteria by number:\n"));
  assert.ok(!record(f).includes("undefined"));
});

test("test_a_spec_edited_at_the_gate_is_cleaned_the_same_way_as_a_drafted_one", () => {
  const f = new Feature("F", { state: State.SPEC_REVIEW, spec: SPEC });
  const edit = { title: "T2", user_stories: ["s"], acceptance_criteria: ["old", RUN] };
  step(f, newEvent("F", EventKind.APPROVED, { gate: "spec", task_id: null, output: edit }));
  assert.deepEqual(f.spec?.acceptance_criteria, [RUN]);
  assert.deepEqual(f.spec?.questions, []);
  const spec = record(f).split("## Spec")[1].split("##")[0];
  assert.ok(spec.includes("- [run] ac2") && !spec.includes("undefined"), spec);
});

test("test_a_feature_with_an_empty_request_is_called_by_its_id", () => {
  assert.equal(title(new Feature("F9")), "F9");
  assert.equal(title(new Feature("F9", { request: " \n " })), "F9");
  assert.equal(title(new Feature("F9", { request: "add  a\nbutton" })), "add a button");
});

test("test_a_feature_is_called_by_its_spec_title_on_one_line", () => {
  const f = new Feature("F9", { spec: { ...SPEC, title: " Export  PDF\n\nreports " } });
  assert.equal(title(f), "Export PDF reports");
  assert.equal(title(new Feature("F9", { spec: { ...SPEC, title: "x".repeat(90) } })).length, 80);
  assert.equal(
    title(new Feature("F9", { request: "add it", spec: { ...SPEC, title: " " } })),
    "add it",
  );
});

/** A feature at its change gate with the one task `api` dispatched and no change made yet. */
function executing(): Feature {
  const f = new Feature("F8", { bypass: true, state: State.PLANNING });
  step(
    f,
    newEvent("F8", EventKind.AGENT_FINISHED, { role: Role.TECH_LEAD, output: { tasks: [API] } }),
  );
  assert.equal(f.state, State.EXECUTING);
  return f;
}

test("test_approving_a_change_the_task_never_made_throws_instead_of_shipping_nothing", () => {
  const f = executing();
  assert.throws(
    () => step(f, newEvent("F8", EventKind.APPROVED, { gate: "change", task_id: "api" })),
    /feature F8: task api has no change to approve/,
  );
  assert.equal(f.shipped.size, 0);
  assert.equal(f.done_tasks.size, 0);
});

test("test_a_task_event_that_names_no_task_throws", () => {
  const f = executing();
  assert.throws(
    () => step(f, newEvent("F8", EventKind.APPROVED, { gate: "change" })),
    /feature F8: the event names no task/,
  );
  assert.equal(f.state, State.EXECUTING);
});

test("test_an_event_of_a_kind_with_no_payload_carries_an_empty_one", () => {
  assert.deepEqual(newEvent("F", EventKind.DEPLOYED).payload, {});
  assert.deepEqual(newEvent("F", EventKind.STAGING_READY).payload, {});
});

test("test_the_stores_mark_counts_a_features_events_and_names_its_last", () => {
  const store = new EventStore();
  assert.deepEqual(store.mark("F"), [0, 0]);
  store.append(newEvent("F", EventKind.STAGING_READY));
  store.append(newEvent("G", EventKind.DEPLOYED));
  store.append(newEvent("F", EventKind.DEPLOYED));
  assert.deepEqual(store.mark("F"), [2, 3]);
  store.delete("F");
  assert.deepEqual(store.mark("F"), [0, 0]);
});

test("test_reading_an_event_as_another_kind_throws_instead_of_returning_a_mistyped_payload", () => {
  const e = newEvent("F", EventKind.AGENT_FINISHED, { role: Role.BUSINESS_ANALYST, output: {} });
  assert.equal(payloadOf(e, EventKind.AGENT_FINISHED).role, Role.BUSINESS_ANALYST);
  assert.throws(
    () => payloadOf(e, EventKind.APPROVED),
    /feature F: agent_finished event read as approved/,
  );
});

const BUG: Finding = {
  title: "500",
  body: "x",
  priority: 1,
  confidence: 0.9,
  location: "api.py:3",
  kind: BugKind.SERVICE,
  owner: Role.SOFTWARE_ENGINEER,
};

test("test_rejecting_the_bugs_gate_sends_the_findings_back_to_the_reviewer_that_filed_them", () => {
  for (const [reviewer, state] of [
    [Role.QUALITY_ASSURANCE, State.QA],
    [Role.DEVOPS_ENGINEER, State.SECURITY],
  ] as const) {
    const f = new Feature("F", {
      state: State.BUG_REVIEW,
      findings: [BUG],
      findings_by: reviewer,
    });
    const reject = newEvent("F", EventKind.REJECTED, {
      gate: Gate.BUGS,
      task_id: null,
      reason: "works for me",
    });
    assert.deepEqual(step(f, reject), [
      new RunAgent(
        reviewer,
        `Review again. The human disagrees with these findings: works for me\n${dump([BUG])}`,
      ),
    ]);
    assert.equal(f.state, state);
    assert.deepEqual(f.decisions, [
      { gate: Gate.BUGS, task_id: null, approved: false, reason: "works for me", by: By.HUMAN },
    ]);
  }
});

test("test_qa_looks_again_after_a_security_fix_round_and_security_then_checks_its_findings", () => {
  const f = new Feature("F", { state: State.STAGING, spec: SPEC });
  const [qa] = step(f, newEvent("F", EventKind.STAGING_READY)) as RunAgent[];
  assert.equal(qa.role, Role.QUALITY_ASSURANCE);
  step(f, finished(Role.QUALITY_ASSURANCE, PASS));
  assert.equal(f.state, State.SECURITY);
  step(f, finished(Role.DEVOPS_ENGINEER, { ...PASS, findings: [BUG], summary: "leaks" }));
  assert.equal(f.state, State.BUG_REVIEW);
  step(f, newEvent("F", EventKind.APPROVED, { gate: Gate.BUGS, task_id: null }));
  const fix = "fix1-software-engineer";
  step(f, finished(Role.SOFTWARE_ENGINEER, CHANGE, fix));
  const [staging] = step(f, newEvent("F", EventKind.APPROVED, { gate: Gate.CHANGE, task_id: fix }));
  assert.ok(staging instanceof BringUpStaging);

  // the fix answers a security finding, so QA only checks that it breaks no criterion
  const [again] = step(f, newEvent("F", EventKind.STAGING_READY)) as RunAgent[];
  assert.equal(again.role, Role.QUALITY_ASSURANCE);
  assert.equal(
    again.instruction,
    "This fix answers security findings. Check it breaks none of the acceptance criteria:\n" +
      `${dump(SPEC.acceptance_criteria)}\nThe fix:\n${dump(f.changes)}`,
  );
  const [sec] = step(f, finished(Role.QUALITY_ASSURANCE, PASS)) as RunAgent[];
  assert.equal(sec.role, Role.DEVOPS_ENGINEER);
  assert.ok(sec.instruction.startsWith("Re-review after fix round 1."), sec.instruction);
});

test("test_left_open_gives_the_findings_still_open_and_the_done_slip_leads_with_them", () => {
  const report = { findings: [BUG], unverified: [], summary: "broken", verified: [] };
  const f = new Feature("F", {
    state: State.DONE_REVIEW,
    spec: SPEC,
    reports: [[Role.QUALITY_ASSURANCE, report]],
  });
  const { parts, open } = leftOpen(f, DEFAULT_LIMITS);
  assert.deepEqual(open, [BUG]);
  assert.ok(parts[0].startsWith("Not fixed:\n- [P1 · 90%] 500"), parts[0]);
  assert.ok(
    doneText(f, DEFAULT_LIMITS).startsWith("Findings below were not fixed. Deploy anyway?"),
  );

  const clean = new Feature("F", { state: State.DONE_REVIEW, spec: SPEC });
  assert.deepEqual(leftOpen(clean, DEFAULT_LIMITS).open, []);
  assert.ok(doneText(clean, DEFAULT_LIMITS).startsWith("QA and security passed. Deploy to prod?"));
});
