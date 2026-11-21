import assert from "node:assert/strict";
import { test } from "node:test";
import { ValueError } from "../src/compat.ts";
import { planFromDict } from "../src/domain.ts";

const invalidGraphs: [string, Record<string, unknown>[], string][] = [
  [
    "tasks0-cycle",
    [{ id: "a", role: "software-engineer", instruction: "", depends_on: ["a"] }],
    "cycle",
  ],
  [
    "tasks1-cycle",
    [
      { id: "a", role: "software-engineer", instruction: "", depends_on: ["b"] },
      { id: "b", role: "ui-engineer", instruction: "", depends_on: ["a"] },
    ],
    "cycle",
  ],
  [
    "tasks2-unknown",
    [{ id: "a", role: "software-engineer", instruction: "", depends_on: ["zz"] }],
    "unknown",
  ],
  [
    "tasks3-coder role",
    [{ id: "a", role: "quality-assurance", instruction: "", depends_on: [] }],
    "coder role",
  ],
];

for (const [name, tasks, error] of invalidGraphs) {
  test(`test_plan_rejects_invalid_graphs[${name}]`, () => {
    assert.throws(
      () => planFromDict({ tasks }),
      (e) => e instanceof ValueError && new RegExp(error).test(e.message),
    );
  });
}
