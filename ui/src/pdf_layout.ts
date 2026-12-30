export type Box = { x: number; y: number; width: number; height: number };
export type Piece = Box & { text: string; size: number; flat: boolean; font?: string };
export type Part = Box & {
  text: string;
  label: string;
  drawn: boolean;
  caption?: Box;
  formula?: boolean;
};

export type PdfTextRun = {
  str: string;
  transform: readonly number[];
  width: number;
  fontName?: string;
};
export type PdfOperator = { name: string; args: unknown };

type Matrix = readonly number[];
type Point = { x: number; y: number };
type Corners = { from: Point; end: Point };

const times = (outer: Matrix, inner: Matrix): Matrix => [
  outer[0] * inner[0] + outer[2] * inner[1],
  outer[1] * inner[0] + outer[3] * inner[1],
  outer[0] * inner[2] + outer[2] * inner[3],
  outer[1] * inner[2] + outer[3] * inner[3],
  outer[0] * inner[4] + outer[2] * inner[5] + outer[4],
  outer[1] * inner[4] + outer[3] * inner[5] + outer[5],
];

export const rightOf = (box: Box): number => box.x + box.width;
export const bottomOf = (box: Box): number => box.y + box.height;
export const holdsPoint = (box: Box, x: number, y: number, margin: number = 0): boolean =>
  x >= box.x - margin &&
  x <= rightOf(box) + margin &&
  y >= box.y - margin &&
  y <= bottomOf(box) + margin;

type Range = { from: number; end: number };
const overlapLength = (first: Range, second: Range): number =>
  Math.max(0, Math.min(first.end, second.end) - Math.max(first.from, second.from));
const sharedWidth = (first: Box, second: Box): number =>
  overlapLength({ from: first.x, end: rightOf(first) }, { from: second.x, end: rightOf(second) });
const sharedHeight = (first: Box, second: Box): number =>
  overlapLength({ from: first.y, end: bottomOf(first) }, { from: second.y, end: bottomOf(second) });

export function union(boxes: readonly Box[]): Box {
  const x = Math.min(...boxes.map((box) => box.x));
  const y = Math.min(...boxes.map((box) => box.y));
  return {
    x,
    y,
    width: Math.max(...boxes.map(rightOf)) - x,
    height: Math.max(...boxes.map(bottomOf)) - y,
  };
}

const boxAround = (points: readonly Point[]): Box =>
  union(points.map((point) => ({ ...point, width: 0, height: 0 })));

const DESCENT_SHARE = -0.22;
const ASCENT_SHARE = 0.78;
const LEVEL_SLOPE_LIMIT = 0.02;

function pieceOf(run: PdfTextRun, view: Matrix): Piece | null {
  if (run.str.trim() === "") return null;
  const matrix = times(view, run.transform);
  const size = Math.hypot(matrix[2], matrix[3]);
  const along = Math.hypot(matrix[0], matrix[1]);
  if (!(size > 0) || !(along > 0)) return null;
  const stepX = (matrix[0] / along) * run.width;
  const stepY = (matrix[1] / along) * run.width;
  const corner = (up: number, end: 0 | 1): Point => ({
    x: matrix[4] + matrix[2] * up + stepX * end,
    y: matrix[5] + matrix[3] * up + stepY * end,
  });
  const box = boxAround([
    corner(DESCENT_SHARE, 0),
    corner(DESCENT_SHARE, 1),
    corner(ASCENT_SHARE, 0),
    corner(ASCENT_SHARE, 1),
  ]);
  const flat = matrix[0] > 0 && Math.abs(matrix[1]) < LEVEL_SLOPE_LIMIT * along;
  return { ...box, text: run.str, size, flat, font: run.fontName };
}

export function piecesOf(runs: readonly PdfTextRun[], view: Matrix): Piece[] {
  return runs.flatMap((run) => pieceOf(run, view) ?? []);
}

const areNear = (first: Box, second: Box, gap: number): boolean =>
  first.x < rightOf(second) + gap &&
  rightOf(first) > second.x - gap &&
  first.y < bottomOf(second) + gap &&
  bottomOf(first) > second.y - gap;

