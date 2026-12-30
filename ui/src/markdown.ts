// A small pure Markdown reader for the agents' prose: text in, a tree out; Markdown.tsx draws the tree as React
// elements (never innerHTML). It reads what chat answers use: headings, paragraphs, **bold**, *italic*, ~~strike~~,
// `code`, links, bare URLs, nested lists with task boxes, quotes, fenced code, GFM tables and rules. Raw HTML is text.

export type Inline =
  | { t: "text"; v: string }
  | { t: "code"; v: string }
  | { t: "strong" | "em" | "del"; c: Inline[] }
  | { t: "link"; href: string; c: Inline[] }
  | { t: "image"; src: string; alt: string }
  /** a page of the PDF asked about, put in by `cites.ts`; `near`: the words quoted near it */
  | { t: "page"; page: number; near: string[]; v: string };

export type Align = "left" | "center" | "right" | null;
export type ListItem = { check: boolean | null; c: Inline[]; blocks: MarkdownBlock[] };
export type MarkdownBlock =
  | { t: "heading"; level: number; c: Inline[] }
  | { t: "p"; c: Inline[] }
  | { t: "list"; ordered: boolean; start: number; items: ListItem[] }
  | { t: "quote"; blocks: MarkdownBlock[] }
  | { t: "code"; lang: string; v: string }
  | { t: "table"; align: Align[]; head: Inline[][]; rows: Inline[][][] }
  | { t: "hr" };

const FENCE = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/;
const HR = /^ {0,3}([-*_])( *\1){2,} *$/;
const HEADING = /^ {0,3}(#{1,6})(?:\s+(.*?))?(?:\s+#+)?\s*$/;
const ITEM = /^( *)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const DELIM_ROW = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
export const SAFE_HREF = /^(https?:|mailto:)/i;
/** What a link's or a picture's label is followed by: `(address "title")`. */
const TARGET = /^\(\s*<?((?:[^\s()<>]|\([^\s()]*\))*)>?(?:\s+"[^"]*")?\s*\)/;
const indentOf = (l: string) => l.length - l.trimStart().length;

/** The blocks of a Markdown text (CRLF welcome). */
export function parseMarkdown(md: string): MarkdownBlock[] {
  return blocks(md.replace(/\r\n?/g, "\n").split("\n"));
}

const isTableStart = (lines: string[], i: number) =>
  lines[i].includes("|") &&
  i + 1 < lines.length &&
  lines[i + 1].includes("-") &&
  DELIM_ROW.test(lines[i + 1]) &&
  cells(lines[i + 1]).length === cells(lines[i]).length;

/** Does this line begin a block of its own (so a paragraph ends before it)? */
const startsBlock = (lines: string[], i: number) =>
  FENCE.test(lines[i]) ||
  HR.test(lines[i]) ||
  HEADING.test(lines[i]) ||
  /^ {0,3}>/.test(lines[i]) ||
  ITEM.test(lines[i]) ||
  isTableStart(lines, i);

function blocks(lines: string[]): MarkdownBlock[] {
  const out: MarkdownBlock[] = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) {
      i++;
      continue;
    }
    const fence = FENCE.exec(line);
    if (fence) {
      const mark = fence[1];
      const body: string[] = [];
      i++;
      while (i < lines.length && !closes(lines[i], mark)) body.push(lines[i++]);
      i++; // the closing fence (an unclosed one runs to the end)
      out.push({ t: "code", lang: fence[2], v: body.join("\n") });
      continue;
    }
    if (HR.test(line)) {
      out.push({ t: "hr" });
      i++;
      continue;
    }
    const head = HEADING.exec(line);
    if (head) {
      out.push({ t: "heading", level: head[1].length, c: inline(head[2] ?? "") });
      i++;
      continue;
    }
    if (/^ {0,3}>/.test(line)) {
      const body: string[] = [];
      while (i < lines.length && /^ {0,3}>/.test(lines[i]))
        body.push(lines[i++].replace(/^ {0,3}> ?/, ""));
      out.push({ t: "quote", blocks: blocks(body) });
      continue;
    }
    if (isTableStart(lines, i)) {
      const align = cells(lines[i + 1]).map(alignOf);
      const head = cells(lines[i]).map(inline);
      const rows: Inline[][][] = [];
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes("|")) {
        const row = cells(lines[i++]);
        rows.push(align.map((_, k) => inline(row[k] ?? "")));
      }
      out.push({ t: "table", align, head, rows });
      continue;
    }
    if (ITEM.test(line)) {
      i = list(lines, i, out);
      continue;
    }
    const para = [line];
    i++;
    while (i < lines.length && lines[i].trim() && !startsBlock(lines, i)) para.push(lines[i++]);
    out.push({ t: "p", c: inline(para.map((l) => l.trim()).join("\n")) });
  }
  return out;
}

