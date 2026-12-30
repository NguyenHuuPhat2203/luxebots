import {
  type Dispatch,
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  type SetStateAction,
  useEffect,
  useRef,
  useState,
} from "react";
import type { FigureMark } from "../../src/core/wire.ts";
import { type Look, panned, type Size, type Spot, toBox, toSpot, zoomed } from "./canvas_view.ts";
import type { MarkEdit } from "./components/MarkedPicture.tsx";
import { startMark, extendMark, moveMark, isAccidentalMark } from "./picture_marks.ts";

const WHEEL_ZOOM_RATE = 0.0015;
const CLICK_TOLERANCE_PX = 4;
const TEXT_ANCHOR_WIDTH_PX = 40;
const TEXT_ANCHOR_HALF_HEIGHT_PX = 12;
const MARK_PART_PREFIX = "mark:";

export type SetLook = (change: (look: Look) => Look) => void;
type Client = { clientX: number; clientY: number };
export type Sizes = { frame: Size; picture: Size };

export type View = { look: Look; frame: Size | null; picture: Size | null };

export function useFrameSize(host: RefObject<HTMLDivElement | null>): Size | null {
  const [frame, setFrame] = useState<Size | null>(null);
  useEffect((): (() => void) | undefined => {
    const element = host.current;
    if (!element) return;
    const resizeObserver = new ResizeObserver((): void =>
      setFrame({ width: element.clientWidth, height: element.clientHeight }),
    );
    resizeObserver.observe(element);
    return (): void => resizeObserver.disconnect();
  }, [host]);
  return frame;
}

function toFramePosition(element: HTMLElement | null, client: Client): { x: number; y: number } {
  const sides = element?.getBoundingClientRect();
  return { x: client.clientX - (sides?.left ?? 0), y: client.clientY - (sides?.top ?? 0) };
}

export function placeOf(spot: Spot, view: View): { left: number; top: number } {
  const position =
    view.frame && view.picture ? toBox(spot, view.look, view.picture, view.frame) : { x: 0, y: 0 };
  return { left: position.x, top: position.y };
}

function spotAt(element: HTMLElement | null, client: Client, view: View): Spot {
  const origin = placeOf({ x: 0, y: 0 }, view);
  const unitCorner = placeOf({ x: 1, y: 1 }, view);
  const pointer = toFramePosition(element, client);
  return {
    x: (pointer.x - origin.left) / (unitCorner.left - origin.left),
    y: (pointer.y - origin.top) / (unitCorner.top - origin.top),
  };
}

type ZoomEvents = {
  host: RefObject<HTMLDivElement | null>;
  zoomOn: RefObject<HTMLDivElement | null> | null;
  frame: Size | null;
  picture: Size | null;
  setLook: SetLook;
};

export function useZoomEvents({ host, zoomOn, frame, picture, setLook }: ZoomEvents): void {
  useEffect((): (() => void) | undefined => {
    const element = host.current;
    const zoomTarget = zoomOn?.current;
    if (!element || !frame || !picture) return;
    const onWheel = (event: WheelEvent): void => {
      event.preventDefault();
      const pointer = toFramePosition(element, event);
      const factor = Math.exp(-event.deltaY * WHEEL_ZOOM_RATE);
      setLook((look: Look): Look => zoomed(look, factor, picture, frame, pointer));
    };
    const onZoom = (event: Event): void =>
      setLook(
        (look: Look): Look => zoomed(look, (event as CustomEvent<number>).detail, picture, frame),
      );
    element.addEventListener("wheel", onWheel, { passive: false });
    zoomTarget?.addEventListener("zoom", onZoom);
    return (): void => {
      element.removeEventListener("wheel", onWheel);
      zoomTarget?.removeEventListener("zoom", onZoom);
    };
  }, [frame, picture, setLook, host, zoomOn]);
}

type Gesture = {
  x: number;
  y: number;
  moved: boolean;
  part: string | null;
  mark: FigureMark | null;
  from: Spot | null;
};

export type Preview = { index: number; mark: FigureMark };

export type GestureOptions = {
  host: RefObject<HTMLDivElement | null>;
  view: View;
  setLook: SetLook;
  edit: MarkEdit | undefined;
  onSpot: ((spot: Spot) => void) | null;
};

type Context = GestureOptions &
  Sizes & {
    preview: Preview | null;
    setPreview: Dispatch<SetStateAction<Preview | null>>;
  };

const isMarkPart = (part: string | null): part is string => !!part?.startsWith(MARK_PART_PREFIX);

const markIndexOf = (part: string): number => Number(part.slice(MARK_PART_PREFIX.length));

