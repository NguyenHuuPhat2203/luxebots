// What the human draws on a picture of the Canvas: pure, no React and no DOM, so node checks it (tests/ui/picture_marks.test.ts). A place is
// a share of the picture's width and height, as a note's is.
import type { FigureMark } from "../../src/core/wire.ts";
import type { Size, Spot } from "./canvas_view.ts";

/** What is drawn with: `area` picks the points of a chart, the others leave a mark. */
export type Pen = "text" | "arrow" | "rect" | "oval" | "pen";
export const PENS: Readonly<Record<Pen, string>> = {
  text: "Write on it",
  arrow: "Draw an arrow",
  rect: "Draw a box",
  oval: "Draw an oval",
  pen: "Draw by hand",
};

export const RED = "#c23a2c";
/** What a part or a mark can be coloured with, by name. */
export const COLOURS: Readonly<Record<string, string>> = {
  Red: RED,
  Orange: "#dd6410",
  Green: "#1b7f42",
  Teal: "#0a8fa1",
  Blue: "#2472e0",
  Grey: "#6b655a",
};

const side = (s: Size) => Math.max(s.w, s.h);
/** How thick a line is and how large the words are on a picture of this size, in its pixels. */
export const lineOf = (s: Size) => side(s) / 280;
export const fontOf = (s: Size) => side(s) / 42;

/** A mark begun at `at`; words are there at once, the others grow with `grown`. */
export function begun(pen: Pen, at: Spot): FigureMark {
  if (pen === "text") return { k: pen, c: RED, x: at.x, y: at.y, t: "Note" };
  if (pen === "pen") return { k: pen, c: RED, p: [[at.x, at.y]] };
  return { k: pen, c: RED, x: at.x, y: at.y, x2: at.x, y2: at.y };
}

export const grown = (m: FigureMark, to: Spot): FigureMark =>
  m.k === "pen"
    ? { ...m, p: [...m.p, [to.x, to.y]] }
    : m.k === "text"
      ? m
      : { ...m, x2: to.x, y2: to.y };

/** Too small to be meant: a click with a pen in the hand. */
export const slight = (m: FigureMark, s: Size): boolean =>
  m.k === "pen"
    ? m.p.length < 3
    : m.k !== "text" && Math.hypot((m.x2 - m.x) * s.w, (m.y2 - m.y) * s.h) < side(s) / 100;

export const shifted = (m: FigureMark, dx: number, dy: number): FigureMark =>
  m.k === "pen"
    ? { ...m, p: m.p.map(([x, y]) => [x + dx, y + dy]) }
    : m.k === "text"
      ? { ...m, x: m.x + dx, y: m.y + dy }
      : { ...m, x: m.x + dx, y: m.y + dy, x2: m.x2 + dx, y2: m.y2 + dy };

const round2 = (n: number) => Math.round(n * 100) / 100;

/** The line of a mark on a picture of this size, as an SVG path; "" for words. */
export function pathOf(m: FigureMark, s: Size): string {
  if (m.k === "text") return "";
  if (m.k === "pen")
    return `M${m.p.map(([x, y]) => `${round2(x * s.w)},${round2(y * s.h)}`).join("L")}`;
  const [x, y, a, b] = [m.x * s.w, m.y * s.h, m.x2 * s.w, m.y2 * s.h];
  if (m.k === "rect") return `M${round2(x)},${round2(y)}H${round2(a)}V${round2(b)}H${round2(x)}Z`;
  if (m.k === "oval") {
    const [rx, ry] = [Math.abs(a - x) / 2, Math.abs(b - y) / 2];
    const arc = `A${round2(rx)},${round2(ry)} 0 1 0 `;
    const [left, right, mid] = [
      round2((x + a) / 2 - rx),
      round2((x + a) / 2 + rx),
      round2((y + b) / 2),
    ];
    return `M${left},${mid}${arc}${right},${mid}${arc}${left},${mid}Z`;
  }
  const turn = Math.atan2(b - y, a - x);
  const long = lineOf(s) * 5;
  const barb = (d: number) =>
    `${round2(a - long * Math.cos(turn + d))},${round2(b - long * Math.sin(turn + d))}`;
  return (
    "M" +
    round2(x) +
    "," +
    round2(y) +
    "L" +
    round2(a) +
    "," +
    round2(b) +
    "M" +
    barb(0.5) +
    "L" +
    round2(a) +
    "," +
    round2(b) +
    "L" +
    barb(-0.5)
  );
}
