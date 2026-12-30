import { type Inline, inlineText, type MarkdownBlock } from "./markdown.ts";

const NUMBER: string = /\d{1,4}(?![\p{L}\d]|[.,]\d)/u.source;
const PAGE_MENTION = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:(?:page|p\\.)\\s?${NUMBER}` +
    `|(?:pages|pp\\.)\\s?${NUMBER}(?:\\s*(?:,|-|–|&|and|to)\\s*(?:and\\s+)?${NUMBER})*` +
    `|trang\\s?(?:số\\s)?${NUMBER}(?:\\s*(?:-|–|và|đến)\\s*(?:trang\\s)?${NUMBER})*)` +
    '(?!\\s+(?:of|in|của|trong)\\s+[`"]?\\S+\\.pdf)',
  "giu",
);
const QUOTED = /"([^"\n]{3,400})"|“([^”\n]{3,400})”|«([^»\n]{3,400})»/g;
const QUOTES_KEPT = 4;

type Span = { from: number; to: number };

function quotesNear(paragraph: string, { from: start, to: end }: Span): string[] {
  return [...paragraph.matchAll(QUOTED)]
    .map((match) => {
      const quoteEnd = match.index + match[0].length;
      return {
        words: match[1] ?? match[2] ?? match[3],
        distance: match.index >= end ? match.index - end : start - quoteEnd + 0.5,
      };
    })
    .toSorted((first, second) => first.distance - second.distance)
    .slice(0, QUOTES_KEPT)
    .map((quote) => quote.words);
}

type Paragraph = { text: string; pageCount: number };

function splitAtPages(text: string, offset: number, paragraph: Paragraph): Inline[] {
  const out: Inline[] = [];
  let done = 0;
  for (const mention of text.matchAll(PAGE_MENTION)) {
    const from = offset + mention.index;
    const near = quotesNear(paragraph.text, { from, to: from + mention[0].length });
    let start = mention.index;
    for (const digits of mention[0].matchAll(/\d+/g)) {
      const page = Number(digits[0]);
      const end = mention.index + digits.index + digits[0].length;
      if (start !== mention.index) start = mention.index + digits.index;
      if (page >= 1 && page <= paragraph.pageCount) {
        if (start > done) out.push({ type: "text", text: text.slice(done, start) });
        out.push({ type: "page", page, near, text: text.slice(start, end) });
        done = end;
      }
      start = end;
    }
  }
  if (done < text.length) out.push({ type: "text", text: text.slice(done) });
  return out;
}

function inWords(nodes: Inline[], pageCount: number): Inline[] {
  const paragraph: Paragraph = { text: inlineText(nodes), pageCount };
  let offset = 0;
  const walk = (siblings: Inline[]): Inline[] =>
    siblings.flatMap((node): Inline[] => {
      const from = offset;
      if (node.type === "strong" || node.type === "em" || node.type === "del")
        return [{ ...node, children: walk(node.children) }];
      offset += inlineText([node]).length;
      return node.type === "text" ? splitAtPages(node.text, from, paragraph) : [node];
    });
  return walk(nodes);
}

export function withPages(blocks: MarkdownBlock[], last: number): MarkdownBlock[] {
  const cite = (nodes: Inline[]): Inline[] => inWords(nodes, last);
  return blocks.map((block): MarkdownBlock => {
    if (block.type === "p" || block.type === "heading")
      return { ...block, children: cite(block.children) };
    if (block.type === "quote") return { ...block, blocks: withPages(block.blocks, last) };
    if (block.type === "list") {
      const items = block.items.map((item) => ({
        ...item,
        children: cite(item.children),
        blocks: withPages(item.blocks, last),
      }));
      return { ...block, items };
    }
    if (block.type === "table")
      return {
        ...block,
        head: block.head.map(cite),
        rows: block.rows.map((row) => row.map(cite)),
      };
    return block;
  });
}
