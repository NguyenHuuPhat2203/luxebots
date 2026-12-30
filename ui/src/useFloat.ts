import {
  type PointerEvent as ReactPointerEvent,
  type RefObject,
  useLayoutEffect,
  useRef,
} from "react";
import { type Box, centred, fitBox, type Room, readBox, savedBox } from "./floating_window.ts";

const pageRoom = (): Room => ({ width: window.innerWidth, height: window.innerHeight });

const place = (element: HTMLElement, box: Box): void => {
  Object.assign(element.style, {
    left: `${box.x}px`,
    top: `${box.y}px`,
    width: `${box.width}px`,
    height: `${box.height}px`,
  });
};

const boxOf = (element: HTMLElement): Box => ({
  x: element.offsetLeft,
  y: element.offsetTop,
  width: element.offsetWidth,
  height: element.offsetHeight,
});

type Handler = (event: ReactPointerEvent<HTMLElement>) => void;

export type Float = {
  ref: RefObject<HTMLElement | null>;
  grip: {
    onPointerDown: Handler;
    onPointerMove: Handler;
    onPointerUp: () => void;
    onPointerCancel: () => void;
  };
};

function useGrip(ref: Float["ref"], narrow: boolean): Float["grip"] {
  const held = useRef<{ x: number; y: number } | null>(null);
  const release = (): void => {
    held.current = null;
  };
  return {
    onPointerDown: (event: ReactPointerEvent<HTMLElement>): void => {
      const element = ref.current;
      const onButton = (event.target as Element).closest("button");
      if (!element || narrow || event.button !== 0 || onButton) return;
      event.preventDefault();
      event.currentTarget.setPointerCapture(event.pointerId);
      held.current = {
        x: element.offsetLeft - event.clientX,
        y: element.offsetTop - event.clientY,
      };
    },
    onPointerMove: (event: ReactPointerEvent<HTMLElement>): void => {
      const element = ref.current;
      if (!element || !held.current) return;
      const corner = { x: held.current.x + event.clientX, y: held.current.y + event.clientY };
      const size = { width: element.offsetWidth, height: element.offsetHeight };
      const fitted = fitBox({ ...corner, ...size }, pageRoom());
      Object.assign(element.style, { left: `${fitted.x}px`, top: `${fitted.y}px` });
    },
    onPointerUp: release,
    onPointerCancel: release,
  };
}

export function useFloat(key: string, size: Room, narrow: boolean): Float {
  const ref = useRef<HTMLElement>(null);
  const { width, height } = size;
  useLayoutEffect(() => {
    const element = ref.current;
    if (!element || narrow) return;
    const saved = readBox(localStorage.getItem(key));
    place(
      element,
      saved ? fitBox(saved, pageRoom()) : centred({ width: width, height: height }, pageRoom()),
    );
    const fit = (): void => place(element, fitBox(boxOf(element), pageRoom()));
    window.addEventListener("resize", fit);
    return () => {
      window.removeEventListener("resize", fit);
      localStorage.setItem(key, savedBox(boxOf(element)));
      element.removeAttribute("style");
    };
  }, [key, width, height, narrow]);
  return { ref, grip: useGrip(ref, narrow) };
}
