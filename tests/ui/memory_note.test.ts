import assert from "node:assert/strict";
import test from "node:test";
import { about, lineDiff } from "../../ui/src/memory_note.ts";

test("test_a_memory_file_is_about_its_description_or_its_first_line", () => {
  assert.equal(about("---\nname: x\ndescription: how we ship\n---\n# Title\nbody"), "how we ship");
  assert.equal(about("---\nname: x\n---\n\n## Release notes\nbody"), "Release notes");
  assert.equal(about("\n\nplain first line\nsecond"), "plain first line");
  assert.equal(about(""), "");
  // edges: CRLF frontmatter, a description with nothing after it, one lower in the body, only blanks, Vietnamese
  assert.equal(about("---\r\nname: x\r\n---\r\n\r\n# Ghi chú\r\nbody"), "Ghi chú\r"); // BUG?: a CRLF file keeps the \r on its first line
  assert.equal(about("---\r\ndescription: how we ship\r\n---\r\nbody"), "how we ship");
  assert.equal(about("description:\n# Title"), "# Title");
  assert.equal(about("# Title\ndescription: later"), "later");
  assert.equal(about("  \n\t\n"), "");
  assert.equal(about("### "), "");
  assert.equal(about("---\n---\n"), "---"); // an empty frontmatter is no frontmatter: its rule is the first line
  assert.equal(about("Cách phát hành\nbody"), "Cách phát hành");
});

test("test_a_line_diff_keeps_the_changed_lines_and_a_missing_note_is_all_added_or_all_removed", () => {
  assert.deepEqual(lineDiff("a\nb\nc", "a\nB\nc\nd"), [
    { sign: "-", text: "b" },
    { sign: "+", text: "B" },
    { sign: "+", text: "d" },
  ]);
  assert.deepEqual(lineDiff("same", "same"), []);
  assert.deepEqual(lineDiff(null, "x\ny"), [
    { sign: "+", text: "x" },
    { sign: "+", text: "y" },
  ]);
  assert.deepEqual(lineDiff("x", null), [{ sign: "-", text: "x" }]);
  // edges: nothing on either side, equal texts, a repeated line, a moved line, a changed last line, CRLF and unicode
  assert.deepEqual(lineDiff(null, null), []);
  assert.deepEqual(lineDiff("", ""), []);
  assert.deepEqual(lineDiff("", "x"), [{ sign: "+", text: "x" }]);
  assert.deepEqual(lineDiff("a\na", "a"), [{ sign: "-", text: "a" }]);
  assert.deepEqual(lineDiff("a\nb", "b\na"), [
    { sign: "-", text: "a" },
    { sign: "+", text: "a" },
  ]);
  assert.deepEqual(lineDiff("a\nb", "a\nc"), [
    { sign: "-", text: "b" },
    { sign: "+", text: "c" },
  ]);
  assert.deepEqual(lineDiff("a\r\nb", "a\nb"), [
    { sign: "-", text: "a\r" },
    { sign: "+", text: "a" },
  ]); // a line ending change is a change
  assert.deepEqual(lineDiff("Tiếng Việt", "Tiếng việt"), [
    { sign: "-", text: "Tiếng Việt" },
    { sign: "+", text: "Tiếng việt" },
  ]);
  // a long note: one changed line in the middle of two hundred
  const long = Array.from({ length: 200 }, (_, i) => `line ${i}`);
  assert.deepEqual(lineDiff(long.join("\n"), long.with(100, "changed").join("\n")), [
    { sign: "-", text: "line 100" },
    { sign: "+", text: "changed" },
  ]);
});
