import assert from "node:assert/strict";
import { test } from "node:test";
import {
  type Inline,
  inlineText,
  type MarkdownBlock,
  parseMarkdown,
} from "../../ui/src/markdown.ts";
import { withPages } from "../../ui/src/pdf_citations.ts";

type Mention = { clicked: string; page: number; near: string | undefined };

function mentionsIn(nodes: Inline[]): Mention[] {
  return nodes.flatMap((node): Mention[] => {
    if (node.type === "page") return [{ clicked: node.text, page: node.page, near: node.near[0] }];
    return "children" in node ? mentionsIn(node.children) : [];
  });
}

function mentionsOfBlock(block: MarkdownBlock): Mention[] {
  if (block.type === "p" || block.type === "heading") return mentionsIn(block.children);
  if (block.type === "quote") return block.blocks.flatMap(mentionsOfBlock);
  if (block.type === "table") return block.rows.flat().flatMap(mentionsIn);
  if (block.type !== "list") return [];
  return block.items.flatMap((item) => [
    ...mentionsIn(item.children),
    ...item.blocks.flatMap(mentionsOfBlock),
  ]);
}

const pages = (markdown: string, last = 15): [string, number, string | undefined][] =>
  withPages(parseMarkdown(markdown), last)
    .flatMap(mentionsOfBlock)
    .map(({ clicked, page, near }) => [clicked, page, near]);
const named = (markdown: string): [string, number][] =>
  pages(markdown).map(([clicked, page]) => [clicked, page]);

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
  const text = "So **page 5**, then pages 6 and 7 end.";
  const [paragraph] = withPages(parseMarkdown(text), 15);
  assert.equal(
    paragraph.type === "p" && inlineText(paragraph.children),
    "So page 5, then pages 6 and 7 end.",
    "the words stay as they were",
  );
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
  assert.equal(pages('A "quote".\n\nThen page 4.')[0][2], undefined, "another paragraph's");
});
