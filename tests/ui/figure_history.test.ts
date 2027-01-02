import assert from "node:assert/strict";
import { test } from "node:test";
import {
  afterStep,
  type FigureHistory,
  MAX_UNDO_STEPS,
  withChange,
} from "../../ui/src/figure_history.ts";

test("test_changes_of_one_group_undo_together_and_only_the_newest_steps_are_kept", () => {
  let history: FigureHistory | undefined;
  const change = (next: string, group = ""): FigureHistory => {
    history = withChange({ previous: history, saved: "saved", next, group });
    return history;
  };
  change("a", "typing");
  assert.deepEqual(change("ab", "typing").undo, ["saved"], "one group, one step");
  const moved = change("abc");
  assert.deepEqual(moved.undo, ["saved", "ab"]);
  const undone = afterStep({ history: moved, steps: moved.undo, from: "undo", onto: "redo" });
  assert.deepEqual([undone.now, undone.undo, undone.redo], ["ab", ["saved"], ["abc"]]);
  for (let i = 0; i <= MAX_UNDO_STEPS; i++) change(`${i}`);
  assert.equal(history?.undo.length, MAX_UNDO_STEPS);
  assert.equal(history?.undo.at(-1), `${MAX_UNDO_STEPS - 1}`);
});
