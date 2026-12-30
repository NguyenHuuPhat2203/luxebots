import assert from "node:assert/strict";
import { test } from "node:test";
import { Role } from "../src/core/domain.ts";
import { type Decision, Feature, State } from "../src/orchestrator/state.ts";
import type { FeatureSpan } from "../src/orchestrator/store.ts";
import { computeScorecard, scorecard } from "../src/reports/stats.ts";

const human = (taskId: string, role?: Role): Decision => ({
  gate: "change",
  taskId,
  approved: true,
  reason: "",
  passedBy: "human",
  ...(role && { role }),
});

test("test_the_median_the_coder_and_the_first_answers_of_a_features_gates", () => {
  const features = ["a", "b"].map((id) => new Feature(id, { state: State.DEPLOYED }));
  const spans = new Map<string, FeatureSpan>([
    ["a", { firstAt: 0, lastAt: 1000 }],
    ["b", { firstAt: 0, lastAt: 2001 }],
  ]);
  assert.equal(computeScorecard(features, spans)?.deployedMeans?.medianS, 1500.5);
  assert.ok(scorecard(features, spans).includes(" 25 min from request to deploy (median)"));
  {
    const spans = new Map<string, FeatureSpan>([["a", { firstAt: 0, lastAt: 60 }]]);
    const unknown = new Feature("a", { decisions: [human("fix1-software-engineer")] });
    assert.ok(scorecard([unknown], spans).includes("\n- change: 1/1 (100%)"));
    const named = new Feature("a", { decisions: [human("t-7", Role.UI_ENGINEER)] });
    assert.ok(scorecard([named], spans).includes("\n- change · ui-engineer: 1/1 (100%)"));
  }
  {
    const decision = (gate: string): Decision => ({
      ...human("t"),
      gate: gate as Decision["gate"],
    });
    const spans = new Map<string, FeatureSpan>([["a", { firstAt: 0, lastAt: 60 }]]);
    const feature = new Feature("a", { decisions: [decision("zeta"), decision("alpha")] });
    assert.deepEqual(
      computeScorecard([feature], spans)?.firstAnswers.map((a) => a.gate),
      ["alpha", "zeta"],
    );
  }
});