function clustered(boxes: readonly Box[], gap: number): Box[] {
  let clusters: Box[] = [];
  for (const box of boxes) {
    let grown = box;
    for (;;) {
      const near = clusters.filter((cluster) => areNear(cluster, grown, gap));
      if (near.length === 0) break;
      clusters = clusters.filter((cluster) => !near.includes(cluster));
      grown = union([grown, ...near]);
    }
    clusters.push(grown);
  }
  return clusters;
}

const startsWithNumber = (value: unknown): value is ArrayLike<number> =>
  typeof value === "object" &&
  value !== null &&
  typeof (value as ArrayLike<number>)[0] === "number";

const PAPER_AREA_SHARE = 0.8;
const DRAWING_JOIN_GAP_PT = 3;

class DrawingCollector {
  readonly boxes: Box[] = [];
  private matrix: Matrix;
  private readonly saved: Matrix[] = [];
  private readonly page: Box;
  private readonly noPaint: number;

  constructor(view: Matrix, page: Box, noPaint: number) {
    this.matrix = view;
    this.page = page;
    this.noPaint = noPaint;
  }

  take({ name, args }: PdfOperator): void {
    const values: unknown[] = Array.isArray(args) ? args : [];
    if (name === "save") this.saved.push(this.matrix);
    else if (name === "restore" || name === "paintFormXObjectEnd") this.restore();
    else if (name === "transform") this.transform(values);
    else if (name === "paintFormXObjectBegin") this.beginForm(values[0]);
    else if (name === "constructPath") this.takePath(values);
    else if (/^paint.*(Image|Mask)/.test(name))
      this.add({ from: { x: 0, y: 0 }, end: { x: 1, y: 1 } });
  }

  private restore(): void {
    this.matrix = this.saved.pop() ?? this.matrix;
  }

  private transform(values: unknown): void {
    if (startsWithNumber(values)) this.matrix = times(this.matrix, Array.from(values));
  }

  private beginForm(formMatrix: unknown): void {
    this.saved.push(this.matrix);
    this.transform(formMatrix);
  }

  private takePath(values: unknown[]): void {
    const [paint, , bounds] = values;
    if (paint === this.noPaint || !startsWithNumber(bounds)) return;
    this.add({ from: { x: bounds[0], y: bounds[1] }, end: { x: bounds[2], y: bounds[3] } });
  }

  private placed({ x, y }: Point): Point {
    const [scaleX, skewY, skewX, scaleY, offsetX, offsetY] = this.matrix;
    return {
      x: scaleX * x + skewX * y + offsetX,
      y: skewY * x + scaleY * y + offsetY,
    };
  }

  private add({ from: start, end }: Corners): void {
    const drawn = boxAround([
      this.placed(start),
      this.placed({ x: end.x, y: start.y }),
      this.placed({ x: start.x, y: end.y }),
      this.placed(end),
    ]);
    const x = Math.max(drawn.x, this.page.x);
    const y = Math.max(drawn.y, this.page.y);
    const width = Math.min(rightOf(drawn), this.page.width) - x;
    const height = Math.min(bottomOf(drawn), this.page.height) - y;
    const isPaper = width * height >= PAPER_AREA_SHARE * this.page.width * this.page.height;
    if (width >= 0 && height >= 0 && !isPaper) this.boxes.push({ x, y, width, height });
  }
}

export function drawingsOf(
  steps: readonly PdfOperator[],
  view: Matrix,
  page: Box,
  noPaint: number,
): Box[] {
  const collector = new DrawingCollector(view, page, noPaint);
  for (const step of steps) collector.take(step);
  return clustered(collector.boxes, DRAWING_JOIN_GAP_PT);
}

type Line = Box & { text: string; size: number };
type Block = { lines: Line[]; box: Box; size: number; text: string; number?: string };

const median = (values: readonly number[], whenEmpty: number): number =>
  values.length === 0
    ? whenEmpty
    : values.toSorted((first, second) => first - second)[Math.floor(values.length / 2)];

const WORD_GAP_MAX_SHARE = 1.2;
const OVERLAP_BACK_MAX_SHARE = 2;
const SAME_LINE_HEIGHT_SHARE = 0.45;
const SPACE_GAP_SHARE = 0.12;
const SIGN_MAX_LENGTH = 2;

