import {
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import {
  boxBetween,
  boxTarget,
  CLICK_TOLERANCE_PX,
  isTooSmall,
  type PageLayout,
  type PagePoint,
  type Picked,
  type PointerPoint,
  pointOnPage,
  samePick,
} from "./pdf_pointer.ts";
import {
  type WordPlace,
  choiceOf,
  inOrder,
  type Mark,
  marksOf,
  type PdfSelection,
  type PdfQuestionTarget,
  type Sheet,
  startAt,
  pickBeneath,
  wordAt,
} from "./pdf_words.ts";

const AUTO_SCROLL_PERIOD_MS: number = 30;
const AUTO_SCROLL_MAX_PX: number = 40;

type Press = {
  pointer: PointerPoint;
  page: number;
  x: number;
  y: number;
  word: WordPlace | null;
  drags: boolean;
};

export type Hover = { pick: PdfSelection; marks: Mark[]; words: boolean };

export type PdfPointerOptions = {
  readonly layout: PageLayout;
  readonly root: RefObject<HTMLDivElement | null>;
  readonly sheets: RefObject<Map<number, Sheet>>;
  readonly takesParagraphs: boolean;
  readonly host: HTMLElement | null;
  readonly onPick: (choice: PdfQuestionTarget, x: number) => void;
  readonly onAway: () => void;
};

export type PdfPointer = {
  readonly hover: Hover | null;
  readonly held: Mark[] | null;
  readonly handlers: {
    onPointerDown: (event: ReactPointerEvent) => void;
    onPointerMove: (event: ReactPointerEvent) => void;
    onPointerUp: (event: ReactPointerEvent) => void;
    onPointerCancel: () => void;
    onPointerLeave: () => void;
  };
};

const isOnControl = (event: ReactPointerEvent): boolean =>
  (event.target as Element).closest("button, a, .pdf-talk") !== null;

function pointAt(pointer: PointerPoint, options: PdfPointerOptions): PagePoint {
  const box = options.root.current?.getBoundingClientRect();
  const corner = { left: box?.left ?? 0, top: box?.top ?? 0 };
  return pointOnPage(pointer, corner, options.layout);
}

function underPointer(event: ReactPointerEvent, options: PdfPointerOptions): PdfSelection | null {
  const { page, x, y, isOnPage } = pointAt(event, options);
  const sheet = isOnPage && !isOnControl(event) ? options.sheets.current.get(page) : undefined;
  return sheet ? pickBeneath(sheet, page, x, y, options.takesParagraphs) : null;
}

type DragResult = { picked: Picked; marks: Mark[] } | null;

function dragged(from: Press, pointer: PointerPoint, options: PdfPointerOptions): DragResult {
  const end = pointAt(pointer, options);
  const sheets = options.sheets.current;
  if (from.word) {
    const words = sheets.get(end.page)?.words ?? [];
    const i = wordAt(words, end.x, end.y);
    if (i < 0) return null;
    const picked = inOrder(from.word, { page: end.page, i });
    return { picked, marks: marksOf(sheets, picked) };
  }
  const box = boxBetween(from, end, options.layout.sizes[from.page - 1]);
  const picked = { page: from.page, box };
  return { picked, marks: [picked] };
}

function pickAt(from: Press, dragPick: Picked | null, options: PdfPointerOptions): Picked | null {
  if (from.drags) return dragPick;
  const sheet = options.sheets.current.get(from.page);
  return sheet ? pickBeneath(sheet, from.page, from.x, from.y, options.takesParagraphs) : null;
}

function deliver(picked: Picked, x: number, options: PdfPointerOptions): void {
  const sheets = options.sheets.current;
  if ("box" in picked) {
    if (isTooSmall(picked.box)) return;
    options.onPick(boxTarget(picked, sheets.get(picked.page)), x);
    return;
  }
  const choice = choiceOf(sheets, picked);
  if (choice) options.onPick(choice, x);
}

function pressAt(event: ReactPointerEvent, options: PdfPointerOptions): Press | null {
  const { page, x, y, isOnPage } = pointAt(event, options);
  if (!isOnPage) return null;
  const sheet = options.sheets.current.get(page);
  const i = sheet ? startAt(sheet, x, y) : -1;
  const { clientX, clientY } = event;
  const word = i < 0 ? null : { page, i };
  return { pointer: { clientX, clientY }, page, x, y, word, drags: false };
}

function overshootPx(pointerY: number, box: DOMRect): number {
  if (pointerY < box.top) return pointerY - box.top;
  return pointerY > box.bottom ? pointerY - box.bottom : 0;
}

type AutoScroll = { start: (host: HTMLElement | null) => void; stop: () => void };

function useAutoScroll(pointer: RefObject<PointerPoint>, onScrolled: () => void): AutoScroll {
  const autoScrollTimer = useRef<ReturnType<typeof setInterval>>(undefined);
  const latestOnScrolled = useRef(onScrolled);
  latestOnScrolled.current = onScrolled;
  useEffect(() => (): void => clearInterval(autoScrollTimer.current), []);
  const stop = (): void => clearInterval(autoScrollTimer.current);
  const start = (host: HTMLElement | null): void => {
    autoScrollTimer.current = setInterval(() => {
      const box = host?.getBoundingClientRect();
      if (!host || !box) return;
      const overshoot = overshootPx(pointer.current.clientY, box);
      if (overshoot === 0) return;
      host.scrollTop += Math.max(-AUTO_SCROLL_MAX_PX, Math.min(AUTO_SCROLL_MAX_PX, overshoot));
      latestOnScrolled.current();
    }, AUTO_SCROLL_PERIOD_MS);
  };
  return { start, stop };
}

type Drag = {
  press: RefObject<Press | null>;
  dragPick: RefObject<Picked | null>;
  held: Mark[] | null;
  move: (event: ReactPointerEvent, from: Press) => void;
  end: () => void;
};

function useDrag(options: PdfPointerOptions): Drag {
  const [held, setHeld] = useState<Mark[] | null>(null);
  const press = useRef<Press | null>(null);
  const dragPick = useRef<Picked | null>(null);
  const pointer = useRef<PointerPoint>({ clientX: 0, clientY: 0 });
  const extendDrag = (latest: PointerPoint): void => {
    const from = press.current;
    if (!from) return;
    const result = dragged(from, latest, options);
    if (!result) return;
    dragPick.current = result.picked;
    setHeld(result.marks);
  };
  const autoScroll = useAutoScroll(pointer, () => extendDrag(pointer.current));
  const startDrag = (from: Press, event: ReactPointerEvent): boolean => {
    const movedX = event.clientX - from.pointer.clientX;
    if (Math.hypot(movedX, event.clientY - from.pointer.clientY) < CLICK_TOLERANCE_PX) return false;
    from.drags = true;
    dragPick.current = null;
    event.currentTarget.setPointerCapture(event.pointerId);
    autoScroll.start(options.host);
    return true;
  };
  const move = (event: ReactPointerEvent, from: Press): void => {
    pointer.current = { clientX: event.clientX, clientY: event.clientY };
    if (from.drags || startDrag(from, event)) extendDrag(event);
  };
  const end = (): void => {
    press.current = null;
    autoScroll.stop();
    setHeld(null);
  };
  return { press, dragPick, held, move, end };
}

export function usePdfPointer(options: PdfPointerOptions): PdfPointer {
  const [hover, setHover] = useState<Hover | null>(null);
  const { press, dragPick, held, move: drag, end } = useDrag(options);
  const down = (event: ReactPointerEvent): void => {
    if (event.button !== 0 || isOnControl(event)) return;
    options.onAway();
    setHover(null);
    const started = pressAt(event, options);
    if (started) press.current = started;
  };
  const move = (event: ReactPointerEvent): void => {
    if (press.current) {
      drag(event, press.current);
      return;
    }
    const pick = underPointer(event, options);
    if (samePick(pick, hover?.pick ?? null)) return;
    const marks = pick && marksOf(options.sheets.current, pick);
    setHover(pick && marks && { pick, marks, words: "from" in pick });
  };
  const release = (event: ReactPointerEvent): void => {
    const from = press.current;
    if (!from) return;
    const picked = pickAt(from, dragPick.current, options);
    end();
    if (picked) deliver(picked, pointAt(event, options).x, options);
  };
  const handlers = {
    onPointerDown: down,
    onPointerMove: move,
    onPointerUp: release,
    onPointerCancel: end,
    onPointerLeave: (): void => setHover(null),
  };
  return { hover, held, handlers };
}
