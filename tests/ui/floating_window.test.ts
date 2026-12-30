import assert from "node:assert/strict";
import { test } from "node:test";
import {
  centred,
  fitBox,
  readBox,
  savedBox,
  sideWidth,
  TASK_LIST_WIDTH,
} from "../../ui/src/floating_window.ts";

test("test_a_window_stays_whole_in_the_page_under_the_bar_and_a_broken_save_is_none", () => {
  const page = { width: 1000, height: 700 };
  const box = { x: 100, y: 100, width: 400, height: 300 };
  assert.deepEqual(fitBox(box, page), box);
  assert.deepEqual(fitBox({ ...box, x: -50, y: 0 }, page), { ...box, x: 8, y: 52 });
  assert.deepEqual(fitBox({ ...box, x: 5000, y: 5000 }, page), { ...box, x: 592, y: 392 });
  assert.deepEqual(fitBox({ x: 0, y: 0, width: 4000, height: 4000 }, page), {
    x: 8,
    y: 52,
    width: 984,
    height: 640,
  });
  assert.deepEqual(centred({ width: 600, height: 448 }, page), {
    x: 200,
    y: 152,
    width: 600,
    height: 448,
  });
  assert.equal(savedBox(box), '{"x":100,"y":100,"w":400,"h":300}');
  assert.deepEqual(readBox(savedBox(box)), box);
  for (const raw of [null, "", "{", "3", "[]", '{"x":1}', '{"x":1,"y":1,"w":0,"h":5}', "null"])
    assert.equal(readBox(raw), null, String(raw));
  assert.deepEqual([100, 400.4, 9000, Number.NaN].map(sideWidth), [
    TASK_LIST_WIDTH.least,
    400,
    TASK_LIST_WIDTH.most,
    TASK_LIST_WIDTH.start,
  ]);
});
