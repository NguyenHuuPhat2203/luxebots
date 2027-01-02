import {
  bottomOf,
  type Box,
  holdsPoint,
  type Part,
  partAt,
  type PdfOperator,
  type Piece,
  rightOf,
  union,
} from "./pdf_layout.ts";

export type Letters = ReadonlyMap<string, ReadonlyMap<string, number>>;

export type Word = Box & { text: string; row: number; part: number };
export type Sheet = { parts: readonly Part[]; words: readonly Word[] };
export type Mark = { page: number; box: Box };
export type WordPlace = { page: number; i: number };
export type PdfSelection = { from: WordPlace; end: WordPlace } | { page: number; part: number };
export type PdfQuestionTarget = {
  page: number;
  box: Box;
  marks: Mark[] | null;
  label: string;
  text: string;
  around: string;
  picture: Box;
};

const GLYPH_UNITS_PER_EM = 1000;

type Glyph = { unicode: string; width: number };
const isGlyph = (value: unknown): value is Glyph => {
  if (typeof value !== "object" || value === null) return false;
  const glyph = value as Partial<Record<keyof Glyph, unknown>>;
  return typeof glyph.unicode === "string" && typeof glyph.width === "number";
};

function addWidths(widths: Map<string, number>, glyphs: readonly unknown[]): void {
  for (const glyph of glyphs.filter(isGlyph))
    widths.set(glyph.unicode.normalize("NFKC"), glyph.width / GLYPH_UNITS_PER_EM);
}

export function lettersOf(steps: readonly PdfOperator[]): Letters {
  const fonts = new Map<string, Map<string, number>>();
  const saved: string[] = [];
  let font = "";
  for (const { name, args } of steps) {
    const values: unknown[] = Array.isArray(args) ? args : [];
    if (name === "save") saved.push(font);
    else if (name === "restore") font = saved.pop() ?? font;
    else if (name === "setFont") font = String(values[0]);
    else if (name === "showText" && Array.isArray(values[0])) {
      const widths = fonts.get(font) ?? new Map<string, number>();
      fonts.set(font, widths);
      addWidths(widths, values[0]);
    }
  }
  return fonts;
}

type Bit = { text: string; x: number; end: number; size: number };
type Sign = { text: string; width: number | null };

const UNKNOWN_LETTER_WIDTH = 0.5;
const SPACE_WIDTH = 0.25;
const LIGATURE_LENGTHS = [3, 2];

function signsOf(piece: Piece, widths: ReadonlyMap<string, number> | undefined): Sign[] {
  const signs: Sign[] = [];
  for (let i = 0; i < piece.text.length; ) {
    const length =
      LIGATURE_LENGTHS.find((count) => widths?.has(piece.text.slice(i, i + count))) ?? 1;
    const text = piece.text.slice(i, i + length);
    const width = (widths?.get(text) ?? UNKNOWN_LETTER_WIDTH) * piece.size;
    signs.push({ text, width: /^\s/.test(text) ? null : width });
    i += length;
  }
  return signs;
}

type Spacing = { space: number; scale: number };

function spacingOf(piece: Piece, signs: readonly Sign[]): Spacing {
  const spaces = signs.filter((sign) => sign.width === null).length;
  const inked = signs.reduce((sum, sign) => sum + (sign.width ?? 0), 0);
  const unfilled = piece.width - inked;
  if (spaces > 0 && unfilled > 0) return { space: unfilled / spaces, scale: 1 };
  const space = SPACE_WIDTH * piece.size;
  return { space, scale: piece.width / (inked + space * spaces) };
}

function bitsOf(piece: Piece, letters: Letters): Bit[] {
  const signs = signsOf(piece, letters.get(piece.font ?? ""));
  const { space, scale } = spacingOf(piece, signs);
  const bits: Bit[] = [];
  let x = piece.x;
  let current: Bit | null = null;
  for (const { text, width } of signs) {
    const next = x + (width ?? space) * scale;
    if (width === null) current = null;
    else if (current) {
      current.text += text;
      current.end = next;
    } else {
      current = { text, x, end: next, size: piece.size };
      bits.push(current);
    }
    x = next;
  }
  return bits;
}

