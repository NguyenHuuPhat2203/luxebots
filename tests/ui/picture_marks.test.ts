import assert from "node:assert/strict";
import { test } from "node:test";
import {
  extendMark,
  isAccidentalMark,
  moveMark,
  pathOf,
  startMark,
} from "../../ui/src/picture_marks.ts";

const PIC = { width: 1000, height: 500 };

test("test_a_mark_is_drawn_moved_and_a_click_with_a_pen_is_none", () => {
  const box = extendMark(startMark("rect", { x: 0.1, y: 0.2 }), { x: 0.3, y: 0.6 });
  assert.equal(pathOf(box, PIC), "M100,100H300V300H100Z");
  assert.equal(pathOf(moveMark(box, 0.1, -0.1), PIC), "M200,50H400V250H200Z");
  assert.equal(
    pathOf(extendMark(startMark("oval", { x: 0.3, y: 0.6 }), { x: 0.1, y: 0.2 }), PIC),
    "M100,200A100,100 0 1 0 300,200A100,100 0 1 0 100,200Z",
  );
  const line = [0.2, 0.3].reduce(
    (m, x) => extendMark(m, { x, y: 0.5 }),
    startMark("pen", { x: 0.1, y: 0.5 }),
  );
  assert.equal(pathOf(line, PIC), "M100,250L200,250L300,250", "drawn from right to left too");
  assert.match(
    pathOf(extendMark(startMark("arrow", { x: 0, y: 0 }), { x: 1, y: 0 }), PIC),
    /^M0,0L1000,0M/,
  );
  assert.deepEqual(
    (["rect", "arrow", "pen", "text"] as const).map((pen) =>
      isAccidentalMark(startMark(pen, { x: 0.5, y: 0.5 }), PIC),
    ),
    [true, true, true, false],
  );
  assert.equal(isAccidentalMark(box, PIC), false);
});
