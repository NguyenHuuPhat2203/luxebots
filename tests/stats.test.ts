import assert from "node:assert/strict";
import { test } from "node:test";
import { Role } from "../src/core/domain.ts";
import { type Decision, Feature, State } from "../src/orchestrator/state.ts";
import { compute, scorecard } from "../src/reports/stats.ts";

const human = (task_id: string, role?: Role): Decision => ({
  gate: "change",
  task_id,
  approved: true,
  reason: "",
  by: "human",
  ...(role && { role }),
});

test("test_the_median_the_coder_and_the_first_answers_of_a_features_gates", () => {
  // the median time to deploy is kept in seconds and the text divides it
  const features = ["a", "b"].map((id) => new Feature(id, { state: State.DEPLOYED }));
  const spans = new Map<string, [number, number]>([
    ["a", [0, 1000]],
    ["b", [0, 2001]],
  ]);
  assert.equal(compute(features, spans)?.deployed_means?.median_s, 1500.5);
  assert.ok(scorecard(features, spans).includes(" 25 min from request to deploy (median)"));
  // the coder of a change comes from its decision never from the task id
  {
    const spans = new Map<string, [number, number]>([["a", [0, 60]]]);
    // the id looks like a fix task, but nothing says whose it is
    const unknown = new Feature("a", { decisions: [human("fix1-software-engineer")] });
    assert.ok(scorecard([unknown], spans).includes("\n- change: 1/1 (100%)"));
    // a task id that follows no pattern: the decision knows its coder
    const named = new Feature("a", { decisions: [human("t-7", Role.UI_ENGINEER)] });
    assert.ok(scorecard([named], spans).includes("\n- change · ui-engineer: 1/1 (100%)"));
  }
  // first answers of gates the flow does not list keep a total order
  {
    const decision = (gate: string): Decision => ({
      ...human("t"),
      gate: gate as Decision["gate"],
    });
    const spans = new Map<string, [number, number]>([["a", [0, 60]]]);
    const f = new Feature("a", { decisions: [decision("zeta"), decision("alpha")] });
    assert.deepEqual(
      compute([f], spans)?.first_answers.map((a) => a.gate),
      ["alpha", "zeta"],
    );
  }
});
