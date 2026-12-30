// The words of a PDF's pages where they stand, in the order they are read, and what the mouse picks among them: pure, node
// checks it (tests/ui/pdf_words.test.ts). Boxes are in points, from the top left of their page.
import { type Box, type Part, type Piece, partAt, type PdfOperator, union } from "./pdf_layout.ts";

/** How wide each letter of each font is, for letters 1 high. */
export type Letters = ReadonlyMap<string, ReadonlyMap<string, number>>;

/** A word. `y` and `h` are its line's, so words side by side make an even band; `row`: its line, counted down the page;
 *  `part`: its place in the page's parts, -1 for none. */
export type Word = Box & { text: string; row: number; part: number };
/** What a page is made of, as far as picking needs it. */
export type Sheet = { parts: readonly Part[]; words: readonly Word[] };
/** A box on a page (from 1). */
export type Mark = { page: number; box: Box };
/** A word: its page and its place in the page's words. */
export type At = { page: number; i: number };
/** What the mouse is on or has gone over: words, the first and the last of them, or a part that is taken whole. */
export type PdfPick = { from: At; to: At } | { page: number; part: number };
/** What a question is about. `marks`: the lines of its words, null when it is the whole `box`; `around`: what the words stand
 *  in, when that says more; `picture`: what to show of its page. */
export type PdfQuestionTarget = {
  page: number;
  box: Box;
  marks: Mark[] | null;
  label: string;
  text: string;
  around: string;
  picture: Box;
};

/** The widths of the letters a page writes, as pdf.js says them (`getOperatorList`). */
export function lettersOf(steps: readonly PdfOperator[]): Letters {
  const all = new Map<string, Map<string, number>>();
  const kept: string[] = [];
  let font = "";
  for (const { name, args } of steps) {
    const a = Array.isArray(args) ? args : [];
    if (name === "save") kept.push(font);
    else if (name === "restore") font = kept.pop() ?? font;
    else if (name === "setFont") font = String(a[0]);
    else if (name === "showText" && Array.isArray(a[0])) {
      const of = all.get(font) ?? new Map<string, number>();
      all.set(font, of);
      for (const g of a[0])
        if (typeof g?.unicode === "string" && typeof g.width === "number")
          of.set(g.unicode.normalize("NFKC"), g.width / 1000);
    }
  }
  return all;
}

type Bit = { text: string; x: number; end: number; size: number };

/** The words of one run. Its letters have their own widths; what is left of the run's is between its words. */
function bitsOf(p: Piece, letters: Letters): Bit[] {
  const widths = letters.get(p.font ?? "");
  const signs: { text: string; w: number }[] = []; // w: -1 for a space
  for (let i = 0; i < p.text.length; ) {
    // letters written as one ("ffi") have one width
    const n = [3, 2].find((k) => widths?.has(p.text.slice(i, i + k))) ?? 1;
    const text = p.text.slice(i, i + n);
    signs.push({ text, w: /^\s/.test(text) ? -1 : (widths?.get(text) ?? 0.5) * p.size });
    i += n;
  }
  const spaces = signs.filter((s) => s.w < 0).length;
  const inked = signs.reduce((sum, s) => sum + Math.max(0, s.w), 0);
  const left = p.w - inked;
  const fits = spaces > 0 && left > 0;
  const space = fits ? left / spaces : 0.25 * p.size;
  const by = fits ? 1 : p.w / (inked + space * spaces);
  const out: Bit[] = [];
  let x = p.x;
  let open: Bit | null = null;
  for (const s of signs) {
    const next = x + (s.w < 0 ? space : s.w) * by;
    if (s.w < 0) open = null;
    else if (open) {
      open.text += s.text;
      open.end = next;
    } else {
      open = { text: s.text, x, end: next, size: p.size };
      out.push(open);
    }
    x = next;
  }
  return out;
}

const right = (b: Box) => b.x + b.w;
const foot = (b: Box) => b.y + b.h;
const level = (a: Box, b: Box) =>
  (Math.min(foot(a), foot(b)) - Math.max(a.y, b.y)) / Math.min(a.h, b.h);

/** The lines of a part. What is raised, lowered or small in a line (an index, a fraction) belongs to it. */
function rowsOf(pieces: readonly Piece[]): Piece[][] {
  const most = Math.max(...pieces.map((p) => p.size));
  const rows: { core: Box; pieces: Piece[] }[] = [];
  const put = (p: Piece, least: number) => {
    let best: (typeof rows)[number] | null = null;
    let over = least;
    for (const r of rows) if (level(p, r.core) > over) [best, over] = [r, level(p, r.core)];
    if (best) best.pieces.push(p);
    else rows.push({ core: p, pieces: [p] });
  };
  for (const p of pieces) if (p.size > 0.85 * most) put(p, 0.45);
  for (const p of pieces) if (p.size <= 0.85 * most) put(p, 0.2);
  return rows.toSorted((a, b) => a.core.y - b.core.y).map((r) => r.pieces);
}

