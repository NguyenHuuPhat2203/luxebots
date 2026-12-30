import assert from "node:assert/strict";
import { test } from "node:test";
import { BoundedMap } from "../../ui/src/bounded_map.ts";

test("test_a_bounded_map_forgets_the_entry_set_longest_ago", () => {
  const drafts = new BoundedMap<string, number>(2);
  drafts.set("first", 1).set("second", 2).set("first", 3).set("third", 4);
  assert.deepEqual(
    [...drafts],
    [
      ["first", 3],
      ["third", 4],
    ],
  );
});
