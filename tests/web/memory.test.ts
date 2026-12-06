import assert from "node:assert/strict";
import test from "node:test";
import { about, lineDiff } from "../../web/src/memory.ts";

test("test_a_memory_file_is_about_its_frontmatter_description", () => {
  assert.equal(about("---\nname: x\ndescription: how we ship\n---\n# Title\nbody"), "how we ship");
});

test("test_a_file_without_a_description_is_about_its_first_line_minus_the_heading_marks", () => {
  assert.equal(about("---\nname: x\n---\n\n## Release notes\nbody"), "Release notes");
  assert.equal(about("\n\nplain first line\nsecond"), "plain first line");
  assert.equal(about(""), "");
});

test("test_a_line_diff_keeps_the_changed_lines_in_order_and_drops_the_common_ones", () => {
  assert.deepEqual(lineDiff("a\nb\nc", "a\nB\nc\nd"), [
    { sign: "-", text: "b" },
    { sign: "+", text: "B" },
    { sign: "+", text: "d" },
  ]);
  assert.deepEqual(lineDiff("same", "same"), []);
});

test("test_a_line_diff_of_a_note_that_was_not_there_is_all_added_or_all_removed", () => {
  assert.deepEqual(lineDiff(null, "x\ny"), [
    { sign: "+", text: "x" },
    { sign: "+", text: "y" },
  ]);
  assert.deepEqual(lineDiff("x", null), [{ sign: "-", text: "x" }]);
});