const sharedLevel = (first: Box, second: Box): number =>
  (Math.min(bottomOf(first), bottomOf(second)) - Math.max(first.y, second.y)) /
  Math.min(first.height, second.height);

type Row = { core: Box; pieces: Piece[] };

const FULL_SIZE_SHARE = 0.85;
const FULL_SIZE_LEVEL_SHARE = 0.45;
const SMALL_LEVEL_SHARE = 0.2;

function placeInRow(rows: Row[], piece: Piece, leastShare: number): void {
  let best: Row | null = null;
  let bestShare = leastShare;
  for (const row of rows) {
    const share = sharedLevel(piece, row.core);
    if (share > bestShare) {
      best = row;
      bestShare = share;
    }
  }
  if (best) best.pieces.push(piece);
  else rows.push({ core: piece, pieces: [piece] });
}

function rowsOf(pieces: readonly Piece[]): Piece[][] {
  const smallestFull = FULL_SIZE_SHARE * Math.max(...pieces.map((piece) => piece.size));
  const rows: Row[] = [];
  for (const piece of pieces)
    if (piece.size > smallestFull) placeInRow(rows, piece, FULL_SIZE_LEVEL_SHARE);
  for (const piece of pieces)
    if (piece.size <= smallestFull) placeInRow(rows, piece, SMALL_LEVEL_SHARE);
  return rows.toSorted((first, second) => first.core.y - second.core.y).map((row) => row.pieces);
}

type PartPieces = { part: number; pieces: Piece[] };

function groupByPart(pieces: readonly Piece[], parts: readonly Part[]): PartPieces[] {
  const groups = new Map<string, PartPieces>();
  pieces.forEach((piece, i) => {
    if (!piece.flat) return;
    const x = piece.x + piece.width / 2;
    const y = piece.y + piece.height / 2;
    const part = parts.findIndex((candidate) => holdsPoint(candidate, x, y));
    const key = part < 0 ? `alone ${i}` : String(part);
    const group = groups.get(key);
    if (group) group.pieces.push(piece);
    else groups.set(key, { part, pieces: [piece] });
  });
  return [...groups.values()];
}

const SAME_WORD_GAP_SHARE = 0.12;

type LinePlace = { row: number; part: number };

function joinWords(
  words: Word[],
  line: readonly Piece[],
  letters: Letters,
  place: LinePlace,
): void {
  const { y, height } = union(line);
  const bits = line
    .flatMap((piece) => bitsOf(piece, letters))
    .toSorted((first, second) => first.x - second.x);
  let previous: Bit | null = null;
  for (const bit of bits) {
    const word = words.at(-1);
    const gapLimit = SAME_WORD_GAP_SHARE * Math.max(bit.size, previous?.size ?? 0);
    if (previous && word && bit.x - previous.end < gapLimit) {
      word.text += bit.text;
      word.width = Math.max(rightOf(word), bit.end) - word.x;
      previous = { ...bit, end: rightOf(word) };
    } else {
      words.push({ x: bit.x, y, width: bit.end - bit.x, height, text: bit.text, ...place });
      previous = bit;
    }
  }
}

export function wordsOf(
  pieces: readonly Piece[],
  parts: readonly Part[],
  letters: Letters,
): Word[] {
  const words: Word[] = [];
  let row = 0;
  for (const { part, pieces: inPart } of groupByPart(pieces, parts))
    for (const line of rowsOf(inPart)) {
      joinWords(words, line, letters, { row, part });
      row++;
    }
  return words;
}

const ROW_DISTANCE_WEIGHT = 50;

export function wordAt(words: readonly Word[], x: number, y: number, only?: number): number {
  let best = -1;
  let bestDistance = Number.POSITIVE_INFINITY;
  words.forEach((word, i) => {
    if (only !== undefined && word.part !== only) return;
    const vertical = Math.max(word.y - y, y - bottomOf(word), 0);
    const horizontal = Math.max(word.x - x, x - rightOf(word), 0);
    const distance = vertical * ROW_DISTANCE_WEIGHT + horizontal;
    if (distance < bestDistance) {
      best = i;
      bestDistance = distance;
    }
  });
  return best;
}

