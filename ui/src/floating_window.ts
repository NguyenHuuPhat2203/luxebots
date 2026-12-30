import { parsedJson } from "./format.ts";

export type Room = { width: number; height: number };
export type Box = Room & { x: number; y: number };
type SavedBox = { x: number; y: number; w: number; h: number };

const TOP_BAR_PX: number = 52;
const WINDOW_MARGIN_PX: number = 8;

const between = (value: number, lowest: number, highest: number): number =>
  Math.max(lowest, Math.min(value, highest));

export function fitBox(box: Box, page: Room): Box {
  const width: number = Math.min(box.width, page.width - 2 * WINDOW_MARGIN_PX);
  const height: number = Math.min(box.height, page.height - TOP_BAR_PX - WINDOW_MARGIN_PX);
  return {
    width,
    height,
    x: between(box.x, WINDOW_MARGIN_PX, page.width - width - WINDOW_MARGIN_PX),
    y: between(box.y, TOP_BAR_PX, page.height - height - WINDOW_MARGIN_PX),
  };
}

export const centred = (size: Room, page: Room): Box =>
  fitBox(
    {
      ...size,
      x: (page.width - size.width) / 2,
      y: TOP_BAR_PX + (page.height - TOP_BAR_PX - size.height) / 2,
    },
    page,
  );

const isSavedBox = (value: unknown): value is SavedBox => {
  if (typeof value !== "object" || value === null) return false;
  const { x, y, w: width, h: height } = value as Partial<SavedBox>;
  return [x, y, width, height].every(Number.isFinite) && Number(width) > 0 && Number(height) > 0;
};

export function readBox(raw: string | null): Box | null {
  const saved: unknown = parsedJson(raw ?? "null");
  if (!isSavedBox(saved)) return null;
  const { x, y, w: width, h: height } = saved;
  return { x, y, width, height };
}

export const savedBox = ({ x, y, width, height }: Box): string =>
  JSON.stringify({ x, y, w: width, h: height });

export const TASK_LIST_WIDTH: {
  readonly start: 324;
  readonly least: 230;
  readonly most: 560;
} = { start: 324, least: 230, most: 560 } as const;

export const sideWidth = (width: number): number =>
  Number.isFinite(width)
    ? Math.round(between(width, TASK_LIST_WIDTH.least, TASK_LIST_WIDTH.most))
    : TASK_LIST_WIDTH.start;
