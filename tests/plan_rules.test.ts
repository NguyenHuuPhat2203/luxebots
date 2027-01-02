import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type DependentTask,
  type FiledTask,
  filesDisjoint,
  isAcyclic,
  readyTasks,
  sharedFile,
  unknownDependencies,
  waveOf,
} from "../src/core/plan_rules.ts";

function after(id: string, ...dependsOn: string[]): DependentTask {
  return { id, dependsOn };
}

function changes(...files: string[]): FiledTask {
  return { files };
}

test("test_a_folder_overlaps_the_files_inside_it_whatever_the_case_and_the_slashes", () => {
  assert.equal(filesDisjoint(changes("Src\\Core"), changes("./src/core/domain.ts")), false);
  assert.equal(filesDisjoint(changes("src/core/domain.ts"), changes("SRC/core/")), false);
  assert.equal(filesDisjoint(changes("src/core"), changes("src/core_rules.ts")), true);
});

test("test_a_task_that_names_no_file_is_never_disjoint", () => {
  assert.equal(filesDisjoint(changes(), changes("a.ts")), false);
  assert.equal(filesDisjoint(changes("a.ts"), changes()), false);
  assert.equal(sharedFile(changes(), changes("a.ts")), null);
});

test("test_the_shared_file_is_named_as_the_first_task_wrote_it", () => {
  const task = changes("docs/a.md", "Src\\Core\\A.ts", "src/core/b.ts");
  assert.equal(sharedFile(task, changes("src/core")), "Src\\Core\\A.ts");
  assert.equal(sharedFile(task, changes("ui")), null);
});

test("test_unknown_dependencies_are_listed_once_and_sorted", () => {
  const ids = new Set(["a", "b"]);
  assert.deepEqual(unknownDependencies(after("b", "z", "a", "y", "z"), ids), ["y", "z"]);
});

test("test_a_diamond_runs_in_three_waves_and_a_task_is_ready_when_all_before_it_are_done", () => {
  const tasks = [after("d", "b", "c"), after("b", "a"), after("c", "a"), after("a")];
  assert.deepEqual(Object.fromEntries(waveOf(tasks)), { a: 0, b: 1, c: 1, d: 2 });
  assert.equal(isAcyclic(tasks), true);
  const ready = (...done: string[]): string[] =>
    readyTasks(tasks, new Set(done)).map((task: DependentTask): string => task.id);
  assert.deepEqual(ready(), ["a"]);
  assert.deepEqual(ready("a", "b"), ["c"]);
  assert.deepEqual(ready("a", "b", "c"), ["d"]);
});

test("test_a_cycle_and_what_waits_for_it_have_no_wave", () => {
  const tasks = [after("a"), after("b", "c", "a"), after("c", "b"), after("d", "c")];
  assert.deepEqual([...waveOf(tasks).keys()], ["a"]);
  assert.equal(isAcyclic(tasks), false);
});

test("test_a_dependency_that_names_no_task_does_not_hold_back_a_wave", () => {
  const tasks = [after("a", "gone"), after("b", "a", "gone")];
  assert.deepEqual(Object.fromEntries(waveOf(tasks)), { a: 0, b: 1 });
  assert.equal(isAcyclic(tasks), true);
});
