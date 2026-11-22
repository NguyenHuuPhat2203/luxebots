import assert from "node:assert/strict";
import { test } from "node:test";
import { pieces } from "../src/compat.ts";
import { html } from "../src/telegram.ts";

test("test_html_tags_only_whole_pairs_and_pieces_cut_at_line_ends", () => {
  assert.equal(html("**b** *i* `x<y` a_b_c"), "<b>b</b> <i>i</i> <code>x&lt;y</code> a_b_c");
  assert.equal(html("see src/__init__.py, _done_"), "see src/__init__.py, <i>done</i>");
  assert.equal(html("```py\nif a < b: **x**\n```"), "<pre>if a &lt; b: **x**\n</pre>");
  assert.equal(html("half **open and `code"), "half **open and `code"); // a draft cut mid-way
  const text = "line\n".repeat(1000);
  const parts = pieces(text, 300);
  assert.ok(parts.join("") === text && parts.every((x) => x.length <= 300 && x.endsWith("\n")));
});