const isTakenWhole = (part: Part, x: number, y: number, whole: boolean): boolean =>
  Boolean(part.formula) ||
  (part.drawn && (whole || !part.caption || !holdsPoint(part.caption, x, y)));

export function pickBeneath(
  sheet: Sheet,
  page: number,
  x: number,
  y: number,
  whole: boolean,
): PdfSelection | null {
  const part = partAt(sheet.parts, x, y);
  if (!part) return null;
  const partIndex = sheet.parts.indexOf(part);
  const i = isTakenWhole(part, x, y, whole) ? -1 : wordAt(sheet.words, x, y, partIndex);
  if (i < 0) return { page, part: partIndex };
  if (!whole) return { from: { page, i }, end: { page, i } };
  return {
    from: { page, i: sheet.words.findIndex((word) => word.part === partIndex) },
    end: { page, i: sheet.words.findLastIndex((word) => word.part === partIndex) },
  };
}

const LINE_GRAB_MARGIN_PT = 14;
const FIGURE_GRAB_MARGIN_PT = 1;

export function startAt(sheet: Sheet, x: number, y: number): number {
  const part = partAt(sheet.parts, x, y);
  const i = wordAt(sheet.words, x, y);
  if (i < 0 || (part && !part.drawn)) return i;
  const word = sheet.words[i];
  const margin = part ? FIGURE_GRAB_MARGIN_PT : LINE_GRAB_MARGIN_PT;
  const reach = {
    x: word.x - margin,
    y: word.y,
    width: word.width + 2 * margin,
    height: word.height,
  };
  return holdsPoint(reach, x, y) ? i : -1;
}

export const inOrder = (
  first: WordPlace,
  second: WordPlace,
): { from: WordPlace; end: WordPlace } =>
  first.page < second.page || (first.page === second.page && first.i <= second.i)
    ? { from: first, end: second }
    : { from: second, end: first };

type Sheets = ReadonlyMap<number, Sheet>;
type PageWord = { page: number; word: Word };

const isPageNumber = (parts: readonly Part[], word: Word): boolean =>
  /^\d+$/.test(parts[word.part]?.text.trim() ?? "");

function* wordsIn(sheets: Sheets, start: WordPlace, end: WordPlace): Generator<PageWord> {
  const spansPages = start.page !== end.page;
  for (let page = start.page; page <= end.page; page++) {
    const { words, parts } = sheets.get(page) ?? { words: [], parts: [] };
    const last = page === end.page ? end.i : words.length - 1;
    for (let i = page === start.page ? start.i : 0; i <= last; i++)
      if (!spansPages || !isPageNumber(parts, words[i])) yield { page, word: words[i] };
  }
}

export function marksOf(sheets: Sheets, pick: PdfSelection): Mark[] {
  if ("part" in pick) {
    const box = sheets.get(pick.page)?.parts[pick.part];
    return box ? [{ page: pick.page, box }] : [];
  }
  const marks: Mark[] = [];
  let lastKey = "";
  for (const { page, word } of wordsIn(sheets, pick.from, pick.end)) {
    const part = sheets.get(page)?.parts[word.part];
    const key = part?.formula ? `${page} part ${word.part}` : `${page} ${word.row}`;
    const { x, y, width, height } = part?.formula ? part : word;
    const box = { x, y, width, height };
    const mark = marks.at(-1);
    if (mark && key === lastKey) mark.box = union([mark.box, box]);
    else marks.push({ page, box });
    lastKey = key;
  }
  return marks;
}

export const searchableText = (text: string): string =>
  text
    .normalize("NFKC")
    .toLowerCase()
    .replace(/[‘’]/g, "'")
    .replace(/[“”]/g, '"')
    .replace(/[\s\u00ad\u2010-\u2015-]/g, "");

