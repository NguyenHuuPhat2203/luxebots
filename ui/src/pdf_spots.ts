import type { PdfSpot } from "../../src/core/wire.ts";
import type { Box } from "./pdf_layout.ts";
import { labelOf, type Thread } from "./pdf_questions.ts";
import type { Mark, PdfQuestionTarget } from "./pdf_words.ts";

export type PageSize = { readonly width: number; readonly height: number };
export type AskedThread = Thread & { marks: Mark[] };
export type PagePin = {
  readonly thread: string;
  readonly questionNumber: number;
  readonly box: Box;
  readonly label: string;
  readonly works: boolean;
};
export type PageWindow = { readonly page: number; readonly first: number; readonly last: number };

export const PAGE_GAP_PX: number = 14;
const MAX_QUOTE_CHARS: number = 10_000;
const MAX_MARKED_LINES: number = 400;
const SAME_PLACE_TOLERANCE: number = 0.002;
const SHARE_DECIMALS: number = 4;
const SHOWN_PAGE_SHARE_OF_VIEW: number = 0.3;
const OVERSCAN_ABOVE_VIEWS: number = 0.7;
const OVERSCAN_BELOW_VIEWS: number = 1.7;
const TALK_CARD_WIDTH_PX: number = 400;
const TALK_CARD_EDGE_PX: number = 12;
const TALK_CARD_BELOW_PX: number = 10;
const MIN_TALK_CARD_HEIGHT_PX: number = 260;
const TALK_CARD_VIEW_MARGIN_PX: number = 60;
const TALK_CARD_HEIGHT_SHARE: number = 0.75;

export const clampShare = (value: number): number => Math.min(1, Math.max(0, value));

export const boxOn = (spot: Pick<PdfSpot, "box">, size: PageSize): Box => ({
  x: spot.box[0] * size.width,
  y: spot.box[1] * size.height,
  width: spot.box[2] * size.width,
  height: spot.box[3] * size.height,
});

const rounded = (value: number): number => Number(clampShare(value).toFixed(SHARE_DECIMALS));

export const sharesOf = (box: Box, size: PageSize): PdfSpot["box"] => [
  rounded(box.x / size.width),
  rounded(box.y / size.height),
  rounded(box.width / size.width),
  rounded(box.height / size.height),
];

export const marksIn = (spot: PdfSpot, sizes: readonly PageSize[]): Mark[] =>
  (spot.marks ?? [[spot.page, ...spot.box] as const]).flatMap(([page, ...box]) =>
    sizes[page - 1] ? [{ page, box: boxOn({ box }, sizes[page - 1]) }] : [],
  );

const placeNumbers = (spot: PdfSpot): number[] => [
  spot.page,
  ...spot.box,
  ...(spot.marks ?? []).flat(),
];

export const placeKey = (spot: PdfSpot): string => placeNumbers(spot).join();

export const samePlace = (one: PdfSpot, other: PdfSpot): boolean => {
  const first = placeNumbers(one);
  const second = placeNumbers(other);
  return (
    first.length === second.length &&
    first.every((value, i) => Math.abs(value - second[i]) < SAME_PLACE_TOLERANCE)
  );
};

const capQuote = (text: string): string =>
  text.length > MAX_QUOTE_CHARS ? `${text.slice(0, MAX_QUOTE_CHARS)}…` : text;

export type ChosenSpot = {
  readonly thread: string;
  readonly file: string;
  readonly sizes: readonly PageSize[];
};

export function spotOfChoice(choice: PdfQuestionTarget, chosen: ChosenSpot): PdfSpot {
  const { thread, file, sizes } = chosen;
  return {
    thread,
    file,
    page: choice.page,
    box: sharesOf(choice.box, sizes[choice.page - 1]),
    label: labelOf(choice.label, choice.text, choice.page),
    quote: capQuote(choice.text),
    ...(choice.marks && {
      marks: choice.marks
        .slice(0, MAX_MARKED_LINES)
        .map((mark) => [mark.page, ...sharesOf(mark.box, sizes[mark.page - 1])] as const),
    }),
    ...(choice.around && { around: capQuote(choice.around) }),
  };
}

export const askedThreads = (
  threads: readonly Thread[],
  sizes: readonly PageSize[],
): AskedThread[] => threads.map((thread) => ({ ...thread, marks: marksIn(thread.spot, sizes) }));

