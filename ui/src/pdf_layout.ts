// What a page of a PDF is made of, read from where its words and drawings are: paragraphs, headings, formulas, figures and
// tables with their captions. Pure, node checks it (tests/ui/pdf_layout.test.ts). Boxes are in points, from the top left.

export type Box = { x: number; y: number; w: number; h: number };
/** A run of words. `size`: its letters' height; `flat`: it is written from left to right; `font`: pdf.js's name for its font. */
export type Piece = Box & { text: string; size: number; flat: boolean; font?: string };
/** Something on a page that can be pointed at. `label`: how the document calls it ("Figure 1"), else ""; `drawn`: it is a
 *  figure, a table or a picture, whose words alone do not say what it shows; `caption`: where the words under or over it are;
 *  `formula`: it is one, named by its number. */
export type Part = Box & {
  text: string;
  label: string;
  drawn: boolean;
  caption?: Box;
  formula?: boolean;
};

/** A text run as pdf.js gives it (`getTextContent`). */
export type PdfTextRun = {
  str: string;
  transform: readonly number[];
  width: number;
  fontName?: string;
};
/** What a page draws, step by step, as pdf.js gives it (`getOperatorList`): the step's name and its arguments. */
export type PdfOperator = { name: string; args: unknown };

type Matrix = readonly number[];
const times = (a: Matrix, b: Matrix): Matrix => [
  a[0] * b[0] + a[2] * b[1],
  a[1] * b[0] + a[3] * b[1],
  a[0] * b[2] + a[2] * b[3],
  a[1] * b[2] + a[3] * b[3],
  a[0] * b[4] + a[2] * b[5] + a[4],
  a[1] * b[4] + a[3] * b[5] + a[5],
];

const right = (b: Box) => b.x + b.w;
const foot = (b: Box) => b.y + b.h;
const shared = (a0: number, a1: number, b0: number, b1: number) =>
  Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));
/** How far `a` and `b` lie side by side, and one above the other. */
const across = (a: Box, b: Box) => shared(a.x, right(a), b.x, right(b));
const down = (a: Box, b: Box) => shared(a.y, foot(a), b.y, foot(b));

export function union(boxes: readonly Box[]): Box {
  const x = Math.min(...boxes.map((b) => b.x));
  const y = Math.min(...boxes.map((b) => b.y));
  return { x, y, w: Math.max(...boxes.map(right)) - x, h: Math.max(...boxes.map(foot)) - y };
}

const around = (points: readonly (readonly [number, number])[]): Box => {
  const xs = points.map((p) => p[0]);
  const ys = points.map((p) => p[1]);
  const x = Math.min(...xs);
  const y = Math.min(...ys);
  return { x, y, w: Math.max(...xs) - x, h: Math.max(...ys) - y };
};

/** The page's words where they stand. `view`: the page's own transform to points from its top left. */
export function piecesOf(runs: readonly PdfTextRun[], view: Matrix): Piece[] {
  return runs.flatMap((r) => {
    if (r.str.trim() === "") return [];
    const m = times(view, r.transform);
    const size = Math.hypot(m[2], m[3]);
    const along = Math.hypot(m[0], m[1]);
    if (!(size > 0) || !(along > 0)) return [];
    const [dx, dy] = [(m[0] / along) * r.width, (m[1] / along) * r.width];
    const at = (up: number, end: 0 | 1) =>
      [m[4] + m[2] * up + dx * end, m[5] + m[3] * up + dy * end] as const;
    const box = around([at(-0.22, 0), at(-0.22, 1), at(0.78, 0), at(0.78, 1)]);
    const flat = m[0] > 0 && Math.abs(m[1]) < 0.02 * along;
    return [{ ...box, text: r.str, size, flat, font: r.fontName }];
  });
}

