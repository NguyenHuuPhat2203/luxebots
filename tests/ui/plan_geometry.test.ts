import assert from "node:assert/strict";
import { test } from "node:test";
import {
  arrowCurve,
  BOX_HEIGHT_PX,
  BOX_WIDTH_PX,
  canvasSize,
  cornerOf,
  turnPath,
} from "../../ui/src/plan_geometry.ts";

test("test_the_canvas_holds_the_last_box", () => {
  const corner = cornerOf({ column: 2, row: 3 });
  const size = canvasSize({ columns: 3, rows: 4 });
  assert.ok(size.width > corner.x + BOX_WIDTH_PX);
  assert.ok(size.height > corner.y + BOX_HEIGHT_PX);
});

test("test_an_arrow_that_skips_a_column_runs_below_the_box_between", () => {
  const between = cornerOf({ column: 1, row: 0 });
  const { path, middle } = arrowCurve({ from: { column: 0, row: 0 }, to: { column: 2, row: 0 } });
  const channel = Number(/ (\d+) H/.exec(path)?.[1]);
  assert.ok(channel > between.y + BOX_HEIGHT_PX);
  assert.ok(middle.x > between.x + BOX_WIDTH_PX);
  assert.ok(middle.x < cornerOf({ column: 2, row: 0 }).x);
});

test("test_a_turn_line_is_the_same_whichever_task_comes_first", () => {
  const left = { column: 0, row: 1 };
  const right = { column: 1, row: 0 };
  assert.equal(turnPath({ from: right, to: left }), turnPath({ from: left, to: right }));
});
