// Where a window inside the page sits, and how wide the left column is: pure, checked by tests/ui/floating_window.test.ts.

/** A window's place and size, in px. */
export type Box = { x: number; y: number; w: number; h: number };
export type Room = { w: number; h: number };

/** The bar over the page, which a window never covers (its height is the first row of `.app`), and the gap kept at an edge. */
const TOP = 52;
const EDGE = 8;

/** `box` moved and cut so that all of it is in the page. */
export function fitBox(box: Box, page: Room): Box {
  const w = Math.min(box.w, page.w - 2 * EDGE);
  const h = Math.min(box.h, page.h - TOP - EDGE);
  const between = (at: number, from: number, to: number) => Math.max(from, Math.min(at, to));
  return {
    w,
    h,
    x: between(box.x, EDGE, page.w - w - EDGE),
    y: between(box.y, TOP, page.h - h - EDGE),
  };
}

/** A window of `size` in the middle of the page. */
export const centred = (size: Room, page: Room): Box =>
  fitBox({ ...size, x: (page.w - size.w) / 2, y: TOP + (page.h - TOP - size.h) / 2 }, page);

/** The box saved as text; null: none was, or it is none. */
export function readBox(raw: string | null): Box | null {
  try {
    const { x, y, w, h } = JSON.parse(raw ?? "null") ?? {};
    return [x, y, w, h].every(Number.isFinite) && w > 0 && h > 0 ? { x, y, w, h } : null;
  } catch {
    return null;
  }
}

/** The left column's width: as it starts, and how far it goes. */
export const TASK_LIST_WIDTH = { start: 324, least: 230, most: 560 } as const;
export const sideWidth = (px: number) =>
  Number.isFinite(px)
    ? Math.round(Math.max(TASK_LIST_WIDTH.least, Math.min(px, TASK_LIST_WIDTH.most)))
    : TASK_LIST_WIDTH.start;