/** The words of a page in reading order: part by part as the PDF writes them, line by line. */
export function wordsOf(
  pieces: readonly Piece[],
  parts: readonly Part[],
  letters: Letters,
): Word[] {
  const groups = new Map<string, { part: number; pieces: Piece[] }>();
  pieces.forEach((p, i) => {
    if (!p.flat) return;
    const [x, y] = [p.x + p.w / 2, p.y + p.h / 2];
    const part = parts.findIndex((b) => x >= b.x && x <= right(b) && y >= b.y && y <= foot(b));
    const key = part < 0 ? `alone ${i}` : String(part);
    const group = groups.get(key);
    if (group) group.pieces.push(p);
    else groups.set(key, { part, pieces: [p] });
  });
  const words: Word[] = [];
  let row = 0;
  for (const { part, pieces: all } of groups.values())
    for (const line of rowsOf(all)) {
      const { y, h } = union(line);
      let last: Bit | null = null;
      for (const bit of line.flatMap((p) => bitsOf(p, letters)).toSorted((a, b) => a.x - b.x)) {
        const word = words.at(-1);
        // a word may be written in pieces: other letters, an index
        if (last && word && bit.x - last.end < 0.12 * Math.max(bit.size, last.size)) {
          word.text += bit.text;
          word.w = Math.max(right(word), bit.end) - word.x;
          last = { ...bit, end: right(word) };
        } else {
          words.push({ x: bit.x, y, w: bit.end - bit.x, h, text: bit.text, row, part });
          last = bit;
        }
      }
      row++;
    }
  return words;
}

/** The word nearest to a point: its line first, then along the line. -1: the page has none (`only`: the part has none). */
export function wordAt(words: readonly Word[], x: number, y: number, only?: number): number {
  let best = -1;
  let far = Number.POSITIVE_INFINITY;
  words.forEach((w, i) => {
    if (only !== undefined && w.part !== only) return;
    const d = Math.max(w.y - y, y - foot(w), 0) * 50 + Math.max(w.x - x, x - right(w), 0);
    if (d < far) [best, far] = [i, d];
  });
  return best;
}

const holds = (b: Box, x: number, y: number) =>
  x >= b.x && x <= right(b) && y >= b.y && y <= foot(b);

/** What a click at a point takes: a word, or all words of its part (`whole`). A figure, a table and a formula are taken
 *  whole; the words under a figure are words. */
export function under(
  sheet: Sheet,
  page: number,
  x: number,
  y: number,
  whole: boolean,
): PdfPick | null {
  const part = partAt(sheet.parts, x, y);
  if (!part) return null;
  const n = sheet.parts.indexOf(part);
  const one =
    part.formula || (part.drawn && (whole || !part.caption || !holds(part.caption, x, y)));
  const i = one ? -1 : wordAt(sheet.words, x, y, n);
  if (i < 0) return { page, part: n };
  if (!whole) return { from: { page, i }, to: { page, i } };
  return {
    from: { page, i: sheet.words.findIndex((w) => w.part === n) },
    to: { page, i: sheet.words.findLastIndex((w) => w.part === n) },
  };
}

const BESIDE = 14; // a hand that begins this near a line, beside it, means the line

/** The word a drag from a point begins at; -1: it begins on no words, so it draws a box. */
export function startAt(sheet: Sheet, x: number, y: number): number {
  const part = partAt(sheet.parts, x, y);
  const i = wordAt(sheet.words, x, y);
  if (i < 0 || (part && !part.drawn)) return i; // between two lines of a paragraph is no empty spot
  const w = sheet.words[i];
  const by = part ? 1 : BESIDE;
  return holds({ x: w.x - by, y: w.y, w: w.w + 2 * by, h: w.h }, x, y) ? i : -1;
}

/** Two words, the one read first first. */
export const inOrder = (a: At, b: At): { from: At; to: At } =>
  a.page < b.page || (a.page === b.page && a.i <= b.i) ? { from: a, to: b } : { from: b, to: a };

type Sheets = ReadonlyMap<number, Sheet>;

