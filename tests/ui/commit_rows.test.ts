import assert from "node:assert/strict";
import { test } from "node:test";
import type { Chip, GraphRow } from "../../ui/src/commit_graph.ts";
import { areSameChips, isSameGraphRow } from "../../ui/src/commit_rows.ts";

const row: GraphRow = { lane: 0, hue: 0, lanes: 2, lines: [{ from: 0, into: null, hue: 0 }] };
const chip: Chip = {
  ref: { ref: "refs/heads/main", name: "main", kind: "branch", id: "a", committedAt: 0 },
  here: true,
  same: false,
};

test("test_a_commit_row_read_again_is_the_same_row_until_something_it_shows_changes", () => {
  assert.equal(isSameGraphRow(row, structuredClone(row)), true, "an equal read");
  assert.equal(isSameGraphRow(row, { ...row, lane: 1 }), false, "the dot moved");
  assert.equal(isSameGraphRow(row, { ...row, lines: [] }), false, "a line ended");
  assert.equal(
    isSameGraphRow(row, { ...row, lines: [{ from: 0, into: 1, hue: 0 }] }),
    false,
    "a line turned",
  );
  assert.equal(areSameChips([chip], [structuredClone(chip)]), true, "equal chips");
  assert.equal(areSameChips(undefined, []), true, "no chips either time");
  assert.equal(areSameChips([chip], []), false, "a chip left");
  assert.equal(areSameChips([chip], [{ ...chip, here: false }]), false, "the folder moved");
  assert.equal(
    areSameChips([chip], [{ ...chip, ref: { ...chip.ref, name: "trunk" } }]),
    false,
    "a renamed branch",
  );
});
