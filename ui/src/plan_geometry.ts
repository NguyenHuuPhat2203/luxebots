import type { Place } from "./plan_graph.ts";

export const BOX_WIDTH_PX = 200;
export const BOX_HEIGHT_PX = 64;
export const COLUMN_GAP_PX = 56;
export const ROW_GAP_PX = 16;
export const PADDING_X_PX = 28;
export const PADDING_Y_PX = 12;
const HALF_GAP_PX: number = COLUMN_GAP_PX / 2;

export type Point = { readonly x: number; readonly y: number };
export type Size = { readonly width: number; readonly height: number };
export type Curve = { readonly path: string; readonly middle: Point; readonly end: Point };
export type Ends = { readonly from: Place; readonly to: Place };

const spanOf = (count: number, size: number, gap: number): number =>
  count > 0 ? count * size + (count - 1) * gap : 0;

export function canvasSize({ columns, rows }: { columns: number; rows: number }): Size {
  return {
    width: 2 * PADDING_X_PX + spanOf(columns, BOX_WIDTH_PX, COLUMN_GAP_PX),
    height: 2 * PADDING_Y_PX + spanOf(rows, BOX_HEIGHT_PX, ROW_GAP_PX),
  };
}

export function cornerOf(place: Place): Point {
  return {
    x: PADDING_X_PX + place.column * (BOX_WIDTH_PX + COLUMN_GAP_PX),
    y: PADDING_Y_PX + place.row * (BOX_HEIGHT_PX + ROW_GAP_PX),
  };
}

export function outletOf(place: Place): Point {
  const corner = cornerOf(place);
  return { x: corner.x + BOX_WIDTH_PX, y: corner.y + BOX_HEIGHT_PX / 2 };
}

function inletOf(place: Place): Point {
  const corner = cornerOf(place);
  return { x: corner.x, y: corner.y + BOX_HEIGHT_PX / 2 };
}

function bend(start: Point, end: Point): string {
  return `C${start.x + HALF_GAP_PX} ${start.y} ${end.x - HALF_GAP_PX} ${end.y} ${end.x} ${end.y}`;
}

export function arrowCurve(ends: Ends): Curve {
  const start = outletOf(ends.from);
  const end = inletOf(ends.to);
  const isLong = ends.to.column - ends.from.column > 1;
  const channelY = isLong ? cornerOf(ends.from).y + BOX_HEIGHT_PX + ROW_GAP_PX / 2 : start.y;
  const turn = { x: end.x - COLUMN_GAP_PX, y: channelY };
  const lead = isLong
    ? `${bend(start, { x: start.x + COLUMN_GAP_PX, y: channelY })} H${turn.x} `
    : "";
  const last = isLong ? turn : start;
  return {
    path: `M${start.x} ${start.y} ${lead}${bend(last, end)}`,
    middle: { x: end.x - HALF_GAP_PX, y: (last.y + end.y) / 2 },
    end,
  };
}

export function turnPath(ends: Ends): string {
  if (ends.from.column > ends.to.column) return turnPath({ from: ends.to, to: ends.from });
  if (ends.from.column < ends.to.column) return arrowCurve(ends).path;
  const start = inletOf(ends.from);
  const end = inletOf(ends.to);
  const controlX = start.x - HALF_GAP_PX;
  return `M${start.x} ${start.y} C${controlX} ${start.y} ${controlX} ${end.y} ${end.x} ${end.y}`;
}
