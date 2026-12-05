import assert from "node:assert/strict";
import test from "node:test";
import { about } from "../../web/src/memory.ts";

test("test_a_memory_file_is_about_its_frontmatter_description", () => {
  assert.equal(about("---\nname: x\ndescription: how we ship\n---\n# Title\nbody"), "how we ship");
});

test("test_a_file_without_a_description_is_about_its_first_line_minus_the_heading_marks", () => {
  assert.equal(about("---\nname: x\n---\n\n## Release notes\nbody"), "Release notes");
  assert.equal(about("\n\nplain first line\nsecond"), "plain first line");
  assert.equal(about(""), "");
});
