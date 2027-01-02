import assert from "node:assert/strict";
import { test } from "node:test";
import type { SlipMessage, TaskSummary } from "../../src/core/wire.ts";
import { researchSteps, stageOf, stepNames } from "../../ui/src/feature_stage.ts";
import { choices, slipTitle } from "../../ui/src/slips.ts";

test("test_a_research_feature_reads_as_question_to_report_and_its_review_slip_has_three_answers", () => {
  const task = (id: string, status: TaskSummary["status"]): TaskSummary => ({
    id,
    status,
    role: "ai-engineer",
    dependsOn: [],
    instruction: "",
    files: [],
    model: "default",
  });
  const feature = {
    state: "bugs_gate",
    squad: "research" as const,
    tasks: [task("a", "done"), task("b", "done")],
    mergeRequest: null,
    waiting: { gate: "bugs", taskId: null },
    objections: 2,
  };
  assert.deepEqual(stepNames(feature), [
    "Question",
    "Plan",
    "Experiments",
    "Method review",
    "Report",
  ]);
  assert.equal(stepNames({})[0], "Requirements");
  assert.equal(stageOf({ ...feature, state: "spec_gate" }).say, "Question is ready");
  const steps = researchSteps(feature);
  assert.deepEqual(
    steps.map((step) => step.state),
    ["past", "past", "past", "waits", "ahead"],
  );
  assert.match(steps[2].about, /2 of 2 done$/);
  assert.match(steps[3].about, /2 objections · waiting for you$/);

  const slip: SlipMessage = {
    type: "ask",
    kind: "gate",
    key: "gate:bugs:",
    channel: "F",
    gate: "bugs",
    text: "",
    taskId: null,
    data: { squad: "research", claim: "c", checked: "", objections: [{ blocks: true, text: "t" }] },
  };
  assert.equal(slipTitle(slip), "Method review: 1 objection");
  assert.deepEqual(
    choices(slip).map((choice) => [choice.label, choice.approve, choice.output]),
    [
      ["Send back to fix", true, undefined],
      ["Accept as it is", true, { answer: "accept" }],
      ["Reject the work", false, { answer: "drop" }],
    ],
  );
  assert.deepEqual(
    choices({ ...slip, data: null }).map((choice) => choice.label),
    ["Approve", "Ask for changes"],
  );
});
