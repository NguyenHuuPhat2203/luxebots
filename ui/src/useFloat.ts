import { type PointerEvent as ReactPointerEvent, useLayoutEffect, useRef } from "react";
import { type Box, centred, fitBox, readBox, type Room } from "./floating_window.ts";

const page = (): Room => ({ w: window.innerWidth, h: window.innerHeight });

/** A window inside the page (`ref`, `position: fixed`): `grip` goes on the part it is dragged by, its own corner resizes it
 *  (CSS `resize`). It opens where it was left (`localStorage[key]`), at first in the middle with `size`, and stays whole
 *  on screen when the page gets smaller. On a `narrow` screen the style sheet places it. */
export function useFloat(key: string, size: Room, narrow: boolean) {
  const ref = useRef<HTMLElement>(null);
  const { w, h } = size;
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el || narrow) return;
    const put = (b: Box) =>
      Object.assign(el.style, {
        left: `${b.x}px`,
        top: `${b.y}px`,
        width: `${b.w}px`,
        height: `${b.h}px`,
      });
    const now = (): Box => ({
      x: el.offsetLeft,
      y: el.offsetTop,
      w: el.offsetWidth,
      h: el.offsetHeight,
    });
    const saved = readBox(localStorage.getItem(key));
    put(saved ? fitBox(saved, page()) : centred({ w, h }, page()));
    const fit = () => put(fitBox(now(), page()));
    window.addEventListener("resize", fit);
    return () => {
      window.removeEventListener("resize", fit);
      localStorage.setItem(key, JSON.stringify(now()));
      el.removeAttribute("style");
    };
  }, [key, w, h, narrow]);
  const held = useRef<{ x: number; y: number } | null>(null); // from the pointer to the window's corner
  const grip = {
    onPointerDown: (e: ReactPointerEvent<HTMLElement>) => {
      const el = ref.current;
      if (!el || narrow || e.button !== 0 || (e.target as Element).closest("button")) return;
      e.preventDefault(); // no text selection while dragging
      e.currentTarget.setPointerCapture(e.pointerId);
      held.current = { x: el.offsetLeft - e.clientX, y: el.offsetTop - e.clientY };
    },
    onPointerMove: (e: ReactPointerEvent<HTMLElement>) => {
      const el = ref.current;
      if (!el || !held.current) return;
      const at = { x: held.current.x + e.clientX, y: held.current.y + e.clientY };
      const b = fitBox({ ...at, w: el.offsetWidth, h: el.offsetHeight }, page());
      Object.assign(el.style, { left: `${b.x}px`, top: `${b.y}px` });
    },
    onPointerUp: () => {
      held.current = null;
    },
    onPointerCancel: () => {
      held.current = null;
    },
  };
  return { ref, grip };
}