const closes = (line: string, mark: string) => {
  const t = line.trim();
  return t.length >= mark.length && t === mark[0].repeat(t.length) && /^ {0,3}\S/.test(line);
};

/** One list starting at `lines[i]`; pushes it to `out` and returns the index after it. */
function list(lines: string[], from: number, out: MarkdownBlock[]): number {
  const first = ITEM.exec(lines[from]) as RegExpExecArray;
  const ind = first[1].length;
  const ordered = /\d/.test(first[2]);
  const items: ListItem[] = [];
  let i = from;
  while (i < lines.length) {
    const m = ITEM.exec(lines[i]);
    if (!m || m[1].length !== ind || /\d/.test(m[2]) !== ordered) break;
    const body = [m[3]];
    i++;
    // what belongs to the item: lines indented deeper, also past blank lines when an indented line follows
    for (;;) {
      let j = i;
      while (j < lines.length && !lines[j].trim()) j++;
      if (j >= lines.length || indentOf(lines[j]) <= ind) break;
      while (i < j) body.push(lines[i++]);
      body.push(lines[i++]);
    }
    const dedent = Math.min(
      ...body
        .slice(1)
        .filter((l) => l.trim())
        .map(indentOf),
      Infinity,
    );
    const rest = body.slice(1).map((l) => (l.trim() ? l.slice(dedent) : ""));
    const task = /^\[( |x|X)\]\s+(.*)$/.exec(body[0]);
    const inner = blocks([task ? task[2] : body[0], ...rest]);
    // the item's own first paragraph is its text; what follows (nested lists, code) stays blocks
    const top = inner[0];
    const lead = top?.t === "p" ? top.c : [];
    if (top?.t === "p") inner.shift();
    items.push({ check: task ? task[1] !== " " : null, c: lead, blocks: inner });
    // a blank line between items belongs to the list; anything else ends it
    let j = i;
    while (j < lines.length && !lines[j].trim()) j++;
    const next = j < lines.length ? ITEM.exec(lines[j]) : null;
    if (next && next[1].length === ind && /\d/.test(next[2]) === ordered) i = j;
  }
  out.push({ t: "list", ordered, start: ordered ? Number.parseInt(first[2], 10) : 1, items });
  return i;
}

/** The cells of a table row: split on the pipes that are not escaped, without the edge pipes. */
function cells(line: string): string[] {
  let t = line.trim();
  if (t.startsWith("|")) t = t.slice(1);
  if (t.endsWith("|") && !t.endsWith("\\|")) t = t.slice(0, -1);
  return t.split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, "|"));
}

function alignOf(c: string): Align {
  const l = c.startsWith(":");
  const r = c.endsWith(":");
  return l && r ? "center" : r ? "right" : l ? "left" : null;
}

// ---- inline ----

const PUNCT = /[!-/:-@[-`{-~]/;
const isWord = (c: string | undefined) => c !== undefined && /[\p{L}\p{N}]/u.test(c);
const isSpace = (c: string | undefined) => c === undefined || /\s/.test(c);

/** Where the code span that opens at `i` closes (a backtick run of the same length), or -1. */
function codeEnd(s: string, i: number, n: number): number {
  for (let j = s.indexOf("`", i + n); j !== -1; ) {
    let k = j;
    while (s[k] === "`") k++;
    if (k - j === n) return j;
    j = s.indexOf("`", k);
  }
  return -1;
}

/** The closing `delim` of an emphasis opened before `from`: skips code spans, escapes and longer runs. */
function closeOf(s: string, from: number, delim: string): number {
  const ch = delim[0];
  for (let j = from; j < s.length; j++) {
    if (s[j] === "\\") j++;
    else if (s[j] === "`") {
      let n = 1;
      while (s[j + n] === "`") n++;
      const end = codeEnd(s, j, n);
      j = end === -1 ? j + n - 1 : end + n - 1;
    } else if (s[j] === ch) {
      let n = 1;
      while (s[j + n] === ch) n++;
      const ok =
        n === delim.length && j > from && !isSpace(s[j - 1]) && (ch !== "_" || !isWord(s[j + n]));
      if (ok) return j;
      j += n - 1;
    }
  }
  return -1;
}

/** The `]` that closes the `[` at `i`, or -1. */
function bracketEnd(s: string, i: number): number {
  for (let depth = 0, j = i; j < s.length; j++) {
    if (s[j] === "\\") j++;
    else if (s[j] === "[") depth++;
    else if (s[j] === "]" && --depth === 0) return j;
  }
  return -1;
}

