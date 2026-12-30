// The pages of a PDF that an answer names ("page 5", "pages 4 and 5", "trang 5"), found in its Markdown tree, each with the
// words quoted near it: pure, node checks it (tests/ui/pdf_citations.test.ts).
import { type MarkdownBlock, type Inline, inlineText } from "./markdown.ts";

const NUMBER = /\d{1,4}(?![\p{L}\d]|[.,]\d)/u.source;
/** One page, or for a word that says there are more, a list. A page "of other.pdf" is not one of this PDF. */
const NAMED = new RegExp(
  `(?<![\\p{L}\\p{N}])(?:(?:page|p\\.)\\s?${NUMBER}` +
    `|(?:pages|pp\\.)\\s?${NUMBER}(?:\\s*(?:,|-|–|&|and|to)\\s*(?:and\\s+)?${NUMBER})*` +
    `|trang\\s?(?:số\\s)?${NUMBER}(?:\\s*(?:-|–|và|đến)\\s*(?:trang\\s)?${NUMBER})*)` +
    '(?!\\s+(?:of|in|của|trong)\\s+[`"]?\\S+\\.pdf)',
  "giu",
);
const QUOTED = /"([^"\n]{3,400})"|“([^”\n]{3,400})”|«([^»\n]{3,400})»/g;

/** The words quoted in a paragraph, the nearest to `from`–`to` first. */
function quotesNear(all: string, from: number, to: number): string[] {
  return [...all.matchAll(QUOTED)]
    .map((m) => {
      const end = m.index + m[0].length;
      return { said: m[1] ?? m[2] ?? m[3], far: m.index >= to ? m.index - to : from - end + 0.5 };
    })
    .toSorted((a, b) => a.far - b.far)
    .slice(0, 4)
    .map((q) => q.said);
}

/** The words of one paragraph with the pages they name as nodes of their own. `last`: how many pages the PDF has. */
function inWords(nodes: Inline[], last: number): Inline[] {
  const all = inlineText(nodes);
  let at = 0;
  const walk = (ns: Inline[]): Inline[] =>
    ns.flatMap((n): Inline[] => {
      const from = at;
      if (n.t === "strong" || n.t === "em" || n.t === "del") return [{ ...n, c: walk(n.c) }];
      at += inlineText([n]).length;
      if (n.t !== "text") return [n];
      const out: Inline[] = [];
      let done = 0;
      for (const m of n.v.matchAll(NAMED)) {
        const near = quotesNear(all, from + m.index, from + m.index + m[0].length);
        // the first number takes the word before it along; each other one stands alone
        let start = m.index;
        for (const d of m[0].matchAll(/\d+/g)) {
          const [number, end] = [Number(d[0]), m.index + d.index + d[0].length];
          if (start !== m.index) start = m.index + d.index;
          if (number >= 1 && number <= last) {
            if (start > done) out.push({ t: "text", v: n.v.slice(done, start) });
            out.push({ t: "page", page: number, near, v: n.v.slice(start, end) });
            done = end;
          }
          start = end;
        }
      }
      if (done < n.v.length) out.push({ t: "text", v: n.v.slice(done) });
      return out;
    });
  return walk(nodes);
}

/** The blocks of an answer with the pages they name as nodes of their own; code and links stay as they are. */
export function withPages(blocks: MarkdownBlock[], last: number): MarkdownBlock[] {
  return blocks.map((b): MarkdownBlock => {
    if (b.t === "p" || b.t === "heading") return { ...b, c: inWords(b.c, last) };
    if (b.t === "quote") return { ...b, blocks: withPages(b.blocks, last) };
    if (b.t === "list") {
      const items = b.items.map((i) => ({
        ...i,
        c: inWords(i.c, last),
        blocks: withPages(i.blocks, last),
      }));
      return { ...b, items };
    }
    if (b.t === "table")
      return {
        ...b,
        head: b.head.map((c) => inWords(c, last)),
        rows: b.rows.map((r) => r.map((c) => inWords(c, last))),
      };
    return b;
  });
}
