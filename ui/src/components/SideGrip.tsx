import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  useRef,
} from "react";
import { sideWidth, TASK_LIST_WIDTH } from "../floating_window.ts";

const KEY_STEP_PX: number = 16;
const ARROW_DIRECTIONS: ReadonlyMap<string, number> = new Map([
  ["ArrowLeft", -1],
  ["ArrowRight", 1],
]);
const FocusableSeparator = "div" as const;

type Drag = { startX: number; width: number };

type SideGripProps = { width: number; onWidth: (widthPx: number) => void };

export default function SideGrip({ width, onWidth }: SideGripProps): ReactNode {
  const drag = useRef<Drag | null>(null);
  const move = (event: ReactPointerEvent<HTMLElement>): void => {
    const dragged = drag.current;
    if (!dragged) return;
    dragged.width = sideWidth(width + event.clientX - dragged.startX);
    event.currentTarget
      .closest<HTMLElement>(".app")
      ?.style.setProperty("--side", `${dragged.width}px`);
  };
  const release = (): void => {
    const dragged = drag.current;
    drag.current = null;
    if (dragged) onWidth(dragged.width);
  };
  const press = (event: ReactPointerEvent<HTMLElement>): void => {
    if (event.button !== 0) return;
    event.preventDefault();
    event.currentTarget.setPointerCapture(event.pointerId);
    drag.current = { startX: event.clientX, width };
  };
  const step = (event: ReactKeyboardEvent<HTMLElement>): void => {
    const direction = ARROW_DIRECTIONS.get(event.key);
    if (direction === undefined) return;
    event.preventDefault();
    onWidth(sideWidth(width + direction * KEY_STEP_PX));
  };
  return (
    <FocusableSeparator
      className="side-grip"
      role="separator"
      tabIndex={0}
      aria-orientation="vertical"
      aria-label="Resize the task list"
      aria-valuenow={width}
      aria-valuemin={TASK_LIST_WIDTH.least}
      aria-valuemax={TASK_LIST_WIDTH.most}
      title="Drag to resize; double click to put it back"
      onPointerDown={press}
      onPointerMove={move}
      onPointerUp={release}
      onPointerCancel={release}
      onDoubleClick={(): void => onWidth(TASK_LIST_WIDTH.start)}
      onKeyDown={step}
    />
  );
}
