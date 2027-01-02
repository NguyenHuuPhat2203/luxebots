import assert from "node:assert/strict";
import { test } from "node:test";
import {
  canLink,
  type DraftTask,
  draftOf,
  layoutOf,
  linked,
  outputOf,
  problemsOf,
  turnPairs,
  unlinked,
  withChange,
  withNewTask,
  withoutTask,
} from "../../ui/src/plan_graph.ts";

const task = (id: string, more: Partial<DraftTask> = {}): DraftTask => ({
  id,
  role: "software-engineer",
  model: "default",
  instruction: `build ${id}`,
  dependsOn: [],
  files: [],
  ...more,
});

const chain = [task("t1"), task("t2", { dependsOn: ["t1"] }), task("t3", { dependsOn: ["t2"] })];

const dependencies = (tasks: readonly DraftTask[]): (readonly string[])[] =>
  tasks.map((found) => found.dependsOn);

const textsOf = (tasks: readonly DraftTask[]): string[] =>
  problemsOf(tasks).map((problem) => problem.text);

test("test_a_well_formed_plan_is_read_task_by_task", () => {
  const written = task("t1", { model: "opus", files: ["a.ts"], dependsOn: ["t0"] });
  assert.deepEqual(draftOf({ tasks: [written] }), [written]);
});

test("test_missing_and_wrong_fields_of_a_task_are_read_as_empty", () => {
  const empty = task("", { role: "", instruction: "" });
  assert.deepEqual(draftOf({ tasks: [{}] }), [empty]);
  assert.deepEqual(
    draftOf({ tasks: [{ id: 1, model: "", dependsOn: "t1", files: [2, "a.ts"] }] }),
    [{ ...empty, files: ["a.ts"] }],
  );
});

test("test_entries_that_are_no_task_and_data_without_a_list_are_dropped", () => {
  assert.equal(draftOf({ tasks: [null, "t1", 3, [], task("t1")] }).length, 1);
  assert.deepEqual([draftOf(null), draftOf(undefined), draftOf({ tasks: "t1" })], [[], [], []]);
});

test("test_the_output_keeps_the_other_keys_and_leaves_a_default_model_out", () => {
  const output = outputOf({ summary: "two steps", tasks: [] }, [
    task("t1"),
    task("t2", { model: "haiku" }),
  ]);
  assert.equal(output.summary, "two steps");
  const [first, second] = output.tasks as Record<string, unknown>[];
  assert.ok(first && !("model" in first));
  assert.equal(second?.model, "haiku");
});

test("test_a_well_formed_plan_comes_out_as_it_went_in", () => {
  const data = {
    summary: "s",
    tasks: [
      { id: "t1", role: "ui-engineer", instruction: "draw", dependsOn: [], files: ["a.tsx"] },
      {
        id: "t2",
        role: "ai-engineer",
        instruction: "ask",
        dependsOn: ["t1"],
        files: [],
        model: "sonnet",
      },
    ],
  };
  assert.deepEqual(outputOf(data, draftOf(data)), data);
});

test("test_a_good_plan_has_no_problem", () => {
  assert.deepEqual(problemsOf(chain), []);
});

test("test_a_plan_without_a_task_is_a_problem", () => {
  assert.deepEqual(problemsOf([]), [{ taskId: null, text: "a plan needs at least one task" }]);
});

test("test_a_task_without_an_id_is_named_by_its_place", () => {
  assert.deepEqual(textsOf([task("")]), ["Task 1 needs an id"]);
});

test("test_an_id_used_twice_is_a_problem", () => {
  assert.deepEqual(textsOf([task("t1"), task("t1")]), ["t1 is the id of more than one task"]);
});

test("test_a_task_for_a_role_that_writes_no_code_is_a_problem", () => {
  assert.deepEqual(textsOf([task("t1", { role: "qa" })]), ["t1 needs a coder as its agent"]);
});

test("test_a_blank_instruction_is_a_problem", () => {
  assert.deepEqual(problemsOf([task("t1", { instruction: "  " })]), [
    { taskId: "t1", text: "t1 does not say what to do" },
  ]);
});

test("test_a_dependency_on_no_task_is_a_problem", () => {
  assert.deepEqual(textsOf([task("t1", { dependsOn: ["t9"] })]), [
    "t1 runs after t9, which is not a task",
  ]);
});