function* wordsIn(sheets: Sheets, from: At, to: At): Generator<[page: number, word: Word]> {
  for (let page = from.page; page <= to.page; page++) {
    const { words, parts } = sheets.get(page) ?? { words: [], parts: [] };
    const last = page === to.page ? to.i : words.length - 1;
    for (let i = page === from.page ? from.i : 0; i <= last; i++) {
      const number = from.page !== to.page && /^\d+$/.test(parts[words[i].part]?.text.trim() ?? "");
      if (!number) yield [page, words[i]]; // the page's number is no word of what goes on over it
    }
  }
}

/** What to lay over the pages for a pick: a band for each line of its words. A formula is covered whole. */
export function marksOf(sheets: Sheets, pick: PdfPick): Mark[] {
  if ("part" in pick) {
    const box = sheets.get(pick.page)?.parts[pick.part];
    return box ? [{ page: pick.page, box }] : [];
  }
  const out: Mark[] = [];
  let last = "";
  for (const [page, w] of wordsIn(sheets, pick.from, pick.to)) {
    const part = sheets.get(page)?.parts[w.part];
    const key = part?.formula ? `${page} part ${w.part}` : `${page} ${w.row}`;
    const { x, y, w: wide, h } = part?.formula ? part : w;
    const mark = out.at(-1);
    if (mark && key === last) mark.box = union([mark.box, { x, y, w: wide, h }]);
    else out.push({ page, box: { x, y, w: wide, h } });
    last = key;
  }
  return out;
}

/** Words as they are looked for: spaces, line ends, hyphens and the shape of a quotation mark do not count. */
export const bare = (s: string): string =>
  s
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[\s\u00ad\u2010-\u2015-]/g, "");

/** Where words said to stand on a page do; of words with a gap ("…") the longest stretch counts. */
export function whereSaid(sheet: Sheet, page: number, said: string): PdfPick | null {
  const wanted = said
    .split(/…|\.\.\.|\[…\]/)
    .map((s) => bare(s).replace(/^[.,;:]+|[.,;:]+$/g, ""))
    .reduce((a, b) => (b.length > a.length ? b : a), "");
  if (wanted.length < 3) return null;
  let all = "";
  const starts = sheet.words.map((w) => {
    const from = all.length;
    all += bare(w.text);
    return from;
  });
  const at = all.indexOf(wanted);
  if (at < 0) return null;
  const word = (n: number) => ({ page, i: starts.findLastIndex((s) => s <= n) });
  return { from: word(at), to: word(at + wanted.length - 1) };
}

/** What a question about a pick carries. */
export function choiceOf(sheets: Sheets, pick: PdfPick): PdfQuestionTarget | null {
  if ("part" in pick) {
    const part = sheets.get(pick.page)?.parts[pick.part];
    if (!part) return null;
    const { x, y, w, h, label, text } = part;
    const box = { x, y, w, h };
    return { page: pick.page, box, marks: null, label, text, around: "", picture: box };
  }
  const { from, to } = pick;
  const all = [...wordsIn(sheets, from, to)];
  if (all.length === 0) return null;
  const one = all[0][1].part;
  if (from.page === to.page && all.every(([, w]) => w.part === one))
    if (sheets.get(from.page)?.parts[one]?.formula)
      return choiceOf(sheets, { page: from.page, part: one });
  let text = "";
  let row = -1;
  for (const [, w] of all) {
    // a word cut at the end of a line
    if (w.row !== row && /\p{Ll}-$/u.test(text) && /^\p{Ll}/u.test(w.text))
      text = text.slice(0, -1) + w.text;
    else text += (text && " ") + w.text;
    row = w.row;
  }
  if (all.length === 1) text = text.replace(/[.,;:]+$/, "") || text; // a word alone, without what follows it
  const marks = marksOf(sheets, pick);
  const here = marks.filter((m) => m.page === from.page).map((m) => m.box);
  // the parts the words are of: all but the first and the last are chosen whole
  const parts = new Map<Part, { page: number; left: number }>();
  for (const [page, w] of all) {
    const sheet = sheets.get(page);
    const part = sheet?.parts[w.part];
    if (!sheet || !part) continue;
    const has = parts.get(part);
    if (has) has.left--;
    else parts.set(part, { page, left: sheet.words.filter((o) => o.part === w.part).length - 1 });
  }
  const touched = [...parts];
  const cut = touched.some(([, { left }]) => left > 0);
  const ends = touched.length > 1 ? [touched[0], touched[touched.length - 1]] : touched;
  return {
    page: from.page,
    box: union(here),
    marks,
    label: "",
    text,
    around: cut ? ends.map(([p]) => p.text).join("\n\n") : "",
    picture: union([...here, ...touched.filter(([, o]) => o.page === from.page).map(([p]) => p)]),
  };
}