function begin(event: ReactPointerEvent<HTMLDivElement>, options: GestureOptions): Gesture | null {
  const target = event.target as Element;
  if (event.button !== 0 || target.closest("button")) return null;
  event.currentTarget.setPointerCapture(event.pointerId);
  const { edit, view, host } = options;
  const from = edit && view.frame && view.picture ? spotAt(host.current, event, view) : null;
  const pen = edit?.pen ?? null;
  const part = pen ? null : (target.closest("[data-part]")?.getAttribute("data-part") ?? null);
  const mark = pen && from ? startMark(pen, from) : null;
  return { x: event.clientX, y: event.clientY, moved: false, part, mark, from };
}

function dragDrawing(gesture: Gesture, event: ReactPointerEvent, context: Context): boolean {
  const { edit, host, view, setPreview } = context;
  if (edit && gesture.mark) {
    gesture.mark = extendMark(gesture.mark, spotAt(host.current, event, view));
    setPreview({ index: edit.marks.length, mark: gesture.mark });
    return true;
  }
  if (edit && gesture.from && isMarkPart(gesture.part)) {
    const index = markIndexOf(gesture.part);
    const spot = spotAt(host.current, event, view);
    const mark = moveMark(edit.marks[index], spot.x - gesture.from.x, spot.y - gesture.from.y);
    setPreview({ index, mark });
    return true;
  }
  return false;
}

function finishDrawing(gesture: Gesture, event: ReactPointerEvent, context: Context): void {
  const { edit, picture } = context;
  if (!edit || !gesture.mark || isAccidentalMark(gesture.mark, picture)) return;
  const index = edit.marks.length;
  edit.onMarks([...edit.marks, gesture.mark], `drawn ${index}`);
  if (gesture.mark.k !== "text") return;
  edit.onPart(`${MARK_PART_PREFIX}${index}`, {
    left: event.clientX,
    right: event.clientX + TEXT_ANCHOR_WIDTH_PX,
    top: event.clientY - TEXT_ANCHOR_HALF_HEIGHT_PX,
    bottom: event.clientY + TEXT_ANCHOR_HALF_HEIGHT_PX,
  });
}

function finishClick(gesture: Gesture, event: ReactPointerEvent, context: Context): void {
  const { edit, host, view, frame, picture, onSpot } = context;
  if (edit && gesture.part) {
    const element = host.current?.querySelector(`[data-part="${CSS.escape(gesture.part)}"]`);
    const sides = element?.getBoundingClientRect() ?? new DOMRect(event.clientX, event.clientY);
    edit.onPart(gesture.part, sides);
    return;
  }
  const spot = toSpot(toFramePosition(host.current, event), view.look, picture, frame);
  if (!spot) return;
  if (edit?.onSpot) edit.onSpot();
  else onSpot?.(spot);
}

function finish(gesture: Gesture, event: ReactPointerEvent, context: Context): void {
  const { edit, preview } = context;
  if (edit && gesture.mark) finishDrawing(gesture, event, context);
  else if (!gesture.moved) finishClick(gesture, event, context);
  else if (edit && preview && isMarkPart(gesture.part))
    edit.onMarks(edit.marks.with(preview.index, preview.mark));
}

export type MarkGesture = {
  preview: Preview | null;
  onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
  onPointerMove: (event: ReactPointerEvent) => void;
  onPointerUp: (event: ReactPointerEvent) => void;
  onPointerCancel: () => void;
};

export function useMarkGesture(options: GestureOptions): MarkGesture {
  const drag = useRef<Gesture | null>(null);
  const [preview, setPreview] = useState<Preview | null>(null);
  const contextOf = (): Context | null => {
    const { frame, picture } = options.view;
    if (!frame || !picture) return null;
    return { ...options, frame, picture, preview, setPreview };
  };
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const gesture = begin(event, options);
    if (gesture) drag.current = gesture;
  };
  const onPointerMove = (event: ReactPointerEvent): void => {
    const gesture = drag.current;
    const context = contextOf();
    if (!gesture || !context) return;
    const delta = { x: event.clientX - gesture.x, y: event.clientY - gesture.y };
    if (!gesture.moved && Math.hypot(delta.x, delta.y) < CLICK_TOLERANCE_PX) return;
    gesture.moved = true;
    if (dragDrawing(gesture, event, context)) return;
    drag.current = { ...gesture, x: event.clientX, y: event.clientY };
    options.setLook((look: Look): Look => panned(look, delta, context.picture, context.frame));
  };
  const onPointerUp = (event: ReactPointerEvent): void => {
    const gesture = drag.current;
    drag.current = null;
    setPreview(null);
    const context = contextOf();
    if (gesture && context) finish(gesture, event, context);
  };
  const onPointerCancel = (): void => {
    drag.current = null;
    setPreview(null);
  };
  return { preview, onPointerDown, onPointerMove, onPointerUp, onPointerCancel };
}
