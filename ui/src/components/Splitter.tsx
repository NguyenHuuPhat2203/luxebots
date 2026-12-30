import type { KeyboardEvent as ReactKeyboardEvent, ReactNode, RefObject } from "react";
import type { PaneContext } from "../pane_dom.ts";
import { MIN_SHARE, PANES, paneIds, type Split } from "../pane_layout.ts";
import { useSplitterDrag } from "../useSplitterDrag.ts";

const RESIZE_STEP: number = 0.02;
const BIG_RESIZE_STEPS: number = 5;

type SplitterProps = {
  split: Split;
  path: number[];
  position: number;
  host: RefObject<HTMLDivElement | null>;
  cells: RefObject<(HTMLDivElement | null)[]>;
  context: PaneContext;
};

export default function Splitter(props: SplitterProps): ReactNode {
  const { split, path, position, host, cells, context } = props;
  const isRow = split.dir === "row";
  const resize = (firstShare: number): void => context.api.resize(path, position, firstShare);
  const even = (): void => context.api.even(path);
  const drag = useSplitterDrag({ split, position, host, cells, resize });
  const nameOfCell = (i: number): string => PANES[paneIds(split.kids[i])[0]].title;
  const keyDown = (event: ReactKeyboardEvent): void => {
    const less = isRow ? "ArrowLeft" : "ArrowUp";
    const more = isRow ? "ArrowRight" : "ArrowDown";
    const step = event.shiftKey ? RESIZE_STEP * BIG_RESIZE_STEPS : RESIZE_STEP;
    if (event.key === less) resize(split.sizes[position] - step);
    else if (event.key === more) resize(split.sizes[position] + step);
    else if (event.key === "Enter") even();
    else return;
    event.preventDefault();
  };
  const separatorProps = {
    role: "separator",
    tabIndex: 0,
    "aria-orientation": isRow ? ("vertical" as const) : ("horizontal" as const),
    "aria-label": `Resize ${nameOfCell(position)} and ${nameOfCell(position + 1)}`,
    "aria-valuenow": Math.round(split.sizes[position] * 100),
    "aria-valuemin": Math.round(MIN_SHARE * 100),
    "aria-valuemax": 100 - Math.round(MIN_SHARE * 100),
    onKeyDown: keyDown,
    onDoubleClick: even,
    ...drag.handlers,
  };
  return (
    <div
      className="pane-splitter"
      {...separatorProps}
      data-held={drag.isHeld || undefined}
      title="Drag to resize; double click to even out"
    />
  );
}
