import { parsedJson } from "./format.ts";

export type Box = { x: number; y: number; w: number; h: number };
export type Room = { w: number; h: number };

const TOP_BAR_PX: number = 52;
const WINDOW_MARGIN_PX: number = 8;

const between = (value: number, lowest: number, highest: number): number =>
  Math.max(lowest, Math.min(value, highest));

export function fitBox(box: Box, page: Room): Box {
  const width: number = Math.min(box.w, page.w - 2 * WINDOW_MARGIN_PX);
  const height: number = Math.min(box.h, page.h - TOP_BAR_PX - WINDOW_MARGIN_PX);
  return {
    w: width,
    h: height,
    x: between(box.x, WINDOW_MARGIN_PX, page.w - width - WINDOW_MARGIN_PX),
    y: between(box.y, TOP_BAR_PX, page.h - height - WINDOW_MARGIN_PX),
  };
}

export const centred = (size: Room, page: Room): Box =>
  fitBox(
    { ...size, x: (page.w - size.w) / 2, y: TOP_BAR_PX + (page.h - TOP_BAR_PX - size.h) / 2 },
    page,
  );

const isBox = (value: unknown): value is Box => {
  if (typeof value !== "object" || value === null) return false;
  const { x, y, w: width, h: height } = value as Partial<Box>;
  return [x, y, width, height].every(Number.isFinite) && Number(width) > 0 && Number(height) > 0;
};

export function readBox(raw: string | null): Box | null {
  const saved: unknown = parsedJson(raw ?? "null");
  if (!isBox(saved)) return null;
  const { x, y, w: width, h: height } = saved;
  return { x, y, w: width, h: height };
}

export const TASK_LIST_WIDTH: {
  readonly start: 324;
  readonly least: 230;
  readonly most: 560;
} = { start: 324, least: 230, most: 560 } as const;

export const sideWidth = (width: number): number =>
  Number.isFinite(width)
    ? Math.round(between(width, TASK_LIST_WIDTH.least, TASK_LIST_WIDTH.most))
    : TASK_LIST_WIDTH.start;
