import type { FigureMark } from "../../src/core/wire.ts";
import type { Size, Spot } from "./canvas_view.ts";

export type Pen = "text" | "arrow" | "rect" | "oval" | "pen";
export const PENS: Readonly<Record<Pen, string>> = {
  text: "Write on it",
  arrow: "Draw an arrow",
  rect: "Draw a box",
  oval: "Draw an oval",
  pen: "Draw by hand",
};

export const RED: string = "#c23a2c";
export const COLOURS: Readonly<Record<string, string>> = {
  Red: RED,
  Orange: "#dd6410",
  Green: "#1b7f42",
  Teal: "#0a8fa1",
  Blue: "#2472e0",
  Grey: "#6b655a",
};

export type TextMark = Extract<FigureMark, { k: "text" }>;

export const TEXT_LINE_HEIGHT = 1.3;
export const TEXT_HALO_RATIO = 5;
const LINE_WIDTHS_PER_SIDE = 280;
const FONT_SIZES_PER_SIDE = 42;
const SLIGHT_LENGTHS_PER_SIDE = 100;
const SHORTEST_FREEHAND_POINTS = 3;
const ARROW_BARB_LINE_WIDTHS = 5;
const ARROW_BARB_ANGLE = 0.5;

const longestSide = (size: Size): number => Math.max(size.width, size.height);
export const lineOf = (size: Size): number => longestSide(size) / LINE_WIDTHS_PER_SIDE;
export const fontOf = (size: Size): number => longestSide(size) / FONT_SIZES_PER_SIDE;

export function startMark(pen: Pen, spot: Spot): FigureMark {
  if (pen === "text") return { k: pen, c: RED, x: spot.x, y: spot.y, t: "Note" };
  if (pen === "pen") return { k: pen, c: RED, p: [[spot.x, spot.y]] };
  return { k: pen, c: RED, x: spot.x, y: spot.y, x2: spot.x, y2: spot.y };
}

export const extendMark = (mark: FigureMark, point: Spot): FigureMark => {
  if (mark.k === "pen") return { ...mark, p: [...mark.p, [point.x, point.y]] };
  return mark.k === "text" ? mark : { ...mark, x2: point.x, y2: point.y };
};

export const isAccidentalMark = (mark: FigureMark, size: Size): boolean => {
  if (mark.k === "pen") return mark.p.length < SHORTEST_FREEHAND_POINTS;
  if (mark.k === "text") return false;
  const length = Math.hypot((mark.x2 - mark.x) * size.width, (mark.y2 - mark.y) * size.height);
  return length < longestSide(size) / SLIGHT_LENGTHS_PER_SIDE;
};

export const moveMark = (mark: FigureMark, offsetX: number, offsetY: number): FigureMark => {
  if (mark.k === "pen") return { ...mark, p: mark.p.map(([x, y]) => [x + offsetX, y + offsetY]) };
  if (mark.k === "text") return { ...mark, x: mark.x + offsetX, y: mark.y + offsetY };
  return {
    ...mark,
    x: mark.x + offsetX,
    y: mark.y + offsetY,
    x2: mark.x2 + offsetX,
    y2: mark.y2 + offsetY,
  };
};

const roundToHundredths = (value: number): number => Math.round(value * 100) / 100;
const pointText = (x: number, y: number): string =>
  `${roundToHundredths(x)},${roundToHundredths(y)}`;

type Ends = { x: number; y: number; x2: number; y2: number };

const rectPath = ({ x, y, x2, y2 }: Ends): string =>
  `M${pointText(x, y)}H${roundToHundredths(x2)}V${roundToHundredths(y2)}H${roundToHundredths(x)}Z`;

function ovalPath({ x, y, x2, y2 }: Ends): string {
  const radiusX = Math.abs(x2 - x) / 2;
  const radiusY = Math.abs(y2 - y) / 2;
  const arc = `A${pointText(radiusX, radiusY)} 0 1 0 `;
  const middle = (y + y2) / 2;
  const left = pointText((x + x2) / 2 - radiusX, middle);
  const right = pointText((x + x2) / 2 + radiusX, middle);
  return `M${left}${arc}${right}${arc}${left}Z`;
}

function arrowPath({ x, y, x2, y2 }: Ends, lineWidth: number): string {
  const angle = Math.atan2(y2 - y, x2 - x);
  const length = lineWidth * ARROW_BARB_LINE_WIDTHS;
  const barb = (offset: number): string =>
    pointText(x2 - length * Math.cos(angle + offset), y2 - length * Math.sin(angle + offset));
  const head = pointText(x2, y2);
  return `M${pointText(x, y)}L${head}M${barb(ARROW_BARB_ANGLE)}L${head}L${barb(-ARROW_BARB_ANGLE)}`;
}

export function pathOf(mark: FigureMark, size: Size): string {
  if (mark.k === "text") return "";
  if (mark.k === "pen")
    return `M${mark.p.map(([x, y]) => pointText(x * size.width, y * size.height)).join("L")}`;
  const ends: Ends = {
    x: mark.x * size.width,
    y: mark.y * size.height,
    x2: mark.x2 * size.width,
    y2: mark.y2 * size.height,
  };
  if (mark.k === "rect") return rectPath(ends);
  return mark.k === "oval" ? ovalPath(ends) : arrowPath(ends, lineOf(size));
}
