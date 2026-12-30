import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { InMemorySessionStore } from "../src/brains/sessions.ts";
import {
  type BrainResult,
  BugKind,
  type Finding,
  newBrainResult,
  Role,
  type Spec,
} from "../src/core/domain.ts";
import { Orchestrator } from "../src/orchestrator/orchestrator.ts";
import { FakeHumans } from "../src/orchestrator/ports.ts";
import { record } from "../src/orchestrator/record.ts";
import { inAppInstruction } from "../src/orchestrator/runner.ts";
import { criterionLine, doneText, dump, leftOpen, specText } from "../src/orchestrator/slips.ts";
import {
  type Action,
  BringUpStaging,
  By,
  DEFAULT_LIMITS,
  EventKind,
  Feature,
  Gate,
  isOpen,
  newEvent,
  RunAgent,
  State,
  step,
  title,
} from "../src/orchestrator/state.ts";
import { EventStore, Links } from "../src/orchestrator/store.ts";
import { scorecard } from "../src/reports/stats.ts";
import { ValueError } from "../src/std/compat.ts";
import { lobbyDeps, tmpDir } from "./support/helpers.ts";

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
const _SERVICE_BUG = { findings: [FINDING], unverified: [], summary: "broken" };
const RUN = { text: "ac2", verify: "run" };

function finished(
  fid: string,
  role: Role,
  output: Record<string, unknown>,
  task_id: string | null = null,
  cost = 1.0,
) {
  return newEvent(fid, EventKind.AGENT_FINISHED, { role, task_id, output, cost_usd: cost });
}

function _approved(
  fid: string,
  gate: Gate,
  task_id: string | null = null,
  output: Record<string, unknown> | null = null,
) {
  const payload = { gate, task_id, ...(output ? { output } : {}) };
  return newEvent(fid, EventKind.APPROVED, payload);
}

const _tasks = (xs: Action[]) => xs.map((a) => (a as RunAgent).task_id);

const result = (structured: unknown): BrainResult =>
  newBrainResult({ session_id: "s", text: "", structured });

const BUG: Finding = {
  title: "500",
  body: "x",
  priority: 1,
  confidence: 0.9,
  location: "api.py:3",
  kind: BugKind.SERVICE,
  owner: Role.SOFTWARE_ENGINEER,
};