/** Boxes that touch, or nearly (`gap`), as one. */
function clustered(boxes: readonly Box[], gap: number): Box[] {
  let out: Box[] = [];
  for (const b of boxes) {
    let all = b;
    for (;;) {
      const near = out.filter(
        (o) =>
          o.x < right(all) + gap &&
          right(o) > all.x - gap &&
          o.y < foot(all) + gap &&
          foot(o) > all.y - gap,
      );
      if (near.length === 0) break;
      out = out.filter((o) => !near.includes(o));
      all = union([all, ...near]);
    }
    out.push(all);
  }
  return out;
}

const NUMBERS = (v: unknown): v is ArrayLike<number> =>
  typeof v === "object" && v !== null && typeof (v as ArrayLike<number>)[0] === "number";

/** Where the page draws: its pictures and lines, those that touch as one. A drawing as large as the page is its paper. */
export function drawingsOf(
  steps: readonly PdfOperator[],
  view: Matrix,
  page: Box,
  noPaint: number,
): Box[] {
  const out: Box[] = [];
  let m: Matrix = view;
  const kept: Matrix[] = [];
  const add = (x0: number, y0: number, x1: number, y1: number) => {
    const at = (x: number, y: number) =>
      [m[0] * x + m[2] * y + m[4], m[1] * x + m[3] * y + m[5]] as const;
    const b = around([at(x0, y0), at(x1, y0), at(x0, y1), at(x1, y1)]);
    const x = Math.max(b.x, page.x);
    const y = Math.max(b.y, page.y);
    const cut = { x, y, w: Math.min(right(b), page.w) - x, h: Math.min(foot(b), page.h) - y };
    if (cut.w >= 0 && cut.h >= 0 && cut.w * cut.h < 0.8 * page.w * page.h) out.push(cut);
  };
  for (const { name, args } of steps) {
    const a = Array.isArray(args) ? args : [];
    if (name === "save") kept.push(m);
    else if (name === "restore") m = kept.pop() ?? m;
    else if (name === "transform" && NUMBERS(a)) m = times(m, a as unknown as number[]);
    else if (name === "paintFormXObjectBegin") {
      kept.push(m);
      if (NUMBERS(a[0])) m = times(m, Array.from(a[0]));
    } else if (name === "paintFormXObjectEnd") m = kept.pop() ?? m;
    else if (name === "constructPath") {
      const box = a[2];
      if (a[0] !== noPaint && NUMBERS(box)) add(box[0], box[1], box[2], box[3]);
    } else if (/^paint.*(Image|Mask)/.test(name)) add(0, 0, 1, 1);
  }
  return clustered(out, 3);
}

type Line = Box & { text: string; size: number };
type Block = { lines: Line[]; box: Box; size: number; text: string; number?: string };

const median = (all: readonly number[], none: number): number =>
  all.length === 0 ? none : all.toSorted((a, b) => a - b)[Math.floor(all.length / 2)];

/** The runs that stand on one line with no gap as wide as a column's between them. */
function textLinesOf(pieces: readonly Piece[]): Line[] {
  const lines: Line[] = [];
  for (const p of pieces.toSorted((a, b) => a.x - b.x)) {
    let best: Line | null = null;
    let most = 0;
    for (const l of lines) {
      const gap = p.x - right(l);
      if (gap > 1.2 * Math.max(p.size, l.size) || gap < -2 * p.size) continue;
      const over = down(p, l) / Math.min(p.h, l.h);
      if (over > 0.45 && over > most) [best, most] = [l, over];
    }
    if (!best) {
      lines.push({ x: p.x, y: p.y, w: p.w, h: p.h, text: p.text, size: p.size });
      continue;
    }
    const apart = p.x - right(best) > 0.12 * p.size && !/\s$/.test(best.text);
    best.text += (apart && !/^\s/.test(p.text) ? " " : "") + p.text;
    if (p.size > best.size) {
      // the largest letters say where the line is: what is raised or lowered beside them does not
      best.y = p.y;
      best.h = p.h;
      best.size = p.size;
    }
    best.w = Math.max(right(best), right(p)) - best.x;
  }
  // a root or a sum sign hangs between two lines: it is no line of its own
  const signs = lines.filter((l) => l.text.trim().length < 3);
  return lines.filter((l) => {
    if (!signs.includes(l)) return true;
    const in_ = lines.find(
      (o) => !signs.includes(o) && across(l, o) > 0.9 * l.w && down(l, o) > 0.1 * l.h,
    );
    if (in_) in_.text += l.text;
    return !in_;
  });
}

