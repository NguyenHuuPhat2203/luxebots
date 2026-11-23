import assert from "node:assert/strict";
import { test } from "node:test";
import {
  atWord,
  checkImage,
  keepClosed,
  MAX_IMAGE_BYTES,
  replaceAt,
  stepHistory,
} from "../web/src/compose.ts";

test("test_history_walks_back_to_older_and_forward_to_the_empty_input", () => {
  const h = ["one", "two", "three"];
  let s = stepHistory(h, h.length, -1);
  assert.deepEqual(s, { at: 2, text: "three" });
  s = stepHistory(h, s?.at ?? -1, -1);
  assert.deepEqual(s, { at: 1, text: "two" });
  assert.deepEqual(stepHistory(h, 0, -1), null); // oldest: nowhere to go
  assert.deepEqual(stepHistory(h, 2, 1), { at: 3, text: "" }); // back to the empty input
  assert.equal(stepHistory(h, 3, 1), null);
  assert.equal(stepHistory([], 0, -1), null);
});

test("test_at_word_is_read_around_the_caret_and_needs_a_word_start", () => {
  assert.deepEqual(atWord("see @src/ap", 11), { start: 4, end: 11, query: "src/ap" });
  assert.deepEqual(atWord("@", 1), { start: 0, end: 1, query: "" });
  assert.deepEqual(atWord("fix @src/app.ts now", 8), { start: 4, end: 15, query: "src" }); // caret inside the word
  assert.equal(atWord("mail me@home", 12), null); // not at a word start
  assert.equal(atWord("see @src now", 12), null); // caret past the word
  assert.deepEqual(atWord("a\n@b", 4), { start: 2, end: 4, query: "b" });
});

test("test_replace_at_puts_the_path_and_a_space_and_keeps_the_rest", () => {
  const t = "fix @sr now";
  const w = atWord(t, 7) ?? assert.fail("no @word");
  assert.deepEqual(replaceAt(t, w, "src/a.ts"), { text: "fix src/a.ts  now", caret: 13 });
  const end = "see @x";
  const w2 = atWord(end, 6) ?? assert.fail("no @word");
  assert.deepEqual(replaceAt(end, w2, "x.ts"), { text: "see x.ts ", caret: 9 });
});

test("test_image_checks_count_type_and_size", () => {
  const png = { name: "a.png", type: "image/png", size: 10 };
  assert.equal(checkImage(png, 0), null);
  assert.equal(checkImage(png, 3), null);
  assert.match(checkImage(png, 4) ?? "", /Only 4 images/);
  assert.match(checkImage({ ...png, type: "image/svg+xml" }, 0) ?? "", /not a png/);
  assert.equal(checkImage({ ...png, size: MAX_IMAGE_BYTES }, 0), null);
  assert.match(checkImage({ ...png, size: MAX_IMAGE_BYTES + 1 }, 0) ?? "", /larger than 5 MB/);
});

test("test_esc_on_the_at_list_closes_only_that_word", () => {
  assert.equal(keepClosed(4, 4), 4); // same @word: stays closed
  assert.equal(keepClosed(4, 9), null); // another @ opens again
  assert.equal(keepClosed(4, null), null); // text cleared or caret left
  assert.equal(keepClosed(null, 4), null);
});