const SHORTEST_SEARCH_LENGTH = 3;

const longestStretch = (said: string): string =>
  said
    .split(/…|\.\.\.|\[…\]/)
    .map((stretch) => searchableText(stretch).replace(/^[.,;:]+|[.,;:]+$/g, ""))
    .reduce((longest, stretch) => (stretch.length > longest.length ? stretch : longest), "");

export function whereSaid(sheet: Sheet, page: number, said: string): PdfSelection | null {
  const wanted = longestStretch(said);
  if (wanted.length < SHORTEST_SEARCH_LENGTH) return null;
  let text = "";
  const starts = sheet.words.map((word) => {
    const from = text.length;
    text += searchableText(word.text);
    return from;
  });
  const found = text.indexOf(wanted);
  if (found < 0) return null;
  const wordHolding = (offset: number): WordPlace => ({
    page,
    i: starts.findLastIndex((start) => start <= offset),
  });
  return { from: wordHolding(found), end: wordHolding(found + wanted.length - 1) };
}

function choiceOfPart(sheets: Sheets, page: number, index: number): PdfQuestionTarget | null {
  const part = sheets.get(page)?.parts[index];
  if (!part) return null;
  const { x, y, width, height, label, text } = part;
  const box = { x, y, width, height };
  return { page, box, marks: null, label, text, around: "", picture: box };
}

function textOfWords(words: readonly PageWord[]): string {
  let text = "";
  let row = -1;
  for (const { word } of words) {
    const isCut = word.row !== row && /\p{Ll}-$/u.test(text) && /^\p{Ll}/u.test(word.text);
    text = isCut ? text.slice(0, -1) + word.text : text + (text && " ") + word.text;
    row = word.row;
  }
  return words.length === 1 ? text.replace(/[.,;:]+$/, "") || text : text;
}

type Touched = { part: Part; page: number; wordsLeft: number };

function touchedParts(sheets: Sheets, words: readonly PageWord[]): Touched[] {
  const touched = new Map<Part, Touched>();
  for (const { page, word } of words) {
    const sheet = sheets.get(page);
    const part = sheet?.parts[word.part];
    if (!sheet || !part) continue;
    const known = touched.get(part);
    if (known) known.wordsLeft--;
    else {
      const inPart = sheet.words.filter((other) => other.part === word.part).length;
      touched.set(part, { part, page, wordsLeft: inPart - 1 });
    }
  }
  return [...touched.values()];
}

function textAround(touched: readonly Touched[]): string {
  if (!touched.some(({ wordsLeft }) => wordsLeft > 0)) return "";
  const ends = touched.length > 1 ? [touched[0], touched[touched.length - 1]] : touched;
  return ends.map(({ part }) => part.text).join("\n\n");
}

function formulaHolding(sheets: Sheets, words: readonly PageWord[]): PageWord | null {
  const [first] = words;
  const isOnePart = words.every(
    ({ page, word }) => page === first.page && word.part === first.word.part,
  );
  return isOnePart && sheets.get(first.page)?.parts[first.word.part]?.formula ? first : null;
}

export function choiceOf(sheets: Sheets, pick: PdfSelection): PdfQuestionTarget | null {
  if ("part" in pick) return choiceOfPart(sheets, pick.page, pick.part);
  const { from: start, end } = pick;
  const words = [...wordsIn(sheets, start, end)];
  if (words.length === 0) return null;
  const formula = start.page === end.page ? formulaHolding(sheets, words) : null;
  if (formula) return choiceOfPart(sheets, formula.page, formula.word.part);
  const marks = marksOf(sheets, pick);
  const here = marks.filter((mark) => mark.page === start.page).map((mark) => mark.box);
  const touched = touchedParts(sheets, words);
  const partsHere = touched.filter(({ page }) => page === start.page).map(({ part }) => part);
  return {
    page: start.page,
    box: union(here),
    marks,
    label: "",
    text: textOfWords(words),
    around: textAround(touched),
    picture: union([...here, ...partsHere]),
  };
}