test("test_tasks_that_wait_for_each_other_are_a_problem_of_the_plan", () => {
  const cycle = [task("t1", { dependsOn: ["t2"] }), task("t2", { dependsOn: ["t1"] })];
  assert.deepEqual(problemsOf(cycle), [{ taskId: null, text: "dependency cycle" }]);
});

test("test_a_link_to_itself_twice_or_to_an_unknown_task_is_refused", () => {
  assert.equal(canLink(chain, { from: "t1", to: "t1" }), false);
  assert.equal(canLink(chain, { from: "t1", to: "t2" }), false);
  assert.equal(canLink(chain, { from: "t9", to: "t1" }), false);
  assert.equal(canLink(chain, { from: "t1", to: "t9" }), false);
  assert.equal(canLink(chain, { from: "t1", to: "t3" }), true);
});

test("test_a_link_that_closes_a_cycle_is_refused_and_changes_nothing", () => {
  assert.equal(canLink(chain, { from: "t2", to: "t1" }), false);
  assert.equal(canLink(chain, { from: "t3", to: "t1" }), false);
  assert.deepEqual(linked(chain, { from: "t3", to: "t1" }), chain);
});

test("test_linking_and_unlinking_change_what_a_task_runs_after", () => {
  const added = linked(chain, { from: "t1", to: "t3" });
  assert.deepEqual(dependencies(added), [[], ["t1"], ["t2", "t1"]]);
  assert.deepEqual(unlinked(added, { from: "t1", to: "t3" }), chain);
});

test("test_a_new_task_takes_an_id_no_task_has", () => {
  const added = withNewTask([task("t1"), task("t3")]);
  assert.deepEqual(added.at(-1), task("t4", { instruction: "" }));
});

test("test_a_deleted_task_is_no_longer_waited_for", () => {
  assert.deepEqual(dependencies(withoutTask(chain, "t2")), [[], []]);
});

test("test_a_renamed_task_is_still_waited_for", () => {
  const renamed = withChange(chain, "t1", { id: "schema" });
  assert.equal(renamed[0]?.id, "schema");
  assert.deepEqual(dependencies(renamed), [[], ["schema"], ["t2"]]);
});

test("test_independent_tasks_that_share_a_file_take_turns", () => {
  const tasks = [
    task("t1", { files: ["src/a.ts"] }),
    task("t2", { files: ["src/b.ts", "./src/a.ts"] }),
    task("t3", { files: ["src/c.ts"] }),
  ];
  assert.deepEqual(turnPairs(tasks), [{ first: "t1", second: "t2", file: "src/a.ts" }]);
});

test("test_a_task_that_names_no_file_takes_turns_with_every_other", () => {
  assert.deepEqual(turnPairs([task("t1"), task("t2", { files: ["a.ts"] })]), [
    { first: "t1", second: "t2", file: null },
  ]);
});

test("test_tasks_ordered_through_a_third_need_no_turns", () => {
  assert.deepEqual(turnPairs(chain), []);
  assert.deepEqual(turnPairs([...chain].reverse()), []);
});

test("test_a_diamond_is_laid_out_in_three_columns", () => {
  const { places, columns, rows } = layoutOf([
    task("start"),
    task("left", { dependsOn: ["start"] }),
    task("right", { dependsOn: ["start"] }),
    task("end", { dependsOn: ["left", "right"] }),
  ]);
  assert.deepEqual(
    [...places.values()],
    [
      { column: 0, row: 0 },
      { column: 1, row: 0 },
      { column: 1, row: 1 },
      { column: 2, row: 0 },
    ],
  );
  assert.deepEqual([columns, rows], [3, 2]);
});

test("test_tasks_on_a_cycle_are_laid_out_in_one_last_column", () => {
  const { places, columns, rows } = layoutOf([
    task("t1", { dependsOn: ["t2"] }),
    task("t2", { dependsOn: ["t1"] }),
    task("t3"),
  ]);
  assert.deepEqual(places.get("t1"), { column: 1, row: 0 });
  assert.deepEqual(places.get("t2"), { column: 1, row: 1 });
  assert.deepEqual(places.get("t3"), { column: 0, row: 0 });
  assert.deepEqual([columns, rows], [2, 2]);
});
