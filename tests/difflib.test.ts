import assert from "node:assert/strict";
import { test } from "node:test";
import { SequenceMatcher } from "../src/std/difflib.ts";

const words = (text: string): string[] => (text === "" ? [] : text.split(" "));
const junkA = Array.from({ length: 60 }, (_, i) => (i % 2 === 0 ? "x" : `a${i}`));
const junkB = Array.from({ length: 250 }, (_, i) =>
  i % 2 === 0 ? "x" : `a${i + (i % 7 === 0 ? 1 : 0)}`,
);
const farA = Array.from({ length: 30 }, (_, i) => `l${i}`);
const farB: string[] = [...farA.slice(0, 10), "new", ...farA.slice(10, 25), ...farA.slice(27)];
const CASES: Record<string, [string[], string[]]> = {
  repeat: [words("a b a b a c a b"), words("a b a c a b b a")],
  insert: [words("one two three"), words("one two new three")],
  delete: [words("one two three four"), words("one four")],
  empty: [[], words("x y")],
  junk: [junkA, junkB],
  far: [farA, farB],
  both_empty: [[], []],
  same: [
    ["a", "b", "c"],
    ["a", "b", "c"],
  ],
  replace: [
    ["a", "b", "c"],
    ["a", "x", "c"],
  ],
  different: [
    ["a", "b"],
    ["x", "y"],
  ],
  gone: [["x", "y"], []],
  unicode: [
    ["tiếng", "Việt", "dòng"],
    ["tiếng", "Nam", "dòng"],
  ],
  moved: [
    ["a", "b", "c", "d"],
    ["c", "d", "a", "b"],
  ],
  dup: [
    ["x", "x", "x", "x", "x"],
    ["x", "x", "x"],
  ],
};
const EXPECTED: Record<string, { ops: unknown; withoutJunk: unknown }> = {
  repeat: {
    ops: [
      ["delete", 0, 2, 0, 0],
      ["equal", 2, 8, 0, 6],
      ["insert", 8, 8, 6, 8],
    ],
    withoutJunk: [
      ["delete", 0, 2, 0, 0],
      ["equal", 2, 8, 0, 6],
      ["insert", 8, 8, 6, 8],
    ],
  },
  insert: {
    ops: [
      ["equal", 0, 2, 0, 2],
      ["insert", 2, 2, 2, 3],
      ["equal", 2, 3, 3, 4],
    ],
    withoutJunk: [
      ["equal", 0, 2, 0, 2],
      ["insert", 2, 2, 2, 3],
      ["equal", 2, 3, 3, 4],
    ],
  },
  delete: {
    ops: [
      ["equal", 0, 1, 0, 1],
      ["delete", 1, 3, 1, 1],
      ["equal", 3, 4, 1, 2],
    ],
    withoutJunk: [
      ["equal", 0, 1, 0, 1],
      ["delete", 1, 3, 1, 1],
      ["equal", 3, 4, 1, 2],
    ],
  },
  empty: {
    ops: [["insert", 0, 0, 0, 2]],
    withoutJunk: [["insert", 0, 0, 0, 2]],
  },
  junk: {
    ops: [
      ["equal", 0, 7, 0, 7],
      ["replace", 7, 8, 7, 8],
      ["equal", 8, 21, 8, 21],
      ["replace", 21, 22, 21, 22],
      ["equal", 22, 35, 22, 35],
      ["replace", 35, 36, 35, 36],
      ["equal", 36, 49, 36, 49],
      ["replace", 49, 50, 49, 50],
      ["equal", 50, 60, 50, 60],
      ["insert", 60, 60, 60, 250],
    ],
    withoutJunk: [
      ["equal", 0, 7, 0, 7],
      ["replace", 7, 8, 7, 8],
      ["equal", 8, 21, 8, 21],
      ["replace", 21, 22, 21, 22],
      ["equal", 22, 35, 22, 35],
      ["replace", 35, 36, 35, 36],
      ["equal", 36, 49, 36, 49],
      ["replace", 49, 50, 49, 50],
      ["equal", 50, 60, 50, 60],
      ["insert", 60, 60, 60, 250],
    ],
  },
  both_empty: { ops: [], withoutJunk: [] },
  same: { ops: [["equal", 0, 3, 0, 3]], withoutJunk: [["equal", 0, 3, 0, 3]] },
  replace: {
    ops: [
      ["equal", 0, 1, 0, 1],
      ["replace", 1, 2, 1, 2],
      ["equal", 2, 3, 2, 3],
    ],
    withoutJunk: [
      ["equal", 0, 1, 0, 1],
      ["replace", 1, 2, 1, 2],
      ["equal", 2, 3, 2, 3],
    ],
  },
  different: { ops: [["replace", 0, 2, 0, 2]], withoutJunk: [["replace", 0, 2, 0, 2]] },
  gone: { ops: [["delete", 0, 2, 0, 0]], withoutJunk: [["delete", 0, 2, 0, 0]] },
  unicode: {
    ops: [
      ["equal", 0, 1, 0, 1],
      ["replace", 1, 2, 1, 2],
      ["equal", 2, 3, 2, 3],
    ],
    withoutJunk: [
      ["equal", 0, 1, 0, 1],
      ["replace", 1, 2, 1, 2],
      ["equal", 2, 3, 2, 3],
    ],
  },
  moved: {
    ops: [
      ["insert", 0, 0, 0, 2],
      ["equal", 0, 2, 2, 4],
      ["delete", 2, 4, 4, 4],
    ],
    withoutJunk: [
      ["insert", 0, 0, 0, 2],
      ["equal", 0, 2, 2, 4],
      ["delete", 2, 4, 4, 4],
    ],
  },
  dup: {
    ops: [
      ["equal", 0, 3, 0, 3],
      ["delete", 3, 5, 3, 3],
    ],
    withoutJunk: [
      ["equal", 0, 3, 0, 3],
      ["delete", 3, 5, 3, 3],
    ],
  },
  far: {
    ops: [
      ["equal", 0, 10, 0, 10],
      ["insert", 10, 10, 10, 11],
      ["equal", 10, 25, 11, 26],
      ["delete", 25, 27, 26, 26],
      ["equal", 27, 30, 26, 29],
    ],
    withoutJunk: [
      ["equal", 0, 10, 0, 10],
      ["insert", 10, 10, 10, 11],
      ["equal", 10, 25, 11, 26],
      ["delete", 25, 27, 26, 26],
      ["equal", 27, 30, 26, 29],
    ],
  },
};

function asTuples(matcher: SequenceMatcher): (string | number)[][] {
  return matcher
    .edits()
    .map((edit) => [edit.tag, edit.oldStart, edit.oldEnd, edit.newStart, edit.newEnd]);
}

test("test_difflib_matches_Python_with_and_without_autojunk", () => {
  for (const [name, [oldLines, newLines]] of Object.entries(CASES)) {
    const want = EXPECTED[name];
    assert.deepEqual(asTuples(new SequenceMatcher(oldLines, newLines)), want.ops, name);
    assert.deepEqual(
      asTuples(new SequenceMatcher(oldLines, newLines, { isAutojunk: false })),
      want.withoutJunk,
      `${name} without autojunk`,
    );
  }
});
