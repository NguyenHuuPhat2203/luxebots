import { type NumberSource, numberSourceOf } from "./number_source.ts";

export type Inline =
  | { type: "text"; text: string }
  | { type: "code"; text: string }
  | { type: "strong" | "em" | "del"; children: Inline[] }
  | { type: "link"; href: string; children: Inline[] }
  | { type: "source"; source: NumberSource; text: string }
  | { type: "image"; src: string; alt: string }
  | { type: "page"; page: number; near: string[]; text: string };

export type Align = "left" | "center" | "right" | null;
export type ListItem = { check: boolean | null; children: Inline[]; blocks: MarkdownBlock[] };
export type MarkdownBlock =
  | { type: "heading"; level: number; children: Inline[] }
  | { type: "p"; children: Inline[] }
  | { type: "list"; ordered: boolean; start: number; items: ListItem[] }
  | { type: "quote"; blocks: MarkdownBlock[] }
  | { type: "code"; lang: string; text: string }
  | { type: "table"; align: Align[]; head: Inline[][]; rows: Inline[][][] }
  | { type: "hr" };

const FENCE: RegExp = /^ {0,3}(`{3,}|~{3,})\s*([^\s`]*)[^`]*$/;
const RULE_LINE: RegExp = /^ {0,3}([-*_])( *\1){2,} *$/;
const HEADING: RegExp = /^ {0,3}(#{1,6})(?:\s+(.*?))?(?:\s+#+)?\s*$/;
const ITEM: RegExp = /^( *)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const DELIMITER_ROW: RegExp = /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/;
const QUOTE: RegExp = /^ {0,3}>/;
export const SAFE_HREF: RegExp = /^(https?:|mailto:)/i;
const TARGET: RegExp = /^\(\s*<?((?:[^\s()<>]|\([^\s()]*\))*)>?(?:\s+"([^"]*)")?\s*\)/;
const indentOf = (line: string): number => line.length - line.trimStart().length;

const MAX_CACHED_TEXTS: number = 500;
const parsed: Map<string, MarkdownBlock[]> = new Map<string, MarkdownBlock[]>();

export function parseMarkdown(markdown: string): MarkdownBlock[] {
  const known: MarkdownBlock[] | undefined = parsed.get(markdown);
  if (known) {
    parsed.delete(markdown);
    parsed.set(markdown, known);
    return known;
  }
  const tree: MarkdownBlock[] = blocksOf(markdown.replace(/\r\n?/g, "\n").split("\n"));
  parsed.set(markdown, tree);
  if (parsed.size > MAX_CACHED_TEXTS) parsed.delete(parsed.keys().next().value ?? markdown);
  return tree;
}

const isTableStart = (lines: string[], position: number): boolean =>
  lines[position].includes("|") &&
  position + 1 < lines.length &&
  lines[position + 1].includes("-") &&
  DELIMITER_ROW.test(lines[position + 1]) &&
  cellsOf(lines[position + 1]).length === cellsOf(lines[position]).length;

const startsBlock = (lines: string[], position: number): boolean =>
  [FENCE, RULE_LINE, HEADING, QUOTE, ITEM].some((pattern) => pattern.test(lines[position])) ||
  isTableStart(lines, position);

type BlockRead = { block: MarkdownBlock; next: number };
type BlockReader = (lines: string[], position: number) => BlockRead | null;

const closesFence = (line: string, mark: string): boolean => {
  const trimmed: string = line.trim();
  return (
    trimmed.length >= mark.length &&
    trimmed === mark[0].repeat(trimmed.length) &&
    /^ {0,3}\S/.test(line)
  );
};

const readFence: BlockReader = (lines: string[], position: number): BlockRead | null => {
  const fence: RegExpExecArray | null = FENCE.exec(lines[position]);
  if (!fence) return null;
  let end: number = position + 1;
  while (end < lines.length && !closesFence(lines[end], fence[1])) end++;
  const body: string = lines.slice(position + 1, end).join("\n");
  return { block: { type: "code", lang: fence[2], text: body }, next: end + 1 };
};

const readRule: BlockReader = (lines: string[], position: number): BlockRead | null =>
  RULE_LINE.test(lines[position]) ? { block: { type: "hr" }, next: position + 1 } : null;

const readHeading: BlockReader = (lines: string[], position: number): BlockRead | null => {
  const heading: RegExpExecArray | null = HEADING.exec(lines[position]);
  if (!heading) return null;
  const block: MarkdownBlock = {
    type: "heading",
    level: heading[1].length,
    children: inline(heading[2] ?? ""),
  };
  return { block, next: position + 1 };
};

const readQuote: BlockReader = (lines: string[], position: number): BlockRead | null => {
  if (!QUOTE.test(lines[position])) return null;
  const body: string[] = [];
  let next: number = position;
  while (next < lines.length && QUOTE.test(lines[next]))
    body.push(lines[next++].replace(/^ {0,3}> ?/, ""));
  return { block: { type: "quote", blocks: blocksOf(body) }, next };
};

const readTable: BlockReader = (lines: string[], position: number): BlockRead | null => {
  if (!isTableStart(lines, position)) return null;
  const align: Align[] = cellsOf(lines[position + 1]).map(alignOf);
  const head: Inline[][] = cellsOf(lines[position]).map(inline);
  const rows: Inline[][][] = [];
  let next: number = position + 2;
  while (next < lines.length && lines[next].trim() && lines[next].includes("|")) {
    const row: string[] = cellsOf(lines[next++]);
    rows.push(align.map((_, column) => inline(row[column] ?? "")));
  }
  return { block: { type: "table", align, head, rows }, next };
};

const readList: BlockReader = (lines: string[], position: number): BlockRead | null =>
  ITEM.test(lines[position]) ? listAt(lines, position) : null;

const readParagraph = (lines: string[], position: number): BlockRead => {
  const paragraph: string[] = [lines[position]];
  let next: number = position + 1;
  while (next < lines.length && lines[next].trim() && !startsBlock(lines, next))
    paragraph.push(lines[next++]);
  const text: string = paragraph.map((line) => line.trim()).join("\n");
  return { block: { type: "p", children: inline(text) }, next };
};

const BLOCK_READERS: readonly BlockReader[] = [
  readFence,
  readRule,
  readHeading,
  readQuote,
  readTable,
  readList,
];

function readBlock(lines: string[], position: number): BlockRead {
  for (const reader of BLOCK_READERS) {
    const read: BlockRead | null = reader(lines, position);
    if (read) return read;
  }
  return readParagraph(lines, position);
}

function blocksOf(lines: string[]): MarkdownBlock[] {
  const blocks: MarkdownBlock[] = [];
  let position: number = 0;
  while (position < lines.length) {
    if (!lines[position].trim()) {
      position++;
      continue;
    }
    const { block, next } = readBlock(lines, position);
    blocks.push(block);
    position = next;
  }
  return blocks;
}

type ListShape = { indent: number; ordered: boolean };

function nextFilled(lines: string[], from: number): number {
  let position: number = from;
  while (position < lines.length && !lines[position].trim()) position++;
  return position;
}

function itemMarker(line: string, { indent, ordered }: ListShape): RegExpExecArray | null {
  const marker: RegExpExecArray | null = ITEM.exec(line);
  const isSibling: boolean =
    !!marker && marker[1].length === indent && /\d/.test(marker[2]) === ordered;
  return isSibling ? marker : null;
}

type ItemBody = { body: string[]; next: number };

function itemBody(lines: string[], position: number, first: string, indent: number): ItemBody {
  const body: string[] = [first];
  let next: number = position + 1;
  for (;;) {
    const filled: number = nextFilled(lines, next);
    if (filled >= lines.length || indentOf(lines[filled]) <= indent) break;
    while (next <= filled) body.push(lines[next++]);
  }
  return { body, next };
}

function listItem(body: readonly string[]): ListItem {
  const tail: string[] = body.slice(1);
  const dedent: number = Math.min(
    ...tail.filter((line) => line.trim()).map(indentOf),
    Number.POSITIVE_INFINITY,
  );
  const rest: string[] = tail.map((line) => (line.trim() ? line.slice(dedent) : ""));
  const task: RegExpExecArray | null = /^\[( |x|X)\]\s+(.*)$/.exec(body[0]);
  const inner: MarkdownBlock[] = blocksOf([task ? task[2] : body[0], ...rest]);
  const top: MarkdownBlock | undefined = inner[0];
  const lead: Inline[] = top?.type === "p" ? top.children : [];
  if (top?.type === "p") inner.shift();
  return { check: task ? task[1] !== " " : null, children: lead, blocks: inner };
}

function listAt(lines: string[], from: number): BlockRead {
  const first: RegExpExecArray = ITEM.exec(lines[from]) as RegExpExecArray;
  const shape: ListShape = { indent: first[1].length, ordered: /\d/.test(first[2]) };
  const items: ListItem[] = [];
  let position: number = from;
  while (position < lines.length) {
    const marker: RegExpExecArray | null = itemMarker(lines[position], shape);
    if (!marker) break;
    const { body, next } = itemBody(lines, position, marker[3], shape.indent);
    items.push(listItem(body));
    const filled: number = nextFilled(lines, next);
    const hasSibling: boolean = filled < lines.length && !!itemMarker(lines[filled], shape);
    position = hasSibling ? filled : next;
  }
  const start: number = shape.ordered ? Number.parseInt(first[2], 10) : 1;
  return { block: { type: "list", ordered: shape.ordered, start, items }, next: position };
}

function cellsOf(line: string): string[] {
  let text: string = line.trim();
  if (text.startsWith("|")) text = text.slice(1);
  if (text.endsWith("|") && !text.endsWith("\\|")) text = text.slice(0, -1);
  return text.split(/(?<!\\)\|/).map((cell) => cell.trim().replace(/\\\|/g, "|"));
}

function alignOf(cell: string): Align {
  const left: boolean = cell.startsWith(":");
  const right: boolean = cell.endsWith(":");
  if (left && right) return "center";
  if (right) return "right";
  return left ? "left" : null;
}

const PUNCTUATION: RegExp = /[!-/:-@[-`{-~]/;
const isWord = (char: string | undefined): boolean =>
  char !== undefined && /[\p{L}\p{N}]/u.test(char);
const isSpace = (char: string | undefined): boolean => char === undefined || /\s/.test(char);

function runLength(text: string, position: number): number {
  let end: number = position + 1;
  while (text[end] === text[position]) end++;
  return end - position;
}

function codeEnd(text: string, position: number, ticks: number): number {
  for (let found: number = text.indexOf("`", position + ticks); found !== -1; ) {
    const length: number = runLength(text, found);
    if (length === ticks) return found;
    found = text.indexOf("`", found + length);
  }
  return -1;
}

type Delimiter = { from: number; mark: string };

function closesAt(
  text: string,
  position: number,
  length: number,
  { from, mark }: Delimiter,
): boolean {
  if (length !== mark.length || position <= from || isSpace(text[position - 1])) return false;
  return mark[0] !== "_" || !isWord(text[position + length]);
}

function skipCode(text: string, position: number): number {
  const ticks: number = runLength(text, position);
  const end: number = codeEnd(text, position, ticks);
  return (end === -1 ? position : end) + ticks - 1;
}

function closeOf(text: string, delimiter: Delimiter): number {
  const char: string = delimiter.mark[0];
  for (let position: number = delimiter.from; position < text.length; position++) {
    if (text[position] === "\\") position++;
    else if (text[position] === "`") position = skipCode(text, position);
    else if (text[position] === char) {
      const length: number = runLength(text, position);
      if (closesAt(text, position, length, delimiter)) return position;
      position += length - 1;
    }
  }
  return -1;
}

function bracketEnd(text: string, open: number): number {
  for (let depth: number = 0, position: number = open; position < text.length; position++) {
    if (text[position] === "\\") position++;
    else if (text[position] === "[") depth++;
    else if (text[position] === "]" && --depth === 0) return position;
  }
  return -1;
}

type Step = { end: number; nodes?: Inline[]; literal?: string };
type InlineReader = (text: string, position: number) => Step | null;

const readEscape: InlineReader = (text: string, position: number): Step | null =>
  position + 1 < text.length && PUNCTUATION.test(text[position + 1])
    ? { end: position + 2, literal: text[position + 1] }
    : null;

const readCodeSpan: InlineReader = (text: string, position: number): Step | null => {
  const ticks: number = runLength(text, position);
  const end: number = codeEnd(text, position, ticks);
  if (end === -1) return { end: position + ticks, literal: "`".repeat(ticks) };
  let code: string = text.slice(position + ticks, end);
  if (code.length > 2 && code.startsWith(" ") && code.endsWith(" ")) code = code.slice(1, -1);
  return { end: end + ticks, nodes: [{ type: "code", text: code }] };
};

type Labelled = { label: string; address: string; title: string; end: number };

function labelledAt(text: string, open: number): Labelled | null {
  const close: number = bracketEnd(text, open);
  const target: RegExpExecArray | null = close === -1 ? null : TARGET.exec(text.slice(close + 1));
  if (!target) return null;
  return {
    label: text.slice(open + 1, close),
    address: target[1],
    title: target[2] ?? "",
    end: close + 1 + target[0].length,
  };
}

const readImage: InlineReader = (text: string, position: number): Step | null => {
  const image: Labelled | null = text[position + 1] === "[" ? labelledAt(text, position + 1) : null;
  if (!image) return null;
  const alt: string = inlineText(inline(image.label));
  return { end: image.end, nodes: [{ type: "image", src: image.address, alt }] };
};

const readLink: InlineReader = (text: string, position: number): Step | null => {
  const link: Labelled | null = labelledAt(text, position);
  if (!link) return null;
  const label: Inline[] = inline(link.label);
  const source = numberSourceOf(link.address, link.title);
  if (source)
    return { end: link.end, nodes: [{ type: "source", source, text: inlineText(label) }] };
  const nodes: Inline[] = SAFE_HREF.test(link.address)
    ? [{ type: "link", href: link.address, children: label }]
    : label;
  return { end: link.end, nodes };
};

const linkTo = (url: string): Inline => ({
  type: "link",
  href: url,
  children: [{ type: "text", text: url }],
});

const ANGLE_URL: RegExp = /<(https?:\/\/[^\s<>]+)>/iy;
const BARE_URL_START: RegExp = /https?:\/\//iy;
const BARE_URL: RegExp = /\S+/y;

const readAngleUrl: InlineReader = (text: string, position: number): Step | null => {
  ANGLE_URL.lastIndex = position;
  const match: RegExpExecArray | null = ANGLE_URL.exec(text);
  return match ? { end: ANGLE_URL.lastIndex, nodes: [linkTo(match[1])] } : null;
};

const occurrences = (text: string, char: string): number => text.split(char).length - 1;

const readBareUrl: InlineReader = (text: string, position: number): Step | null => {
  BARE_URL_START.lastIndex = position;
  if (!BARE_URL_START.test(text) || isWord(text[position - 1])) return null;
  BARE_URL.lastIndex = position;
  let url: string = (BARE_URL.exec(text)?.[0] ?? "").replace(/[<>*_~]+$|[.,;:!?'"]+$/g, "");
  while (url.endsWith(")") && occurrences(url, ")") > occurrences(url, "(")) url = url.slice(0, -1);
  return { end: position + url.length, nodes: [linkTo(url)] };
};

const MAX_EMPHASIS_RUN: number = 3;

function emphasisMark(char: string, length: number): string {
  if (char !== "~") return char.repeat(Math.min(length, MAX_EMPHASIS_RUN));
  return length >= 2 ? "~~" : "";
}

function emphasis(mark: string, children: Inline[]): Inline {
  if (mark === "***") return { type: "strong", children: [{ type: "em", children: children }] };
  if (mark === "~~") return { type: "del", children: children };
  return { type: mark.length === 2 ? "strong" : "em", children: children };
}

const readEmphasis: InlineReader = (text: string, position: number): Step | null => {
  const char: string = text[position];
  const length: number = runLength(text, position);
  const literal: Step = { end: position + length, literal: char.repeat(length) };
  const mark: string = emphasisMark(char, length);
  const start: number = position + mark.length;
  const opens: boolean = !isSpace(text[start]) && (char !== "_" || !isWord(text[position - 1]));
  if (!mark || !opens) return literal;
  const end: number = closeOf(text, { from: start, mark });
  if (end === -1) return literal;
  return { end: end + mark.length, nodes: [emphasis(mark, inline(text.slice(start, end)))] };
};

const INLINE_READERS: Record<string, InlineReader> = {
  "\\": readEscape,
  "`": readCodeSpan,
  "!": readImage,
  "[": readLink,
  "<": readAngleUrl,
  h: readBareUrl,
  H: readBareUrl,
  "*": readEmphasis,
  _: readEmphasis,
  "~": readEmphasis,
};

export function inline(text: string): Inline[] {
  const nodes: Inline[] = [];
  let pending: string = "";
  const flush = (): void => {
    if (pending) nodes.push({ type: "text", text: pending });
    pending = "";
  };
  for (let position: number = 0; position < text.length; ) {
    const char: string = text[position];
    const step: Step | null = Object.hasOwn(INLINE_READERS, char)
      ? INLINE_READERS[char](text, position)
      : null;
    if (step?.nodes) {
      flush();
      nodes.push(...step.nodes);
    } else pending += step?.literal ?? char;
    position = step?.end ?? position + 1;
  }
  flush();
  return nodes;
}

function inlineWords(node: Inline): string {
  switch (node.type) {
    case "text":
    case "code":
    case "page":
    case "source":
      return node.text;
    case "image":
      return node.alt;
    case "link":
      return "";
    default:
      return inlineText(node.children);
  }
}

export const inlineText = (nodes: Inline[]): string => nodes.map(inlineWords).join("");

export function linkHost(href: string, label: Inline[]): string | null {
  let host: string;
  try {
    const url: URL = new URL(href);
    if (!/^https?:$/.test(url.protocol)) return null;
    host = url.hostname.replace(/\.$/, "").toLowerCase();
  } catch {
    return null;
  }
  const names: RegExp = new RegExp(
    `(?<![\\w-])${host.replace(/[.[\]]/g, "\\$&")}(?![\\w-]|\\.\\w)`,
  );
  return names.test(inlineText(label).toLowerCase()) ? null : host;
}
