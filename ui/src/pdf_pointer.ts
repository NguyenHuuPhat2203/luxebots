import type { Box } from "./pdf_layout.ts";
import type { PageSize } from "./pdf_spots.ts";
import type { PdfSelection, PdfQuestionTarget, Sheet } from "./pdf_words.ts";

export const CLICK_TOLERANCE_PX: number = 4;
const MIN_BOX_POINTS: number = 4;

export type PointerPoint = { readonly clientX: number; readonly clientY: number };
export type PagePoint = { page: number; x: number; y: number; isOnPage: boolean };
export type BoxPick = { page: number; box: Box };
export type Picked = PdfSelection | BoxPick;

export type PageLayout = {
  readonly tops: readonly number[];
  readonly sizes: readonly PageSize[];
  readonly pageLeft: (size: PageSize) => number;
  readonly scale: number;
};

export type RootCorner = { readonly left: number; readonly top: number };

export function pointOnPage(
  pointer: PointerPoint,
  corner: RootCorner,
  layout: PageLayout,
): PagePoint {
  const { tops, sizes, pageLeft, scale } = layout;
  const down = pointer.clientY - corner.top;
  const i = Math.max(
    0,
    tops.findLastIndex((top, n) => n < sizes.length && top <= down),
  );
  const size = sizes[i];
  const x = (pointer.clientX - corner.left - pageLeft(size)) / scale;
  const y = (down - tops[i]) / scale;
  const isOnPage = x >= 0 && x <= size.width && y >= 0 && y <= size.height;
  return { page: i + 1, x, y, isOnPage };
}

export function boxBetween(
  from: { page: number; x: number; y: number },
  end: PagePoint,
  size: PageSize,
): Box {
  let endY = end.y;
  if (end.page < from.page) endY = 0;
  if (end.page > from.page) endY = size.height;
  const x = Math.max(0, Math.min(from.x, end.x));
  const y = Math.max(0, Math.min(from.y, endY));
  return {
    x,
    y,
    width: Math.min(size.width, Math.max(from.x, end.x)) - x,
    height: Math.min(size.height, Math.max(from.y, endY)) - y,
  };
}

export const isTooSmall = (box: Box): boolean =>
  box.width < MIN_BOX_POINTS || box.height < MIN_BOX_POINTS;

export function boxTarget(pick: BoxPick, sheet: Sheet | undefined): PdfQuestionTarget {
  const { page, box } = pick;
  const inside = (sheet?.words ?? []).filter((word) => {
    const middleX = word.x + word.width / 2;
    const middleY = word.y + word.height / 2;
    const isAcross = middleX > box.x && middleX < box.x + box.width;
    return isAcross && middleY > box.y && middleY < box.y + box.height;
  });
  const text = inside.map((word) => word.text).join(" ");
  const label = "Marked area";
  return { page, box, marks: null, label, text, around: "", picture: box };
}

export function samePick(one: PdfSelection | null, other: PdfSelection | null): boolean {
  if (one === null || other === null) return one === other;
  if ("from" in one)
    return (
      "from" in other &&
      one.from.page === other.from.page &&
      one.from.i === other.from.i &&
      one.end.page === other.end.page &&
      one.end.i === other.end.i
    );
  return "part" in other && one.page === other.page && one.part === other.part;
}
