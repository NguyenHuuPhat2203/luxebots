import assert from "node:assert/strict";
import test from "node:test";
import { startBody, taskPickOf } from "../../ui/src/agent_pick.ts";

test("test_a_stored_pick_is_read_back_and_an_old_analysis_mode_means_the_data_analyst", () => {
  const cases = [
    [{ mode: "one", agent: "", squad: "" }, false, "software-engineer", "software"],
    [{ mode: "analysis", agent: "", squad: "software" }, false, "analyst", "software"],
    [{ mode: "team", agent: "tech-lead", squad: "research" }, true, "tech-lead", "research"],
    [{ mode: "one", agent: "nobody", squad: "other" }, false, "software-engineer", "software"],
  ] as const;
  for (const [stored, isSquad, agent, squad] of cases) {
    assert.deepEqual(taskPickOf(stored), { isSquad, agent, squad }, JSON.stringify(stored));
  }
});

test("test_a_new_task_carries_its_agent_or_squad_and_a_place_only_for_who_changes_code", () => {
  const single = { isSquad: false, squad: "research" } as const;
  const cases = [
    [
      { ...single, agent: "software-engineer" },
      { mode: "one", place: "copy" },
    ],
    [{ ...single, agent: "analyst" }, { mode: "analysis" }],
    [
      { ...single, agent: "ui-engineer" },
      { mode: "one", agent: "ui-engineer", place: "copy" },
    ],
    [
      { ...single, agent: "tech-lead" },
      { mode: "one", agent: "tech-lead" },
    ],
    [
      { ...single, isSquad: true, agent: "tech-lead" },
      { mode: "team", squad: "research" },
    ],
  ] as const;
  for (const [pick, body] of cases) {
    assert.deepEqual(startBody(pick, "copy"), body, `${pick.agent} ${pick.isSquad}`);
  }
});
