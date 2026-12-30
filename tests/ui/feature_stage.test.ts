import assert from "node:assert/strict";
import { test } from "node:test";
import type { FeaturePR, TaskSummary } from "../../src/core/wire.ts";
import { State } from "../../src/orchestrator/state.ts";
import { stageOf, WAY } from "../../ui/src/feature_stage.ts";

const at = (state: string, more: Partial<Parameters<typeof stageOf>[0]> = {}) =>
  stageOf({ state, tasks: [], pr: null, waiting: null, ...more });

test("test_every_state_of_a_feature_has_its_step_its_words_and_its_face", () => {
  for (const state of Object.values(State)) {
    const s = at(state);
    assert.doesNotMatch(s.say, /_/, state); // its own words, not the state's name
    assert.ok(s.at === null || (s.at >= 0 && s.at <= WAY.length), state);
  }
  const merged = { state: "merged", ref: "#42" } as FeaturePR;
  assert.equal(at("deployed", { pr: merged }).say, "Merged, #42");
  assert.equal(at("deployed").say, "Done");
  // the code step has the face of who works, or of whose part waits; a part that waits is no work
  const task = (role: string, status: TaskSummary["status"]) => ({
    id: role,
    role,
    status,
    depends_on: [],
  });
  const tasks = [
    task("ai-engineer", "done"),
    task("ui-engineer", "gate"),
    task("devops-engineer", "running"),
  ];
  assert.deepEqual(
    [at("executing", { tasks }).who, at("executing", { tasks }).works],
    ["devops-engineer", true],
  );
  const waits = at("executing", { tasks, waiting: { gate: "change", task_id: "ui-engineer" } });
  assert.deepEqual([waits.who, waits.works], ["ui-engineer", undefined]);
  assert.equal(at("brand_new").say, "brand new"); // a state this page does not know
});
