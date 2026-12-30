import type { RefObject } from "react";
import {
  areaOf,
  type ChartSpec,
  layoutWith,
  type Picked,
  type Pin,
  pointOf,
  type RawArea,
  type RawPoint,
} from "./chart.ts";
import { type ChartPart, colourOf, type Drawn, type Sides, sliceOf } from "./chart_hit_test.ts";
import type { Pen } from "./picture_marks.ts";
import { plotly } from "./plotly.ts";

export type ChartEdit = {
  pen: Pen | null;
  onSpec: (spec: ChartSpec, group: string) => void;
  onPart: (part: ChartPart, sides: Sides) => void;
  onDrawn: () => void;
};

export type ChartDrawing = {
  spec: ChartSpec;
  pins?: readonly (Pin | null)[];
  tool: "zoom" | "select";
  fit: number;
  drawCount: number;
  picksPoints: boolean;
};

export type ChartHandlers = {
  onPick: RefObject<((picked: Picked) => void) | undefined>;
  edit: RefObject<ChartEdit | undefined>;
};

type ClickEvent = { points: RawPoint[]; event?: MouseEvent };

const CLICK_REACH_PX = 8;

function setAxisRanges(spec: ChartSpec, fit: number): Record<string, object> {
  return Object.fromEntries(
    Object.entries(spec.layout ?? {}).flatMap(([key, axis]) => {
      const range = /^[xy]axis\d*$/.test(key) && (axis as { range?: unknown } | null)?.range;
      return range
        ? [[key, { ...structuredClone(axis as object), uirevision: `fit ${fit} ${range}` }]]
        : [];
    }),
  );
}

function chartLayout({ spec, pins, tool, fit, drawCount }: ChartDrawing): object {
  return layoutWith(spec, pins, {
    autosize: true,
    width: undefined,
    height: undefined,
    dragmode: tool,
    uirevision: `fit ${fit}`,
    datarevision: drawCount,
    selectionrevision: drawCount,
    ...setAxisRanges(spec, fit),
  });
}

function withAxes(element: Drawn, point: RawPoint): RawPoint {
  const axis = (id: unknown): RawPoint["xaxis"] =>
    typeof id === "string"
      ? (element._fullLayout?.[`${id[0]}axis${id.slice(1)}`] as RawPoint["xaxis"])
      : undefined;
  return {
    ...point,
    xaxis: point.xaxis ?? axis(point.fullData?.xaxis),
    yaxis: point.yaxis ?? axis(point.fullData?.yaxis),
  };
}

function onPointClick(element: Drawn, { onPick, edit }: ChartHandlers, click: ClickEvent): void {
  const [point] = click.points;
  if (!point) return;
  const picked = pointOf(point);
  if (!edit.current || !click.event) {
    onPick.current?.(picked);
    return;
  }
  const { curveNumber, pointNumber } = point;
  const slice =
    point.fullData?.type === "pie" && typeof pointNumber === "number"
      ? sliceOf(element, curveNumber, pointNumber, point.label)
      : null;
  const colour = slice ? slice.colours[slice.slot] : colourOf(element, curveNumber);
  const { clientX, clientY } = click.event;
  const sides = {
    left: clientX - CLICK_REACH_PX,
    right: clientX + CLICK_REACH_PX,
    top: clientY - CLICK_REACH_PX,
    bottom: clientY + CLICK_REACH_PX,
  };
  edit.current.onPart({ k: "trace", i: curveNumber, colour, point: picked, slice }, sides);
}

function listen(element: Drawn, handlers: ChartHandlers): void {
  element.on?.("plotly_click", (click: ClickEvent) => onPointClick(element, handlers, click));
  element.on?.("plotly_selected", (selected: RawArea | undefined) => {
    const area = areaOf(
      selected && {
        ...selected,
        points: selected.points.map((point) => withAxes(element, point)),
      },
    );
    if (area) handlers.onPick.current?.(area);
  });
}

type DrawRequest = {
  element: Drawn;
  drawing: ChartDrawing;
  handlers: ChartHandlers;
  isLive: () => boolean;
};

export async function drawChart({
  element,
  drawing,
  handlers,
  isLive,
}: DrawRequest): Promise<void> {
  const library = await plotly();
  if (!isLive()) return;
  const isFirst = element.on === undefined;
  const traces = drawing.spec.data.map((trace) => ({ ...trace }));
  await library.react(element, traces as never, chartLayout(drawing) as never, {
    displayModeBar: false,
    displaylogo: false,
    showTips: false,
    responsive: false,
    scrollZoom: drawing.picksPoints,
  });
  if (isFirst && isLive()) listen(element, handlers);
}