test("test_rejecting_the_bugs_gate_goes_back_to_its_reviewer_qa_looks_again_after_a_security_fix_round_and_the_done_slip_leads_with_the_findings_left_open", () => {
  // rejecting the bugs gate sends the findings back to the reviewer that filed them
  for (const [reviewer, state] of [
    [Role.QUALITY_ASSURANCE, State.QA],
    [Role.DEVOPS_ENGINEER, State.SECURITY],
  ] as const) {
    const f = new Feature("F", {
      state: State.BUGS_GATE,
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

  // QA looks again after a security fix round and security then checks its findings
  const f = new Feature("F", { state: State.STAGING, spec: SPEC });
  const [qa] = step(f, newEvent("F", EventKind.STAGING_READY)) as RunAgent[];
  assert.equal(qa.role, Role.QUALITY_ASSURANCE);
  step(f, finished("F", Role.QUALITY_ASSURANCE, PASS));
  assert.equal(f.state, State.SECURITY);
  step(f, finished("F", Role.DEVOPS_ENGINEER, { ...PASS, findings: [BUG], summary: "leaks" }));
  assert.equal(f.state, State.BUGS_GATE);
  step(f, newEvent("F", EventKind.APPROVED, { gate: Gate.BUGS, task_id: null }));
  const fix = "fix1-software-engineer";
  step(f, finished("F", Role.SOFTWARE_ENGINEER, CHANGE, fix));
  const [staging] = step(f, newEvent("F", EventKind.APPROVED, { gate: Gate.CHANGE, task_id: fix }));
  assert.ok(staging instanceof BringUpStaging);
  // the fix answers a security finding, so QA only checks that it breaks no criterion
  const [qaAgain] = step(f, newEvent("F", EventKind.STAGING_READY)) as RunAgent[];
  assert.equal(qaAgain.role, Role.QUALITY_ASSURANCE);
  assert.equal(
    qaAgain.instruction,
    "This fix answers security findings. Check it breaks none of the acceptance criteria:\n" +
      `${dump(SPEC.acceptance_criteria)}\nThe fix:\n${dump(f.changes)}`,
  );
  const [sec] = step(f, finished("F", Role.QUALITY_ASSURANCE, PASS)) as RunAgent[];
  assert.equal(sec.role, Role.DEVOPS_ENGINEER);
  assert.ok(sec.instruction.startsWith("Re-review after fix round 1."), sec.instruction);

  // left_open gives the findings still open and the done slip leads with them
  const open = new Feature("F", {
    state: State.DONE_GATE,
    spec: SPEC,
    reports: [
      [
        Role.QUALITY_ASSURANCE,
        { findings: [BUG], unverified: [], summary: "broken", verified: [] },
      ],
    ],
  });
  const left = leftOpen(open, DEFAULT_LIMITS);
  assert.deepEqual(left.open, [BUG]);
  assert.ok(left.parts[0].startsWith("Not fixed:\n- [P1 · 90%] 500"), left.parts[0]);
  assert.ok(doneText(open, DEFAULT_LIMITS).startsWith("Findings below were not fixed. Approve to"));
  const clean = new Feature("F", { state: State.DONE_GATE, spec: SPEC });
  assert.deepEqual(leftOpen(clean, DEFAULT_LIMITS).open, []);
  assert.equal(
    doneText(clean, DEFAULT_LIMITS),
    "QA and security passed. Approve to finish? (the deploy is yours to do)\n\nCost $0.00, fix rounds: 0",
  );

  // the slip of the whole work: every round's changes, each reviewer's last word, the cost
  const said = (summary: string) => ({ findings: [], unverified: [], verified: [], summary });
  const built = new Feature("F", {
    git: { branch: "luxebots/x", base: "main", remote: "origin" },
    cost_usd: 0.349,
    fix_round: 1,
    reports: [
      [Role.QUALITY_ASSURANCE, said("broken")],
      [Role.QUALITY_ASSURANCE, said("works now")],
      [Role.DEVOPS_ENGINEER, said("")],
    ],
  });
  const tests = [{ name: "tests", ok: true, output: "" }];
  built.shipped.set("api", {
    status: "changed",
    summary: "done",
    files: ["api.py"],
    checks: tests,
  });
  built.shipped.set("ui", { status: "changed", summary: "two\nlines", files: [] });
  assert.equal(
    doneText(built, DEFAULT_LIMITS),
    "QA and security passed. Approve to push it and open its request to merge into main?\n\n" +
      "Changes:\n- api: done (api.py; tests passed)\n- ui: two lines\n\n" +
      "Reviews:\n- quality-assurance: works now\n\nCost $0.35, fix rounds: 1",
  );
  built.pr = { ref: "#3", state: "open" } as Feature["pr"];
  assert.match(
    doneText(built, DEFAULT_LIMITS),
    /^QA and security passed\. Approve to push the fix to #3\?/,
  );
});

test("test_a_spec_edited_at_the_gate_or_written_by_older_code_replays_clean_into_the_slips_the_prompt_and_the_record", () => {
  const draft = (extra: ReturnType<typeof newEvent>[] = []) =>
    Feature.replay("F", [
      newEvent("F", EventKind.REQUESTED, { request: "r" }),
      finished("F", Role.BUSINESS_ANALYST, SPEC),
      ...extra,
    ]);
  const edit = (output: Record<string, unknown>) =>
    newEvent("F", EventKind.APPROVED, { gate: "spec", task_id: null, output });

  // an empty edit at the spec gate keeps the spec
  const empty = new Feature("F9", { state: State.SPEC_DRAFTING });
  step(empty, finished("F9", Role.BUSINESS_ANALYST, SPEC));
  step(empty, newEvent("F", EventKind.APPROVED, { gate: "spec", task_id: null, output: {} }));
  assert.deepEqual(empty.spec, SPEC);
  assert.equal(empty.state, State.PLANNING);

  // criterion lines are bulleted or numbered the same way everywhere
  const c = { text: "it works", verify: "run" } as const;
  assert.equal(criterionLine(c), "- [run] it works");
  assert.equal(criterionLine(c, "2."), "2. [run] it works");
  assert.ok(specText({ ...SPEC, acceptance_criteria: [c] }).includes("\n- [run] it works"));

  // a spec of an older log: plain-string criteria and no `questions`
  const legacy = { title: "T", user_stories: ["s"], acceptance_criteria: ["it works", RUN] };
  const old = Feature.replay("F", [
    newEvent("F", EventKind.REQUESTED, { request: "r" }),
    finished("F", Role.BUSINESS_ANALYST, legacy),
  ]);
  const oldSpec = old.spec as Spec;
  assert.deepEqual(oldSpec.acceptance_criteria, [RUN]);
  assert.deepEqual(oldSpec.questions, []);
  assert.ok(!specText(oldSpec).includes("undefined"));
  // the prompt the runner builds for QA in the app
  assert.ok(inAppInstruction("go", old).endsWith("Acceptance criteria by number:\n1. [run] ac2"));
  const left = leftOpen(old, DEFAULT_LIMITS).parts.join("\n");
  assert.ok(left.includes("- ac2") && !left.includes("undefined"), left);
  assert.ok(!record(old).includes("undefined"));

  // a malformed edit replays and the bad items are dropped: stored data must never stop a replay
  const malformed = draft([
    edit({
      title: "x",
      user_stories: ["a", {}],
      acceptance_criteria: [{}, "legacy", RUN, { text: "t", verify: "maybe" }],
      questions: [
        { question: "q", options: ["a", "b"], recommended: 5 },
        { question: "q2", options: ["a", "b"], recommended: 1 },
      ],
    }),
  ]);
  assert.deepEqual(malformed.spec, {
    title: "x",
    user_stories: ["a"],
    acceptance_criteria: [RUN],
    questions: [{ question: "q2", options: ["a", "b"], recommended: 1 }],
  });
  assert.equal(malformed.state, State.PLANNING);

  // a hand-edited spec keeps only the fields the type names
  const hand = draft([
    edit({
      title: "x",
      user_stories: [],
      acceptance_criteria: [{ ...RUN, note: "x" }],
      questions: [
        { question: "q", options: ["a", "b"], recommended: 1, answer: "a", extra: 1 },
        { question: "q2", options: ["a"], recommended: 0, answer: 7 },
      ],
    }),
  ]);
  assert.deepEqual(hand.spec?.acceptance_criteria, [RUN]);
  assert.deepEqual(hand.spec?.questions, [
    { question: "q", options: ["a", "b"], recommended: 1, answer: "a" },
    { question: "q2", options: ["a"], recommended: 0 },
  ]);

  // an edit with no criteria or questions reads as empty
  const bare = draft([edit({ title: "x" })]);
  assert.equal(bare.spec?.title, "x");
  assert.deepEqual([bare.spec?.acceptance_criteria, bare.spec?.questions], [[], []]);
  assert.ok(!specText(bare.spec as Spec).includes("undefined"));
  assert.ok(inAppInstruction("go", bare).endsWith("Acceptance criteria by number:\n"));
  assert.ok(!record(bare).includes("undefined"));

  // an edit at the gate is cleaned the same way as a drafted spec
  const gate = new Feature("F", { state: State.SPEC_GATE, spec: SPEC });
  step(gate, edit({ title: "T2", user_stories: ["s"], acceptance_criteria: ["old", RUN] }));
  assert.deepEqual(gate.spec?.acceptance_criteria, [RUN]);
  assert.deepEqual(gate.spec?.questions, []);
  const text = record(gate).split("## Spec")[1].split("##")[0];
  assert.ok(text.includes("- [run] ac2") && !text.includes("undefined"), text);
});

test("test_a_feature_is_called_by_its_spec_title_or_request_on_one_line_and_deployed_and_halted_ones_are_not_open", () => {
  assert.equal(title(new Feature("F9")), "F9");
  assert.equal(title(new Feature("F9", { request: " \n " })), "F9");
  assert.equal(title(new Feature("F9", { request: "add  a\nbutton" })), "add a button");
  assert.equal(title(new Feature("F9", { request: "thêm  nút\nđăng nhập" })), "thêm nút đăng nhập");
  const f = new Feature("F9", { spec: { ...SPEC, title: " Export  PDF\n\nreports " } });
  assert.equal(title(f), "Export PDF reports");
  assert.equal(title(new Feature("F9", { spec: { ...SPEC, title: "x".repeat(90) } })).length, 80);
  assert.equal(
    title(new Feature("F9", { request: "add it", spec: { ...SPEC, title: " " } })),
    "add it",
  );

  assert.deepEqual(
    [State.NEW, State.QA, State.DEPLOYING, State.DEPLOYED, State.HALTED].map((state) =>
      isOpen(new Feature("F", { state })),
    ),
    [true, true, true, false, false],
  );
  const features = [State.DEPLOYED, State.HALTED, State.PLANNING].map(
    (state, i) => new Feature(`f${i}`, { state }),
  );
  const spans = new Map<string, [number, number]>(features.map((x) => [x.id, [0, 60]]));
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

test("test_the_event_log_replays_what_older_code_wrote_refuses_what_the_machine_refuses_halts_only_the_feature_it_cannot_replay_and_counts_its_events", async () => {
  // a log written by older code replays and names the coder of each change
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

  const old = Feature.replay("F", new EventStore(file).load("F"));
  assert.equal(old.state, State.STAGING);
  assert.equal(old.fix_round, 1);
  // its record has the plan of the fix round after the one it was approved with
  assert.match(
    record(old),
    /## Plan\n- `api` .*\n\n### Fix round 1\n- `fix1-software-engineer` · software-engineer · /,
  );
  assert.ok(Math.abs(old.cost_usd - 0.6) < 1e-9);
  assert.deepEqual(
    old.runs.map((r) => [r.role, r.task_id, r.start]),
    [["quality-assurance", null, 1.5]],
  );
  assert.deepEqual(old.decisions, [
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
  const card = scorecard([old], new Map([["F", [0, 60]]]));
  assert.ok(card.includes("- change · software-engineer: 1/1 (100%)"), card);
  assert.ok(card.includes("- bugs: 1/1 (100%)"), card);

  // an event the state machine refuses is not written to the log
  const store = new EventStore();
  store.append(newEvent("F", EventKind.REQUESTED, { request: "r" }));
  store.append(finished("F", Role.BUSINESS_ANALYST, SPEC));
  store.append(newEvent("F", EventKind.APPROVED, { gate: "spec", task_id: null }));
  const orch = new Orchestrator(
    store,
    new FakeBrain(),
    new InMemorySessionStore(),
    new FakeHumans(),
    {},
    lobbyDeps(),
  );
  assert.equal(orch.feature("F").state, State.PLANNING);
  await assert.rejects(
    orch.handle(finished("F", Role.TECH_LEAD, { tasks: "x" })), // a plan `planFromDict` refuses
    (e) => e instanceof ValueError,
  );
  assert.equal(store.load("F").length, 3); // nothing was appended
  assert.equal(orch.feature("F").state, State.PLANNING);
  assert.equal(Feature.replay("F", store.load("F")).state, State.PLANNING); // and it still replays

  // a log that cannot be replayed halts its own feature, not the project
  const mixed = new EventStore();
  mixed.append(newEvent("G", EventKind.REQUESTED, { request: "good" }));
  mixed.append(newEvent("G", EventKind.AGENT_FINISHED, { role: "business-analyst", output: SPEC }));
  mixed.append(newEvent("B", EventKind.REQUESTED, { request: "bad" }));
  mixed.append(newEvent("B", EventKind.AGENT_FINISHED, { role: "business-analyst", output: SPEC }));
  mixed.append(newEvent("B", EventKind.APPROVED, { gate: "spec", task_id: null }));
  mixed.append(
    newEvent("B", EventKind.AGENT_FINISHED, {
      role: "tech-lead",
      output: { tasks: [{ ...API, files: "a.ts" }] },
    }),
  );
  const both = new Orchestrator(
    mixed,
    new FakeBrain(),
    new InMemorySessionStore(),
    new FakeHumans(),
    {},
    lobbyDeps(),
  );
  const [good, bad] = both.features();
  assert.equal(good.id, "G");
  assert.equal(good.state, State.SPEC_GATE);
  assert.equal(bad.state, State.HALTED);
  assert.ok(bad.halted.startsWith("its event log cannot be replayed: "), bad.halted);
  assert.equal(bad.request, "bad"); // what replayed before the refusal is kept
  assert.equal(await both.resume(), 0); // neither feature has work in flight; nothing throws

  // the store's mark counts a feature's events and names its last
  const marks = new EventStore();
  assert.deepEqual(marks.mark("F"), [0, 0]);
  marks.append(newEvent("F", EventKind.STAGING_READY));
  marks.append(newEvent("G", EventKind.DEPLOYED));
  marks.append(newEvent("F", EventKind.DEPLOYED));
  assert.deepEqual(marks.mark("F"), [2, 3]);
  marks.delete("F");
  assert.deepEqual(marks.mark("F"), [0, 0]);
});

test("test_work_cut_off_by_a_restart_names_staging_and_deploy_in_words_and_which_chat_a_feature_answers_to_survives_a_restart", async () => {
  const log = (upTo: number) =>
    [
      newEvent("F", EventKind.REQUESTED, { request: "r", bypass: true }),
      finished("F", Role.BUSINESS_ANALYST, SPEC),
      finished("F", Role.TECH_LEAD, { tasks: [API] }),
      finished("F", Role.SOFTWARE_ENGINEER, CHANGE, "api"),
      newEvent("F", EventKind.APPROVED, { gate: "change", task_id: "api" }), // staging never came up
      newEvent("F", EventKind.STAGING_READY),
      finished("F", Role.QUALITY_ASSURANCE, PASS),
      finished("F", Role.DEVOPS_ENGINEER, PASS),
      newEvent("F", EventKind.APPROVED, { gate: "done", task_id: null }), // the deploy never ran
    ].slice(0, upTo);

  const staging = new EventStore();
  for (const e of log(5)) staging.append(e);
  const human = new FakeHumans();
  const orch = new Orchestrator(
    staging,
    new FakeBrain(result(PASS), result(PASS)),
    new InMemorySessionStore(),
    human,
    {},
    lobbyDeps(),
  );
  assert.equal(await orch.resume(), 1);
  await orch.waitIdle();
  const kinds = staging.load("F").map((e) => e.kind);
  assert.equal(kinds[5], EventKind.STAGING_READY); // right after the approval that cut it off
  assert.ok(human.notices.some((n) => n[1] === "picking up after a restart: staging"));

  const deploy = new EventStore();
  for (const e of log(9)) deploy.append(e);
  const humans = new FakeHumans();
  const later = new Orchestrator(
    deploy,
    new FakeBrain(),
    new InMemorySessionStore(),
    humans,
    {},
    lobbyDeps(),
  );
  assert.equal(later.feature("F").state, State.DEPLOYING);
  assert.equal(await later.resume(), 1);
  await later.waitIdle();
  assert.equal(deploy.load("F").at(-1)?.kind, EventKind.DEPLOYED);
  assert.equal(later.feature("F").state, State.DEPLOYED);
  assert.ok(humans.notices.some((n) => n[1] === "picking up after a restart: deploy"));

  // links live on disk: after a restart a chat's "ok" still means its own features' gates, and a
  // feature started in an editor still borrows that editor's tools
  const linksFile = path.join(tmpDir(), "links.json");
  const links = new Links(linksFile);
  links.touch("vscode:1", "aaaa0000", true);
  links.touch("web:1", "bbbb0000", false);
  links.touch("vscode:1", "cccc0000", true);
  links.web("cccc0000"); // decided on the web card: built-ins next
  const again = new Links(linksFile);
  assert.deepEqual(again.features("vscode:1"), ["cccc0000", "aaaa0000"]);
  assert.deepEqual([again.editor("aaaa0000"), again.editor("cccc0000")], ["vscode:1", null]);
  assert.ok(again.chat("cccc0000") === "vscode:1" && again.features("web:2").length === 0);
});
