import { type PointerEvent as ReactPointerEvent, type RefObject, useRef, useState } from "react";
import { clampShare, type Split } from "./pane_layout.ts";

type Drag = {
  pointerStart: number;
  firstShare: number;
  totalShare: number;
  roomPx: number;
  currentShare: number;
  cells: { first: HTMLElement; second: HTMLElement };
};

export type SplitterDragOptions = {
  split: Split;
  position: number;
  host: RefObject<HTMLDivElement | null>;
  cells: RefObject<(HTMLDivElement | null)[]>;
  resize: (firstShare: number) => void;
};

export type SplitterDrag = {
  isHeld: boolean;
  handlers: {
    onPointerDown: (event: ReactPointerEvent<HTMLDivElement>) => void;
    onPointerMove: (event: ReactPointerEvent) => void;
    onPointerUp: () => void;
    onPointerCancel: () => void;
    onLostPointerCapture: () => void;
  };
};

export function useSplitterDrag(options: SplitterDragOptions): SplitterDrag {
  const { split, position, host, cells, resize } = options;
  const isRow = split.dir === "row";
  const drag = useRef<Drag | null>(null);
  const [isHeld, setIsHeld] = useState(false);
  const pointerAlong = (event: ReactPointerEvent): number =>
    isRow ? event.clientX : event.clientY;
  const start = (event: ReactPointerEvent<HTMLDivElement>): void => {
    const box = host.current?.getBoundingClientRect();
    const first = cells.current[position];
    const second = cells.current[position + 1];
    if (event.button !== 0 || !box || !first || !second) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    const firstShare = split.sizes[position];
    drag.current = {
      pointerStart: pointerAlong(event),
      firstShare,
      totalShare: firstShare + split.sizes[position + 1],
      roomPx: isRow ? box.width : box.height,
      currentShare: firstShare,
      cells: { first, second },
    };
    setIsHeld(true);
  };
  const move = (event: ReactPointerEvent): void => {
    const held = drag.current;
    if (!held) return;
    const moved = (pointerAlong(event) - held.pointerStart) / held.roomPx;
    held.currentShare = clampShare(held.totalShare, held.firstShare + moved);
    held.cells.first.style.flexGrow = String(held.currentShare);
    held.cells.second.style.flexGrow = String(held.totalShare - held.currentShare);
  };
  const release = (): void => {
    const held = drag.current;
    if (!held) return;
    drag.current = null;
    setIsHeld(false);
    if (held.currentShare !== held.firstShare) resize(held.currentShare);
  };
  return {
    isHeld,
    handlers: {
      onPointerDown: start,
      onPointerMove: move,
      onPointerUp: release,
      onPointerCancel: release,
      onLostPointerCapture: release,
    },
  };
}
