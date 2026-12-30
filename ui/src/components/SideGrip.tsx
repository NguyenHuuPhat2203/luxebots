import { type PointerEvent as ReactPointerEvent, useRef } from "react";
import { TASK_LIST_WIDTH, sideWidth } from "../floating_window.ts";

const STEP = 16;

/** The right edge of the left column: drag it, or move it with the arrow keys; a double click puts it back as it started. A
 *  drag sizes the grid of the page directly (`--side` of `.app`) and is kept once, on release. */
export default function SideGrip(p: { width: number; onWidth: (px: number) => void }) {
  const held = useRef<{ from: number; now: number } | null>(null);
  const move = (e: ReactPointerEvent<HTMLElement>) => {
    const h = held.current;
    if (!h) return;
    h.now = sideWidth(p.width + e.clientX - h.from);
    e.currentTarget.closest<HTMLElement>(".app")?.style.setProperty("--side", `${h.now}px`);
  };
  const up = () => {
    const h = held.current;
    held.current = null;
    if (h) p.onWidth(h.now);
  };
  return (
    // biome-ignore lint/a11y/useSemanticElements: a splitter is a focusable separator (the WAI-ARIA pattern); <hr> is not focusable
    <div
      className="side-grip"
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label="Resize the task list"
      aria-valuenow={p.width}
      aria-valuemin={TASK_LIST_WIDTH.least}
      aria-valuemax={TASK_LIST_WIDTH.most}
      title="Drag to resize; double click to put it back"
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault(); // no text selection while dragging
        e.currentTarget.setPointerCapture(e.pointerId);
        held.current = { from: e.clientX, now: p.width };
      }}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={up}
      onDoubleClick={() => p.onWidth(TASK_LIST_WIDTH.start)}
      onKeyDown={(e) => {
        const way = e.key === "ArrowLeft" ? -1 : e.key === "ArrowRight" ? 1 : 0;
        if (way === 0) return;
        e.preventDefault();
        p.onWidth(sideWidth(p.width + way * STEP));
      }}
    />
  );
}
