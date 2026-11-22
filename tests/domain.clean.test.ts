import assert from "node:assert/strict";
import { test } from "node:test";
import { ValueError } from "../src/compat.ts";
import { modelOf, planFromDict } from "../src/domain.ts";

const TASK = { id: "a", role: "software-engineer", instruction: "do it" };

const bad = (d: Record<string, unknown>, message: RegExp) =>
  assert.throws(
    () => planFromDict(d),
    (e) => e instanceof ValueError && message.test(e.message),
  );

test("test_a_plan_whose_files_is_a_string_is_a_value_error", () => {
  bad({ tasks: [{ ...TASK, files: "a.ts" }] }, /files must be a list of strings/);
});

test("test_a_plan_whose_depends_on_holds_a_non_string_is_a_value_error", () => {
  bad({ tasks: [{ ...TASK, depends_on: [1] }] }, /depends_on must be a list of strings/);
});

test("test_a_plan_whose_id_is_a_number_is_a_value_error", () => {
  bad({ tasks: [{ ...TASK, id: 1 }] }, /id must be a string/);
});

test("test_a_plan_whose_instruction_is_not_a_string_is_a_value_error", () => {
  bad({ tasks: [{ ...TASK, instruction: null }] }, /instruction must be a string/);
});

test("test_a_plan_whose_tasks_is_null_or_not_a_list_is_a_value_error", () => {
  bad({ tasks: null }, /tasks must be a list/);
  bad({ tasks: "a" }, /tasks must be a list/);
});

test("test_a_plan_task_that_is_not_an_object_is_a_value_error", () => {
  bad({ tasks: [null] }, /each task must be an object/);
  bad({ tasks: [["a"]] }, /each task must be an object/);
});

test("test_a_plan_without_files_or_dependencies_reads_them_as_empty", () => {
  const plan = planFromDict({ tasks: [{ ...TASK, depends_on: null }] });
  assert.deepEqual(plan.tasks[0]?.files, []);
  assert.deepEqual(plan.tasks[0]?.depends_on, []);
});

test("test_a_valid_plan_parses_to_the_same_tasks", () => {
  const tasks = [
    {
      id: "a",
      role: "software-engineer",
      instruction: "build it",
      depends_on: [],
      files: ["src/a.ts", "src/b.ts"],
    },
    { id: "b", role: "ui-engineer", instruction: "show it", depends_on: ["a"], files: [] },
  ];
  const plan = planFromDict({
    tasks: [
      {
        id: "a",
        role: "software-engineer",
        instruction: "build it",
        files: ["src/a.ts", "src/b.ts"],
      },
      { id: "b", role: "ui-engineer", instruction: "show it", depends_on: ["a"] },
    ],
  });
  assert.deepEqual(plan.tasks, tasks);
  assert.deepEqual(Object.keys(plan.tasks[0] ?? {}), [
    "id",
    "role",
    "instruction",
    "depends_on",
    "files",
  ]);
});

test("test_an_alias_is_its_model_and_any_other_name_is_none", () => {
  assert.equal(modelOf("haiku"), "claude-haiku-5-5");
  assert.equal(modelOf("claude-haiku-5-5"), undefined);
  assert.equal(modelOf("toString"), undefined); // an Object.prototype name is no alias
});
