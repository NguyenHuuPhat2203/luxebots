import assert from "node:assert/strict";
import { test } from "node:test";
import { SequenceMatcher } from "../src/std/difflib.ts";

// Expected values come from Python's difflib (3.12), run read-only.
const words = (s: string): string[] => (s === "" ? [] : s.split(" "));
const junkA = Array.from({ length: 60 }, (_, i) => (i % 2 === 0 ? "x" : `a${i}`));
const junkB = Array.from({ length: 250 }, (_, i) =>
  i % 2 === 0 ? "x" : `a${i + (i % 7 === 0 ? 1 : 0)}`,
);
const farA = Array.from({ length: 30 }, (_, i) => `l${i}`);
const farB = [...farA.slice(0, 10), "new", ...farA.slice(10, 25), ...farA.slice(27)];
const CASES: Record<string, [string[], string[]]> = {
  repeat: [words("a b a b a c a b"), words("a b a c a b b a")],
  insert: [words("one two three"), words("one two new three")],
  delete: [words("one two three four"), words("one four")],
  empty: [[], words("x y")],
  junk: [junkA, junkB],
  far: [farA, farB],
};
const EXPECTED: Record<string, { ops: unknown; nj: unknown }> = {
  repeat: {
    ops: [
      ["delete", 0, 2, 0, 0],
      ["equal", 2, 8, 0, 6],
      ["insert", 8, 8, 6, 8],
    ],
    nj: [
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
    nj: [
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
    nj: [
      ["equal", 0, 1, 0, 1],
      ["delete", 1, 3, 1, 1],
      ["equal", 3, 4, 1, 2],
    ],
  },
  empty: {
    ops: [["insert", 0, 0, 0, 2]],
    nj: [["insert", 0, 0, 0, 2]],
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
    nj: [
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
  far: {
    ops: [
      ["equal", 0, 10, 0, 10],
      ["insert", 10, 10, 10, 11],
      ["equal", 10, 25, 11, 26],
      ["delete", 25, 27, 26, 26],
      ["equal", 27, 30, 26, 29],
    ],
    nj: [
      ["equal", 0, 10, 0, 10],
      ["insert", 10, 10, 10, 11],
      ["equal", 10, 25, 11, 26],
      ["delete", 25, 27, 26, 26],
      ["equal", 27, 30, 26, 29],
    ],
  },
};

for (const [name, [a, b]] of Object.entries(CASES)) {
  test(`test_difflib_matches_Python[${name}]`, () => {
    const want = EXPECTED[name];
    const sm = new SequenceMatcher(a, b);
    assert.deepEqual(sm.getOpcodes(), want.ops);
    assert.deepEqual(new SequenceMatcher(a, b, false).getOpcodes(), want.nj);
  });
}