const samePin = (one: PagePin, other: PagePin): boolean =>
  one.thread === other.thread &&
  one.questionNumber === other.questionNumber &&
  one.label === other.label &&
  one.works === other.works &&
  one.box.x === other.box.x &&
  one.box.y === other.box.y &&
  one.box.width === other.box.width &&
  one.box.height === other.box.height;

const samePins = (one: readonly PagePin[], other: readonly PagePin[]): boolean =>
  one.length === other.length && one.every((pin, i) => samePin(pin, other[i]));

export function pinsByPage(
  asked: readonly AskedThread[],
  previous: ReadonlyMap<number, readonly PagePin[]>,
): Map<number, readonly PagePin[]> {
  const found = new Map<number, PagePin[]>();
  for (const [i, thread] of asked.entries()) {
    const firstMark = thread.marks[0];
    if (!firstMark) continue;
    const pins = found.get(firstMark.page) ?? [];
    pins.push({
      thread: thread.spot.thread,
      questionNumber: i + 1,
      box: firstMark.box,
      label: thread.spot.label,
      works: thread.asked.some((question) => question.state !== "done"),
    });
    found.set(firstMark.page, pins);
  }
  const stable = new Map<number, readonly PagePin[]>();
  for (const [page, pins] of found) {
    const before = previous.get(page);
    stable.set(page, before && samePins(before, pins) ? before : pins);
  }
  return stable;
}

export function pageTops(sizes: readonly PageSize[], scale: number): number[] {
  const tops = [PAGE_GAP_PX];
  for (const size of sizes) tops.push(tops[tops.length - 1] + size.height * scale + PAGE_GAP_PX);
  return tops;
}

export function pageAt(tops: readonly number[], offsetPx: number): number {
  const pageCount = tops.length - 1;
  return Math.max(
    0,
    tops.findLastIndex((top, i) => i < pageCount && top <= offsetPx + 1),
  );
}

export function pageWindow(
  tops: readonly number[],
  scrollTop: number,
  viewHeight: number,
): PageWindow {
  return {
    page: pageAt(tops, scrollTop + viewHeight * SHOWN_PAGE_SHARE_OF_VIEW),
    first: pageAt(tops, scrollTop - viewHeight * OVERSCAN_ABOVE_VIEWS),
    last: pageAt(tops, scrollTop + viewHeight * OVERSCAN_BELOW_VIEWS),
  };
}

export const sameWindow = (one: PageWindow, other: PageWindow): boolean =>
  one.page === other.page && one.first === other.first && one.last === other.last;

export function scrollTopOf(tops: readonly number[], position: number): number {
  const i = Math.min(tops.length - 2, Math.floor(position));
  return tops[i] + (position - i) * (tops[i + 1] - tops[i]) - PAGE_GAP_PX;
}

export function positionAt(tops: readonly number[], scrollTop: number): number {
  const offset = scrollTop + PAGE_GAP_PX;
  const i = pageAt(tops, offset);
  return i + clampShare((offset - tops[i]) / (tops[i + 1] - tops[i]));
}

export type TalkPlacement = {
  readonly lit: readonly Mark[];
  readonly handX: number | null;
  readonly tops: readonly number[];
  readonly pageLeft: (size: PageSize) => number;
  readonly sizes: readonly PageSize[];
  readonly scale: number;
  readonly viewWidth: number;
  readonly viewHeight: number;
  readonly contentWidth: number;
};

export type TalkStyle = { left?: number; top?: number; width?: number; maxHeight?: number };

export function talkStyle(placement: TalkPlacement): TalkStyle {
  const { lit, handX, tops, pageLeft, sizes, scale } = placement;
  const end = lit.at(-1);
  if (!end) return {};
  const width = Math.min(TALK_CARD_WIDTH_PX, placement.viewWidth - 2 * TALK_CARD_EDGE_PX);
  const x = handX ?? end.box.x + end.box.width / 2;
  const middle = pageLeft(sizes[end.page - 1]) + x * scale;
  const rightmost = placement.contentWidth - width - TALK_CARD_EDGE_PX;
  const viewRoom = placement.viewHeight - TALK_CARD_VIEW_MARGIN_PX;
  return {
    left: Math.max(TALK_CARD_EDGE_PX, Math.min(middle - width / 2, rightmost)),
    top: tops[end.page - 1] + (end.box.y + end.box.height) * scale + TALK_CARD_BELOW_PX,
    width,
    maxHeight: Math.max(MIN_TALK_CARD_HEIGHT_PX, viewRoom) * TALK_CARD_HEIGHT_SHARE,
  };
}