function lineFor(lines: readonly Line[], piece: Piece): Line | null {
  let best: Line | null = null;
  let bestShare = 0;
  for (const line of lines) {
    const gap = piece.x - rightOf(line);
    const tooFar = gap > WORD_GAP_MAX_SHARE * Math.max(piece.size, line.size);
    if (tooFar || gap < -OVERLAP_BACK_MAX_SHARE * piece.size) continue;
    const share = sharedHeight(piece, line) / Math.min(piece.height, line.height);
    if (share > SAME_LINE_HEIGHT_SHARE && share > bestShare) {
      best = line;
      bestShare = share;
    }
  }
  return best;
}

function appendToLine(line: Line, piece: Piece): void {
  const apart = piece.x - rightOf(line) > SPACE_GAP_SHARE * piece.size && !/\s$/.test(line.text);
  line.text += (apart && !/^\s/.test(piece.text) ? " " : "") + piece.text;
  if (piece.size > line.size) {
    line.y = piece.y;
    line.height = piece.height;
    line.size = piece.size;
  }
  line.width = Math.max(rightOf(line), rightOf(piece)) - line.x;
}

function mergeSigns(lines: readonly Line[]): Line[] {
  const signs = new Set(lines.filter((line) => line.text.trim().length <= SIGN_MAX_LENGTH));
  return lines.filter((sign) => {
    if (!signs.has(sign)) return true;
    const host = lines.find(
      (line) =>
        !signs.has(line) &&
        sharedWidth(sign, line) > 0.9 * sign.width &&
        sharedHeight(sign, line) > 0.1 * sign.height,
    );
    if (host) host.text += sign.text;
    return !host;
  });
}

function textLinesOf(pieces: readonly Piece[]): Line[] {
  const lines: Line[] = [];
  for (const piece of pieces.toSorted((first, second) => first.x - second.x)) {
    const line = lineFor(lines, piece);
    if (line) appendToLine(line, piece);
    else
      lines.push({
        x: piece.x,
        y: piece.y,
        width: piece.width,
        height: piece.height,
        text: piece.text,
        size: piece.size,
      });
  }
  return mergeSigns(lines);
}

const blockOf = (lines: Line[]): Block => ({
  lines,
  box: union(lines),
  size: median(
    lines.map((line) => line.size),
    0,
  ),
  text: lines
    .map((line) => line.text.trim())
    .join("\n")
    .replace(/(\p{Ll})-\n(?=\p{Ll})/gu, "$1")
    .replaceAll("\n", " "),
});

const CAPTION_NAME =
  /^(fig(?:ure|\.)?|table|tab\.|algorithm|listing|scheme|chart|hình|bảng|biểu đồ|sơ đồ)\s*([A-Z]?\d+(?:[.-]\d+)*[a-z]?)(?!\w)/iu;
