import assert from "node:assert/strict";
import { test } from "node:test";
import { Role, type Spec } from "../src/domain.ts";
import { record } from "../src/orchestrator/record.ts";
import {
  type AskHuman,
  EventKind,
  Feature,
  Gate,
  newEvent,
  State,
  step,
} from "../src/orchestrator/state.ts";

const SPEC: Spec = {
  title: "Bell",
  user_stories: ["s"],
  acceptance_criteria: [
    { text: "the code has a Bell component", verify: "read" },
    { text: "clicking the bell lists three tabs", verify: "run" },
    { text: "the bell looks like a bell", verify: "human" },
  ],
  questions: [],
};
const PASS = { findings: [], unverified: [], summary: "ok" };

function atQa(): Feature {
  const f = new Feature("F1", { request: "bell", state: State.QA, spec: SPEC });
  f.shipped = new Map([["ui", { status: "changed", summary: "bell", branch: "b", files: [] }]]);
  return f;
}

function reviewed(role: Role, report: Record<string, unknown> = {}) {
  const payload = { role, task_id: null, output: { ...PASS, ...report }, cost_usd: 0.0 };
  return newEvent("F1", EventKind.AGENT_FINISHED, payload);
}

test("test_the_done_gate_shows_what_qa_saw_in_the_app_and_stops_asking_the_human_for_it", () => {
  let f = atQa();
  const seen = [
    { criterion: 2, shot: "tabs.png" },
    { criterion: 9, shot: "tabs.png" },
  ];
  step(f, reviewed(Role.QUALITY_ASSURANCE, { verified: seen, shots: ["tabs.png", "icon.png"] }));
  const [done] = step(f, reviewed(Role.DEVOPS_ENGINEER)) as AskHuman[];
  assert.equal(done.gate, Gate.DONE);
  assert.ok(done.text.includes("Seen holding in the running app (screenshot):"));
  assert.ok(done.text.includes("- clicking the bell lists three tabs (tabs.png)"));
  const yourself = done.text.split("Check these yourself")[1];
  assert.ok(yourself.includes("the bell looks like a bell") && !yourself.includes("three tabs"));
  assert.deepEqual(done.data, {
    feature: "F1",
    shots: [
      { name: "tabs.png", note: "clicking the bell lists three tabs" },
      { name: "icon.png", note: "" },
    ],
  });
  assert.ok(record(f).includes("- clicking the bell lists three tabs (screenshot `tabs.png`)"));

  // A criterion that fails in the app is a finding like any other: it blocks at P1.
  f = atQa();
  const broken = {
    title: "the bell lists two tabs",
    body: "1. open /\n2. click the bell",
    priority: 1,
    confidence: 0.9,
    location: "/",
    kind: "service",
    owner: "ui-engineer",
  };
  const [bugs] = step(
    f,
    reviewed(Role.QUALITY_ASSURANCE, { findings: [broken], shots: ["tabs.png"] }),
  ) as AskHuman[];
  assert.ok(bugs.gate === Gate.BUGS && bugs.text.includes("click the bell"));
});
