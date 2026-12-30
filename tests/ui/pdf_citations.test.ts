import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type Inline,
  inlineText,
  type MarkdownBlock,
  parseMarkdown,
} from "../../ui/src/markdown.ts";
import { withPages } from "../../ui/src/pdf_citations.ts";

/** The pages a text names, as [what is clicked, page, the words quoted nearest]. */
function pages(md: string, last = 15): [string, number, string | undefined][] {
  const of = (ns: Inline[]): [string, number, string | undefined][] =>
    ns.flatMap((n) =>
      n.t === "page"
        ? [[n.v, n.page, n.near[0]] as [string, number, string | undefined]]
        : "c" in n
          ? of(n.c)
          : [],
    );
  const inBlocks = (bs: MarkdownBlock[]): [string, number, string | undefined][] =>
    bs.flatMap((b) =>
      b.t === "p" || b.t === "heading"
        ? of(b.c)
        : b.t === "list"
          ? b.items.flatMap((i) => [...of(i.c), ...inBlocks(i.blocks)])
          : b.t === "quote"
            ? inBlocks(b.blocks)
            : b.t === "table"
              ? b.rows.flat().flatMap(of)
              : [],
    );
  return inBlocks(withPages(parseMarkdown(md), last));
}
const named = (md: string) => pages(md).map(([v, n]) => [v, n]);

test("test_the_pages_an_answer_names_can_be_clicked_whatever_way_they_are_written", () => {
  assert.deepEqual(named("See page 5, section 3.2, and Page 7."), [
    ["page 5", 5],
    ["Page 7", 7],
  ]);
  assert.deepEqual(named("On pages 4, 5 and 6-8 (pp. 2–3; p. 9)."), [
    ["pages 4", 4],
    ["5", 5],
    ["6", 6],
    ["8", 8],
    ["pp. 2", 2],
    ["3", 3],
    ["p. 9", 9],
  ]);
  assert.deepEqual(named("Theo trang 5 và 6, 3 đầu; **Trang 7**"), [
    ["trang 5", 5],
    ["6", 6],
    ["Trang 7", 7],
  ]);
  assert.deepEqual(
    named("- one (page 2)\n  - two (page 3)\n\n> page 4\n\n| a |\n|---|\n| page 5 |"),
    [
      ["page 2", 2],
      ["page 3", 3],
      ["page 4", 4],
      ["page 5", 5],
    ],
  );
  // no page, no page of this PDF, or not the answer's own words
  for (const other of [
    "homepage 5",
    "page 16",
    "page 0",
    "page 3.5",
    "page 5 of bert.pdf",
    "`page 5`",
    "[page 5](https://a.example)",
  ])
    assert.deepEqual(named(other), [], other);
  // the words stay as they were
  const text = "So **page 5**, then pages 6 and 7 end.";
  const [p] = withPages(parseMarkdown(text), 15);
  assert.equal(p.t === "p" && inlineText(p.c), "So page 5, then pages 6 and 7 end.");
});

test("test_a_page_leads_to_the_words_quoted_nearest_to_it", () => {
  assert.deepEqual(
    pages('It masks: page 3, "prevent positions", and **page 5**: "we need to prevent" it.').map(
      (c) => c.slice(1),
    ),
    [
      [3, "prevent positions"],
      [5, "we need to prevent"],
    ],
  );
  assert.deepEqual(
    pages("“the first” (page 1) and “the second” (trang 2)").map((c) => c.slice(1)),
    [
      [1, "the first"],
      [2, "the second"],
    ],
  );
  assert.equal(pages('A "quote".\n\nThen page 4.')[0][2], undefined); // another paragraph's
});