const AFTER_CAPTION_NAME = /^\s*(?:[.:|(–—-]|\p{Lu}|$)/u;
const CAPTION_MAY_BE_ABOVE = /^(tab|bảng|algorithm|listing)/i;
const SECTION = /^(\d+(\.\d+)*|[A-Z](\.\d+)+)\.?\s+\p{Lu}/u;
const EQUATION_NUMBER = /^\(\s*([A-Z]?\d+(?:\.\d+)*[a-z]?)\s*\)$/;
const MATHS = /[=<>≤≥≈∈∑∏∫√±∝]/;

const captionLabelOf = (text: string): string => {
  const match = CAPTION_NAME.exec(text);
  if (!match || !AFTER_CAPTION_NAME.test(text.slice(match[0].length))) return "";
  const word = match[1].replace(/^fig\.?$/i, "Figure").replace(/^tab\.$/i, "Table");
  return `${word[0].toUpperCase()}${word.slice(1).toLowerCase()} ${match[2]}`;
};

const FITS_WIDTH_SHARE = 0.5;
const FITS_SIZE_SHARE = 0.12;
const DEFAULT_LINE_GAP_SHARE = 0.2;
const PARAGRAPH_GAP_MAX_SHARE = 1.5;
const EXTRA_GAP_SHARE = 0.35;
const OVERLAP_GAP_SHARE = -0.5;
const INDENT_SHARE = 0.7;
const SHORT_LINE_SHARE = 2;
const ALIGNED_SHARE = 0.1;
const LABEL_BLOCK_MAX_CHARACTERS = 40;

const continues = (line: Line, above: Line): boolean =>
  sharedWidth(line, above) > FITS_WIDTH_SHARE * Math.min(line.width, above.width) &&
  Math.abs(line.size - above.size) < FITS_SIZE_SHARE * Math.max(line.size, above.size);

function usualGapOf(sorted: readonly Line[]): number {
  const gaps: number[] = [];
  sorted.forEach((line, i) => {
    const next = sorted.find(
      (other, j) => j > i && other.y > line.y + 0.5 * line.height && sharedWidth(other, line) > 0,
    );
    if (!next || !continues(next, line)) return;
    const gap = next.y - bottomOf(line);
    if (gap < PARAGRAPH_GAP_MAX_SHARE * line.size) gaps.push(gap / line.size);
  });
  return median(gaps, DEFAULT_LINE_GAP_SHARE);
}

type OpenBlock = { lines: Line[]; right: number };

function takesLine(block: OpenBlock, line: Line, usualGap: number): boolean {
  const last = block.lines[block.lines.length - 1];
  const gap = (line.y - bottomOf(last)) / line.size;
  if (gap > usualGap + EXTRA_GAP_SHARE || gap < OVERLAP_GAP_SHARE) return false;
  if (!continues(line, last)) return false;
  const shift = (line.x - last.x) / line.size;
  const lineCount = block.lines.length;
  const short = rightOf(last) < Math.max(block.right, rightOf(line)) - SHORT_LINE_SHARE * line.size;
  if (shift > INDENT_SHARE && (lineCount > 1 || short))
    return lineCount === 1 && Math.abs(line.x - block.lines[0].x) < ALIGNED_SHARE * line.size;
  return !(shift < -INDENT_SHARE && lineCount > 1);
}

const isLabelAboveCaption = (block: OpenBlock, line: Line): boolean =>
  captionLabelOf(line.text) !== "" &&
  block.lines.reduce((total, other) => total + other.text.length, 0) < LABEL_BLOCK_MAX_CHARACTERS;

function blocksOf(lines: readonly Line[]): Block[] {
  const sorted = lines.toSorted((first, second) => first.y - second.y || first.x - second.x);
  const usualGap = usualGapOf(sorted);
  const blocks: OpenBlock[] = [];
  for (const line of sorted) {
    const block = blocks.findLast((open) => takesLine(open, line, usualGap));
    if (block && !isLabelAboveCaption(block, line)) {
      block.lines.push(line);
      block.right = Math.max(block.right, rightOf(line));
    } else blocks.push({ lines: [line], right: rightOf(line) });
  }
  return blocks.map((block) => blockOf(block.lines));
}

const DEFAULT_LETTER_SIZE_PT = 10;

function usualSizeOf(pieces: readonly Piece[]): number {
  const characters = new Map<number, number>();
  for (const piece of pieces) {
    const size = Math.round(piece.size * 2) / 2;
    characters.set(size, (characters.get(size) ?? 0) + piece.text.length);
  }
  return [...characters].reduce(
    (best, next) => (next[1] > best[1] ? next : best),
    [DEFAULT_LETTER_SIZE_PT, 0],
  )[0];
}

type PageContext = { page: Box; usualSize: number };

const COLUMN_CELLS_ALIGNED_SHARE = 0.6;
const PROSE_MIN_CHARACTERS = 61;
const PROSE_MIN_CHARACTERS_PER_LINE = 28;
const HEADING_MAX_LINES = 3;
const HEADING_MAX_LEFT_SHARE = 0.7;
const HEADING_SIZE_RATIO = 1.15;
const HEADING_MAX_CHARACTERS = 159;
const USUAL_SIZE_TOLERANCE_SHARE = 0.15;

function isProse(block: Block, { usualSize }: PageContext): boolean {
  const left = median(
    block.lines.map((line) => line.x),
    0,
  );
  const aligned = block.lines.filter((line) => Math.abs(line.x - left) < line.size);
  if (aligned.length < COLUMN_CELLS_ALIGNED_SHARE * block.lines.length) return false;
  return (
    Math.abs(block.size - usualSize) < USUAL_SIZE_TOLERANCE_SHARE * usualSize &&
    block.text.length >= PROSE_MIN_CHARACTERS &&
    block.text.length / block.lines.length > PROSE_MIN_CHARACTERS_PER_LINE &&
    /\p{Ll}{3}/u.test(block.text)
  );
}

const isHeading = (block: Block, { page, usualSize }: PageContext): boolean =>
  block.lines.length <= HEADING_MAX_LINES &&
  block.box.x < page.width * HEADING_MAX_LEFT_SHARE &&
  (SECTION.test(block.text) || block.size > usualSize * HEADING_SIZE_RATIO) &&
  block.text.length <= HEADING_MAX_CHARACTERS;

const WITHIN_SHARE = 0.6;
const isWithin = (box: Box, outer: Box): boolean =>
  sharedWidth(box, outer) >= WITHIN_SHARE * box.width &&
  sharedHeight(box, outer) >= WITHIN_SHARE * box.height &&
  box.width * box.height <= outer.width * outer.height;

const TALL_DRAWING_MIN_PT = 40;
const PAGE_HEADER_SHARE = 0.065;
const PAGE_FOOTER_SHARE = 0.95;

type Surroundings = PageContext & { walls: Block[]; loose: Box[]; captions: Block[] };

function surroundingsOf(
  blocks: readonly Block[],
  drawings: readonly Box[],
  turned: readonly Box[],
  context: PageContext,
): Surroundings {
  const captions = blocks.filter((block) => captionLabelOf(block.text) !== "");
  const isInDrawing = (block: Block): boolean =>
    drawings.some(
      (drawing) => drawing.height > TALL_DRAWING_MIN_PT && isWithin(block.box, drawing),
    );
  const walls = blocks.filter(
    (block) =>
      isProse(block, context) ||
      captions.includes(block) ||
      (isHeading(block, context) && !isInDrawing(block)),
  );
  const notWalls = blocks.filter((block) => !walls.includes(block)).map((block) => block.box);
  const loose = [...drawings, ...turned, ...notWalls].filter(
    (box) =>
      bottomOf(box) > PAGE_HEADER_SHARE * context.page.height &&
      box.y < PAGE_FOOTER_SHARE * context.page.height,
  );
  return { ...context, walls, loose, captions };
}

const WALL_OVERLAP_SHARE = 0.15;
const EDGE_SLACK_PT = 2;
const FIGURE_SEARCH_TURNS = 4;
const FIGURE_MIN_HEIGHT_PT = 14;
const FIGURE_MIN_WIDTH_PT = 40;

type Gap = Range & { across: Box };

function gapBesideCaption(
  caption: Block,
  isAbove: boolean,
  across: Box,
  found: readonly Box[],
  { walls, page }: Surroundings,
): Gap {
  const ends = walls.filter(
    (wall) =>
      wall !== caption &&
      sharedWidth(wall.box, across) > WALL_OVERLAP_SHARE * Math.min(wall.box.width, across.width) &&
      !found.some((box) => isWithin(wall.box, box)),
  );
  const top = caption.box.y + EDGE_SLACK_PT;
  const bottom = bottomOf(caption.box) - EDGE_SLACK_PT;
  if (isAbove) {
    const above = ends.map((wall) => bottomOf(wall.box)).filter((y) => y <= top);
    return { from: Math.max(0, ...above), end: top, across };
  }
  const below = ends.map((wall) => wall.box.y).filter((y) => y >= bottom);
  return { from: bottom, end: Math.min(page.height, ...below), across };
}

const standsIn = (box: Box, { from: start, end, across }: Gap): boolean => {
  const middle = box.y + box.height / 2;
  return (
    middle > start &&
    middle < end &&
    sharedWidth(box, across) > 0 &&
    sharedHeight(box, { ...box, y: start, height: end - start }) >= WITHIN_SHARE * box.height
  );
};

function withoutStrays(found: readonly Box[], usualSize: number): Box[] {
  const reach = 2 * usualSize;
  return found.filter(
    (box) =>
      box.height > 1.5 * usualSize ||
      found.some(
        (other) =>
          other !== box && other.y < bottomOf(box) + reach && bottomOf(other) > box.y - reach,
      ),
  );
}

type CaptionSide = { isAbove: boolean; candidates: readonly Box[] };

function figureBeside(
  caption: Block,
  { isAbove, candidates }: CaptionSide,
  surroundings: Surroundings,
): Box | null {
  let found: Box[] = [];
  let across: Box = caption.box;
  for (let turn = 0; turn < FIGURE_SEARCH_TURNS; turn++) {
    const gap = gapBesideCaption(caption, isAbove, across, found, surroundings);
    const next = candidates.filter((candidate) => standsIn(candidate, gap));
    if (next.length === found.length) break;
    found = next;
    across = union([caption.box, ...found]);
  }
  const kept = withoutStrays(found, surroundings.usualSize);
  if (kept.length === 0) return null;
  const box = union(kept);
  return box.height > FIGURE_MIN_HEIGHT_PT && box.width > FIGURE_MIN_WIDTH_PT ? box : null;
}

type TableSide = { caption: Block; above: Box | null; below: Box | null };

function areTablesCaptionedBelow(surroundings: Surroundings): boolean {
  const { captions, loose, page } = surroundings;
  const sides: TableSide[] = captions
    .filter((caption) => CAPTION_MAY_BE_ABOVE.test(caption.text))
    .map((caption) => ({
      caption,
      above: figureBeside(caption, { isAbove: true, candidates: loose }, surroundings),
      below: figureBeside(caption, { isAbove: false, candidates: loose }, surroundings),
    }));
  const aboveCount = sides.filter((side) => side.above !== null).length;
  const belowCount = sides.filter((side) => side.below !== null).length;
  if (aboveCount !== belowCount) return aboveCount > belowCount;
  const distanceDifference = ({ caption, above, below }: TableSide): number =>
    (above ? caption.box.y - bottomOf(above) : page.height) -
    (below ? below.y - bottomOf(caption.box) : page.height);
  return sides.reduce((sum, side) => sum + distanceDifference(side), 0) < 0;
}

type Captioned = { parts: Part[]; taken: Set<Block> };

function captionedParts(surroundings: Surroundings): Captioned {
  const tablesAreUp = areTablesCaptionedBelow(surroundings);
  const parts: Part[] = [];
  const taken = new Set<Block>();
  for (const caption of surroundings.captions) {
    const label = captionLabelOf(caption.text);
    const candidates = surroundings.loose.filter(
      (candidate) => !parts.some((part) => isWithin(candidate, part)),
    );
    const isAbove = CAPTION_MAY_BE_ABOVE.test(caption.text) ? tablesAreUp : true;
    const box =
      figureBeside(caption, { isAbove, candidates }, surroundings) ??
      figureBeside(caption, { isAbove: !isAbove, candidates }, surroundings);
    if (box === null) continue;
    taken.add(caption);
    parts.push({
      ...union([box, caption.box]),
      text: caption.text,
      label,
      drawn: true,
      caption: caption.box,
    });
  }
  return { parts, taken };
}

const DRAWING_MIN_WIDTH_PT = 36;
const DRAWING_MIN_HEIGHT_PT = 24;
const ABSORB_MAX_CHARACTERS = 1500;

function addFramedDrawings(
  parts: Part[],
  drawings: readonly Box[],
  blocks: readonly Block[],
  context: PageContext,
): void {
  for (const drawing of drawings) {
    if (drawing.width < DRAWING_MIN_WIDTH_PT || drawing.height < DRAWING_MIN_HEIGHT_PT) continue;
    if (parts.some((part) => isWithin(drawing, part))) continue;
    if (blocks.some((block) => isProse(block, context) && isWithin(block.box, drawing))) continue;
    parts.push({ ...drawing, text: "", label: "", drawn: true });
  }
}

const drawnPartAround = (parts: readonly Part[], box: Box): Part | undefined =>
  parts.find((part) => part.drawn && isWithin(box, part));

function absorbIntoDrawings(blocks: readonly Block[], { parts, taken }: Captioned): Block[] {
  for (const block of blocks) {
    const part = taken.has(block) ? undefined : drawnPartAround(parts, block.box);
    if (!part) continue;
    taken.add(block);
    if (part.text.length < ABSORB_MAX_CHARACTERS) part.text = `${part.text} ${block.text}`.trim();
  }
  return blocks.filter((block) => !taken.has(block));
}

const FORMULA_PIECE_MAX_WORDS = 4;
const STRAY_SIGN_MAX_CHARACTERS = 3;
const SAME_LEVEL_SHARE = 0.4;
const FORMULA_GAP_SHARE = 1.5;
const STRAY_RISE_SHARE = 0.5;

const isFormulaPiece = (block: Block, context: PageContext): boolean =>
  (block.text.match(/\p{L}{3,}/gu) ?? []).length <= FORMULA_PIECE_MAX_WORDS &&
  !isProse(block, context) &&
  !isHeading(block, context) &&
  captionLabelOf(block.text) === "";

type Fragment = { block: Block; number: string | undefined; isStray: boolean };

function canJoin(fragment: Fragment, other: Block, context: PageContext): boolean {
  const { block, number, isStray } = fragment;
  if (other === block || (!isStray && !isFormulaPiece(other, context))) return false;
  const lowest = Math.min(block.box.height, other.box.height);
  const gap = Math.max(block.box.x, other.box.x) - Math.min(rightOf(block.box), rightOf(other.box));
  if (sharedHeight(block.box, other.box) > SAME_LEVEL_SHARE * lowest) {
    if (number) return other.box.x < block.box.x && gap < context.page.width / 2;
    return gap < FORMULA_GAP_SHARE * context.usualSize;
  }
  const rise =
    Math.max(block.box.y, other.box.y) - Math.min(bottomOf(block.box), bottomOf(other.box));
  return (
    isStray && rise < STRAY_RISE_SHARE * context.usualSize && sharedWidth(block.box, other.box) > 0
  );
}

function joinedBlock(fragment: Fragment, host: Block): Block {
  const { block, number } = fragment;
  const [first, second] = host.box.x <= block.box.x ? [host, block] : [block, host];
  return {
    ...host,
    box: number ? host.box : union([host.box, block.box]),
    text: `${first.text} ${second.text}`,
    number: number ?? host.number ?? block.number,
  };
}

function mergeOnce(blocks: readonly Block[], context: PageContext): Block[] | null {
  for (const block of blocks) {
    if (!isFormulaPiece(block, context)) continue;
    const number = EQUATION_NUMBER.exec(block.text.trim())?.[1];
    const isStray = !number && block.text.replace(/\s/g, "").length <= STRAY_SIGN_MAX_CHARACTERS;
    const fragment: Fragment = { block, number, isStray };
    const host = blocks.find((other) => canJoin(fragment, other, context));
    if (!host) continue;
    const rest = blocks.filter((other) => other !== block && other !== host);
    return [...rest, joinedBlock(fragment, host)];
  }
  return null;
}

function mergedFormulas(blocks: Block[], context: PageContext): Block[] {
  let current = blocks;
  for (let next = mergeOnce(current, context); next; next = mergeOnce(current, context))
    current = next;
  return current;
}

function blockPart(block: Block, context: PageContext): Part {
  const formula =
    isFormulaPiece(block, context) && (block.number !== undefined || MATHS.test(block.text));
  const label = formula ? `Formula ${block.number ?? ""}`.trim() : "";
  return { ...block.box, text: block.text, label, drawn: false, formula };
}

function turnedParts(
  turned: readonly Box[],
  pieces: readonly Piece[],
  parts: readonly Part[],
): Part[] {
  return turned
    .filter((box) => !drawnPartAround(parts, box))
    .map((box) => {
      const words = pieces.filter((piece) => !piece.flat && isWithin(piece, box));
      return {
        ...box,
        text: words.map((piece) => piece.text).join(" "),
        label: "",
        drawn: false,
      };
    });
}

const TURNED_JOIN_GAP_PT = 2;

export function partsOf(pieces: readonly Piece[], drawings: readonly Box[], page: Box): Part[] {
  const flat = pieces.filter((piece) => piece.flat);
  const context: PageContext = { page, usualSize: usualSizeOf(flat) };
  const blocks = blocksOf(textLinesOf(flat));
  const turned = clustered(
    pieces.filter((piece) => !piece.flat),
    TURNED_JOIN_GAP_PT,
  );
  const captioned = captionedParts(surroundingsOf(blocks, drawings, turned, context));
  const { parts } = captioned;
  addFramedDrawings(parts, drawings, blocks, context);
  const remaining = absorbIntoDrawings(blocks, captioned);
  for (const block of mergedFormulas(remaining, context)) parts.push(blockPart(block, context));
  parts.push(...turnedParts(turned, pieces, parts));
  return parts.toSorted(
    (first, second) => first.width * first.height - second.width * second.height,
  );
}

const PART_GRAB_MARGIN_PT = 5;

export function partAt(parts: readonly Part[], x: number, y: number): Part | null {
  const near = (margin: number): Part | undefined =>
    parts.find((part) => holdsPoint(part, x, y, margin));
  return near(0) ?? near(PART_GRAB_MARGIN_PT) ?? null;
}