const blockOf = (lines: Line[]): Block => ({
  lines,
  box: union(lines),
  size: median(
    lines.map((l) => l.size),
    0,
  ),
  text: lines
    .map((l) => l.text.trim())
    .join("\n")
    .replace(/(\p{Ll})-\n(?=\p{Ll})/gu, "$1") // a word cut at the end of a line
    .replaceAll("\n", " "),
});

const NAME =
  /^(fig(?:ure|\.)?|table|tab\.|algorithm|listing|scheme|chart|hình|bảng|biểu đồ|sơ đồ)\s*([A-Z]?\d+(?:[.-]\d+)*[a-z]?)(?!\w)/iu;
const TITLE = /^\s*(?:[.:|(–—-]|\p{Lu}|$)/u; // what follows the name in a caption; "Figure 1 shows" is a sentence
const TABLE = /^(tab|bảng|algorithm|listing)/i; // its caption may stand above it
const SECTION = /^(\d+(\.\d+)*|[A-Z](\.\d+)+)\.?\s+\p{Lu}/u;
const EQUATION = /^\(\s*([A-Z]?\d+(?:\.\d+)*[a-z]?)\s*\)$/;
const MATHS = /[=<>≤≥≈∈∑∏∫√±∝]/;

/** "Figure 1", when the words are its caption; else "". */
const named = (text: string): string => {
  const m = NAME.exec(text);
  if (!m || !TITLE.test(text.slice(m[0].length))) return "";
  const word = m[1].replace(/^fig\.?$/i, "Figure").replace(/^tab\.$/i, "Table");
  return `${word[0].toUpperCase()}${word.slice(1).toLowerCase()} ${m[2]}`;
};

/** Lines that follow each other as a paragraph's do: a wider gap, other letters or an indent begin another. */
function blocksOf(lines: readonly Line[]): Block[] {
  const sorted = lines.toSorted((a, b) => a.y - b.y || a.x - b.x);
  const fits = (l: Line, above: Line) =>
    across(l, above) > 0.5 * Math.min(l.w, above.w) &&
    Math.abs(l.size - above.size) < 0.12 * Math.max(l.size, above.size);
  const gaps: number[] = [];
  sorted.forEach((l, i) => {
    const next = sorted.slice(i + 1).find((n) => n.y > l.y + 0.5 * l.h && across(n, l) > 0);
    if (next && fits(next, l) && next.y - foot(l) < 1.5 * l.size)
      gaps.push((next.y - foot(l)) / l.size);
  });
  const usual = median(gaps, 0.2);
  const blocks: Line[][] = [];
  for (const l of sorted) {
    const at = blocks.findLast((b) => {
      const last = b[b.length - 1];
      const gap = (l.y - foot(last)) / l.size;
      if (gap > usual + 0.35 || gap < -0.5 || !fits(l, last)) return false;
      const shift = (l.x - last.x) / l.size;
      const short = right(last) < Math.max(...b.map(right), right(l)) - 2 * l.size;
      if (shift > 0.7 && (b.length > 1 || short))
        return Math.abs(l.x - b[0].x) < 0.1 * l.size && b.length === 1;
      return !(shift < -0.7 && b.length > 1);
    });
    // the last words in a figure are no part of the caption under it
    const labels = at && named(l.text) !== "" && at.reduce((n, o) => n + o.text.length, 0) < 40;
    if (at && !labels) at.push(l);
    else blocks.push([l]);
  }
  return blocks.map(blockOf);
}

/** Everything on the page that can be pointed at, the smallest first where two overlap. */
export function partsOf(pieces: readonly Piece[], drawings: readonly Box[], page: Box): Part[] {
  const flat = pieces.filter((p) => p.flat);
  const letters = new Map<number, number>();
  for (const p of flat) {
    const size = Math.round(p.size * 2) / 2;
    letters.set(size, (letters.get(size) ?? 0) + p.text.length);
  }
  const usual = [...letters].reduce((a, b) => (b[1] > a[1] ? b : a), [10, 0])[0];
  let blocks = blocksOf(textLinesOf(flat));
  const near = (b: Block) => Math.abs(b.size - usual) < 0.15 * usual;
  const prose = (b: Block) => {
    const each = b.text.length / b.lines.length;
    const left = median(
      b.lines.map((l) => l.x),
      0,
    );
    // the cells of a column are centred: they start anywhere
    if (b.lines.filter((l) => Math.abs(l.x - left) < l.size).length < 0.6 * b.lines.length)
      return false;
    return near(b) && b.text.length > 60 && each > 28 && /\p{Ll}{3}/u.test(b.text);
  };
  const heading = (b: Block) =>
    b.lines.length < 4 &&
    b.box.x < page.w * 0.7 &&
    (SECTION.test(b.text) || b.size > usual * 1.15) &&
    b.text.length < 160;
  const within = (b: Box, all: Box) =>
    across(b, all) >= 0.6 * b.w && down(b, all) >= 0.6 * b.h && b.w * b.h <= all.w * all.h;
  const turned = clustered(
    pieces.filter((p) => !p.flat),
    2,
  );

  const captions = blocks.filter((b) => named(b.text) !== "");
  const inDrawing = (b: Block) => drawings.some((d) => d.h > 40 && within(b.box, d));
  const walls = blocks.filter(
    (b) => prose(b) || captions.includes(b) || (heading(b) && !inDrawing(b)),
  );
  // what may belong to a figure: not the line that runs over or under every page
  const loose = [
    ...drawings,
    ...turned,
    ...blocks.filter((b) => !walls.includes(b)).map((b) => b.box),
  ].filter((b) => foot(b) > 0.065 * page.h && b.y < 0.95 * page.h);
  const parts: Part[] = [];
  const taken = new Set<Block>();

  /** What stands between the caption and the next words above it (`up`) or below it. */
  const beside = (c: Block, up: boolean, all: readonly Box[]): Box | null => {
    let found: Box[] = [];
    let wide: Box = c.box;
    for (let turn = 0; turn < 4; turn++) {
      const ends = walls
        .filter((w) => w !== c && across(w.box, wide) > 0.15 * Math.min(w.box.w, wide.w))
        .filter((w) => !found.some((f) => within(w.box, f)));
      const from = up
        ? Math.max(0, ...ends.map((w) => foot(w.box)).filter((y) => y <= c.box.y + 2))
        : foot(c.box) - 2;
      const to = up
        ? c.box.y + 2
        : Math.min(page.h, ...ends.map((w) => w.box.y).filter((y) => y >= foot(c.box) - 2));
      const next = all.filter((b) => {
        const middle = b.y + b.h / 2;
        return (
          middle > from &&
          middle < to &&
          across(b, wide) > 0 &&
          down(b, { ...b, y: from, h: to - from }) >= 0.6 * b.h
        );
      });
      if (next.length === found.length) break;
      found = next;
      wide = union([c.box, ...found]);
    }
    // a line of words that stands apart from all the rest (an address, a page's head) is not the figure's
    const kept = found.filter(
      (b) =>
        b.h > 1.5 * usual ||
        found.some((o) => o !== b && o.y < foot(b) + 2 * usual && foot(o) > b.y - 2 * usual),
    );
    if (kept.length === 0) return null;
    const box = union(kept);
    return box.h > 14 && box.w > 40 ? box : null;
  };
  // the tables of a page have their captions on one side: the one where most of them stand next to something
  const sides = captions
    .filter((c) => TABLE.test(c.text))
    .map((c) => ({ c, above: beside(c, true, loose), below: beside(c, false, loose) }));
  const count = (side: "above" | "below") => sides.filter((s) => s[side] !== null).length;
  const far = (s: (typeof sides)[number]) =>
    (s.above ? s.c.box.y - foot(s.above) : page.h) - (s.below ? s.below.y - foot(s.c.box) : page.h);
  const up =
    count("above") !== count("below")
      ? count("above") > count("below")
      : sides.reduce((sum, s) => sum + far(s), 0) < 0;
  for (const c of captions) {
    const label = named(c.text);
    const all = loose.filter((b) => !parts.some((p) => within(b, p)));
    const first = TABLE.test(c.text) ? up : true;
    const box = beside(c, first, all) ?? beside(c, !first, all);
    if (box === null) continue; // the words say "Figure 2 shows", or it was drawn in a way that is not seen
    taken.add(c);
    parts.push({ ...union([box, c.box]), text: c.text, label, drawn: true, caption: c.box });
  }
  for (const d of drawings) {
    if (d.w < 36 || d.h < 24 || parts.some((p) => within(d, p))) continue;
    if (blocks.some((b) => prose(b) && within(b.box, d))) continue; // a frame around words
    parts.push({ ...d, text: "", label: "", drawn: true });
  }
  const inside = (b: Box) => parts.find((p) => p.drawn && within(b, p));
  for (const b of blocks) {
    const p = taken.has(b) ? undefined : inside(b.box);
    if (!p) continue;
    taken.add(b);
    if (p.text.length < 1500) p.text = `${p.text} ${b.text}`.trim();
  }
  blocks = blocks.filter((b) => !taken.has(b));

  // a formula comes in pieces: what stands beside it on its line, its number, and stray signs go together
  const small = (b: Block) =>
    (b.text.match(/\p{L}{3,}/gu) ?? []).length < 5 &&
    !prose(b) &&
    !heading(b) &&
    named(b.text) === "";
  for (let again = true; again; ) {
    again = false;
    for (const b of blocks) {
      if (!small(b)) continue;
      const number = EQUATION.exec(b.text.trim())?.[1];
      const tiny = !number && b.text.replace(/\s/g, "").length < 4;
      const to = blocks.find((o) => {
        if (o === b || (!tiny && !small(o))) return false;
        const level = down(b.box, o.box) > 0.4 * Math.min(b.box.h, o.box.h);
        const gap = Math.max(b.box.x, o.box.x) - Math.min(right(b.box), right(o.box));
        if (level) return number ? o.box.x < b.box.x && gap < page.w / 2 : gap < 1.5 * usual;
        const rise = Math.max(b.box.y, o.box.y) - Math.min(foot(b.box), foot(o.box));
        return tiny && rise < 0.5 * usual && across(b.box, o.box) > 0;
      });
      if (!to) continue;
      const [first, second] = to.box.x <= b.box.x ? [to, b] : [b, to];
      // its number stands at the edge of the column: it names the formula and is no part of its box
      const box = number ? to.box : union([to.box, b.box]);
      const both = {
        ...to,
        box,
        text: `${first.text} ${second.text}`,
        number: number ?? to.number ?? b.number,
      };
      blocks = [...blocks.filter((o) => o !== b && o !== to), both];
      again = true;
      break;
    }
  }
  for (const b of blocks) {
    const formula = small(b) && (b.number !== undefined || MATHS.test(b.text));
    const label = formula ? `Formula ${b.number ?? ""}`.trim() : "";
    parts.push({ ...b.box, text: b.text, label, drawn: false, formula });
  }
  for (const t of turned) {
    if (inside(t)) continue;
    const words = pieces.filter((p) => !p.flat && within(p, t)).map((p) => p.text);
    parts.push({ ...t, text: words.join(" "), label: "", drawn: false });
  }
  return parts.toSorted((a, b) => a.w * a.h - b.w * b.h);
}

/** The part at a point: the smallest that holds it, or one a few points away. */
export function partAt(parts: readonly Part[], x: number, y: number): Part | null {
  const holds = (by: number) =>
    parts.find((p) => x >= p.x - by && x <= right(p) + by && y >= p.y - by && y <= foot(p) + by);
  return holds(0) ?? holds(5) ?? null;
}
