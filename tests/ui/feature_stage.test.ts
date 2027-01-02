import assert from "node:assert/strict";
import { test } from "node:test";
import type { MergeRequest, TaskSummary } from "../../src/core/wire.ts";
import { State } from "../../src/orchestrator/state.ts";
import { isFeatureEnded, isFeatureWorking, stageOf, WAY } from "../../ui/src/feature_stage.ts";

const stage = (
  state: string,
  more: Partial<Parameters<typeof stageOf>[0]> = {},
): ReturnType<typeof stageOf> =>
  stageOf({ state, tasks: [], mergeRequest: null, waiting: null, ...more });

test("test_a_new_and_a_shipping_feature_are_at_work_and_an_ended_one_is_not", () => {
  for (const state of ["new", "shipping", "executing"])
    assert.equal(isFeatureWorking(state), true, state);
  for (const state of ["spec_gate", "waiting_merge", "halted", "brand_new"])
    assert.equal(isFeatureWorking(state), false, state);
  assert.deepEqual(["deployed", "declined", "halted", "qa"].map(isFeatureEnded), [
    true,
    true,
    true,
    false,
  ]);
});

test("test_every_state_of_a_feature_has_its_step_its_words_and_its_face", () => {
  for (const state of Object.values(State)) {
    const found = stage(state);
    assert.doesNotMatch(found.say, /_/, state);
    assert.ok(found.step === null || (found.step >= 0 && found.step <= WAY.length), state);
  }
  const merged = { state: "merged", ref: "#42" } as MergeRequest;
  assert.equal(stage("deployed", { mergeRequest: merged }).say, "Merged, #42");
  assert.equal(stage("deployed").say, "Done");
  const task = (role: string, status: TaskSummary["status"]): TaskSummary => ({
    id: role,
    role,
    status,
    dependsOn: [],
    instruction: "",
    files: [],
    model: "default",
  });
  const tasks = [
    task("ai-engineer", "done"),
    task("ui-engineer", "gate"),
    task("devops-engineer", "running"),
  ];
  assert.deepEqual(
    [stage("executing", { tasks }).who, stage("executing", { tasks }).works],
    ["devops-engineer", true],
  );
  const waits = stage("executing", { tasks, waiting: { gate: "change", taskId: "ui-engineer" } });
  assert.deepEqual([waits.who, waits.works], ["ui-engineer", undefined]);
  assert.equal(stage("brand_new").say, "brand new", "a state this page does not know");
});