/** The inline nodes of a line of text. */
export function inline(s: string): Inline[] {
  const out: Inline[] = [];
  let buf = "";
  const flush = () => {
    if (buf) out.push({ t: "text", v: buf });
    buf = "";
  };
  for (let i = 0; i < s.length; ) {
    const c = s[i];
    if (c === "\\" && i + 1 < s.length && PUNCT.test(s[i + 1])) {
      buf += s[i + 1];
      i += 2;
    } else if (c === "`") {
      let n = 1;
      while (s[i + n] === "`") n++;
      const end = codeEnd(s, i, n);
      if (end === -1) {
        buf += "`".repeat(n);
        i += n;
        continue;
      }
      let v = s.slice(i + n, end);
      if (v.length > 2 && v.startsWith(" ") && v.endsWith(" ")) v = v.slice(1, -1);
      flush();
      out.push({ t: "code", v });
      i = end + n;
    } else if (c === "!" && s[i + 1] === "[") {
      const close = bracketEnd(s, i + 1);
      const m = close === -1 ? null : TARGET.exec(s.slice(close + 1));
      if (close === -1 || !m) {
        buf += c;
        i++;
        continue;
      }
      flush();
      out.push({ t: "image", src: m[1], alt: inlineText(inline(s.slice(i + 2, close))) });
      i = close + 1 + m[0].length;
    } else if (c === "[") {
      const close = bracketEnd(s, i);
      const m = close === -1 ? null : TARGET.exec(s.slice(close + 1));
      if (close === -1 || !m) {
        buf += c;
        i++;
        continue;
      }
      flush();
      const c2 = inline(s.slice(i + 1, close));
      // a link nobody should follow (javascript:, data:, a relative path) is just its label
      if (SAFE_HREF.test(m[1])) out.push({ t: "link", href: m[1], c: c2 });
      else out.push(...c2);
      i = close + 1 + m[0].length;
    } else if (c === "<" && /^<https?:\/\/[^\s<>]+>/i.test(s.slice(i))) {
      const url = (/^<([^>]+)>/.exec(s.slice(i)) as RegExpExecArray)[1];
      flush();
      out.push({ t: "link", href: url, c: [{ t: "text", v: url }] });
      i += url.length + 2;
    } else if (
      (c === "h" || c === "H") &&
      /^https?:\/\//i.test(s.slice(i, i + 8)) &&
      !isWord(s[i - 1])
    ) {
      let url = /^\S+/.exec(s.slice(i))?.[0] as string;
      url = url.replace(/[<>*_~]+$|[.,;:!?'"]+$/g, "");
      for (; url.endsWith(")") && occurrences(url, ")") > occurrences(url, "("); )
        url = url.slice(0, -1);
      flush();
      out.push({ t: "link", href: url, c: [{ t: "text", v: url }] });
      i += url.length;
    } else if (c === "*" || c === "_" || c === "~") {
      let n = 1;
      while (s[i + n] === c) n++;
      const delim = c === "~" ? (n >= 2 ? "~~" : "") : c.repeat(Math.min(n, 3));
      const start = i + delim.length;
      const end = delim ? closeOf(s, start, delim) : -1;
      const opens = !isSpace(s[start]) && (c !== "_" || !isWord(s[i - 1]));
      if (!delim || !opens || end === -1) {
        buf += c.repeat(n);
        i += n;
        continue;
      }
      flush();
      const kids = inline(s.slice(start, end));
      if (delim === "***") out.push({ t: "strong", c: [{ t: "em", c: kids }] });
      else out.push({ t: delim === "~~" ? "del" : delim.length === 2 ? "strong" : "em", c: kids });
      i = end + delim.length;
    } else {
      buf += c;
      i++;
    }
  }
  flush();
  return out;
}

const occurrences = (s: string, ch: string) => s.split(ch).length - 1;

/** The words of inline nodes, without a link's label. */
export const inlineText = (nodes: Inline[]): string =>
  nodes
    .map((n) =>
      n.t === "text" || n.t === "code" || n.t === "page"
        ? n.v
        : n.t === "image"
          ? n.alt
          : n.t === "link"
            ? ""
            : inlineText(n.c),
    )
    .join("");

/**
 * Where a link goes, when its words do not say: the host of `href` unless the label names it (a
 * bare address does, being its own label), so `[github.com/acme](https://evil.example)` shows
 * `evil.example` after it and `[the PR](https://github.com/acme/pull/1)` shows `github.com`.
 * A label counts as naming a host only as a whole name (`notgithub.com` and
 * `github.com.evil.example` do not name `github.com`). A `mailto:` has no host: nothing.
 */
export function linkHost(href: string, label: Inline[]): string | null {
  let host: string;
  try {
    const url = new URL(href);
    if (!/^https?:$/.test(url.protocol)) return null;
    host = url.hostname.replace(/\.$/, "").toLowerCase();
  } catch {
    return null;
  }
  const names = new RegExp(`(?<![\\w-])${host.replace(/[.[\]]/g, "\\$&")}(?![\\w-]|\\.\\w)`);
  return names.test(inlineText(label).toLowerCase()) ? null : host;
}
