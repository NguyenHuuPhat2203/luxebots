import type { ChartSpec, Picked, RawPoint } from "./chart.ts";
import {
  farFrom,
  type Frame,
  type MarkAt,
  markAt,
  marksOf,
  outline,
  type PixelPoint,
  type Rule,
} from "./chart_edits.ts";

export type Sides = { left: number; top: number; right: number; bottom: number };

export type Slice = { slot: number; name: string; colours: (string | null)[] };

export type ChartPart =
  | {
      kind: "trace";
      index: number;
      colour: string | null;
      point: Picked | null;
      slice: Slice | null;
    }
  | { kind: "title" }
  | { kind: "axis"; axis: string; type: string; ends: [number, number] | null }
  | { kind: "mark"; mark: MarkAt };
export type Hit = { part: ChartPart | null; sides: Sides; moves: "mark" | "legend" | null };

type Axis = RawPoint["xaxis"] & {
  _offset: number;
  _length: number;
  type?: string;
  range?: unknown[];
  p2r: (pixel: number) => unknown;
  r2p: (value: unknown) => number;
};
type Trace = {
  index?: number;
  type?: string;
  marker?: { color?: unknown };
  line?: { color?: unknown };
};
export type Drawn = HTMLDivElement & {
  on?: (event: string, listener: (payload: never) => void) => void;
  _fullData?: Trace[];
  _fullLayout?: Record<string, unknown> & {
    _size: { l: number; t: number; w: number; h: number };
    _subplots?: { cartesian?: string[] };
    annotations?: { xref: string; yref: string }[];
    shapes?: { xref: string; yref: string }[];
  };
  calcdata?: { i?: number; color?: string }[][];
};
type LegendRowData = {
  trace?: { index?: number; type?: string };
  i?: number;
  label?: unknown;
};

const HIT_RADIUS_PX: number = 8;
const MARK_TEXT_MARGIN_PX: number = 4;
const TITLE_MARGIN_PX: number = 6;
const axisKey = (reference: string): string => `${reference[0]}axis${reference.slice(1)}`;
const layoutAxis = (element: Drawn, reference: string): Axis | undefined =>
  element._fullLayout?.[axisKey(reference)] as Axis | undefined;

function paperRule(
  reference: string,
  size: { l: number; t: number; w: number; h: number },
): Rule | null {
  const { l: left, t: top, w: width, h: height } = size;
  if (reference === "paper")
    return {
      valueAt: (pixel: number): number => (pixel - left) / width,
      toPixel: (value: unknown): number => left + Number(value) * width,
      log: false,
    };
  if (reference === "paper-y")
    return {
      valueAt: (pixel: number): number => 1 - (pixel - top) / height,
      toPixel: (value: unknown): number => top + (1 - Number(value)) * height,
      log: false,
    };
  return null;
}

function ruleOf(element: Drawn, reference: string): Rule | null {
  if (!element._fullLayout) return null;
  const paper: Rule | null = paperRule(reference, element._fullLayout._size);
  if (paper) return paper;
  const axis: Axis | undefined = layoutAxis(element, reference);
  if (!/^[xy]\d*$/.test(reference) || !axis?.p2r) return null;
  return {
    valueAt: (pixel: number): unknown => axis.p2r(pixel - axis._offset),
    toPixel: (value: unknown): number => axis.r2p(value) + axis._offset,
    log: axis.type === "log",
  };
}

function frameFor(element: Drawn, xref: string, yref: string): Frame | null {
  const x: Rule | null = ruleOf(element, xref);
  const y: Rule | null = ruleOf(element, yref === "paper" ? "paper-y" : yref);
  return x && y ? { xref, yref, x, y } : null;
}

const isOnAxis = (axis: Axis | undefined, pixel: number): boolean =>
  axis !== undefined && pixel >= axis._offset && pixel <= axis._offset + axis._length;

export function frameAt(element: Drawn, point: PixelPoint): Frame | null {
  for (const id of element._fullLayout?._subplots?.cartesian ?? []) {
    const [, xref, yref] = /^(x\d*)(y\d*)$/.exec(id) ?? [];
    const isHere: boolean =
      isOnAxis(layoutAxis(element, xref), point.x) && isOnAxis(layoutAxis(element, yref), point.y);
    if (isHere) return frameFor(element, xref, yref);
  }
  return frameFor(element, "paper", "paper");
}

export function frameOf(element: Drawn, mark: MarkAt): Frame | null {
  const full: { xref: string; yref: string } | undefined =
    element._fullLayout?.[mark.list]?.[mark.i];
  return full ? frameFor(element, full.xref, full.yref) : null;
}

export function colourOf(element: Drawn, index: number): string | null {
  const trace: Trace | undefined = element._fullData?.find((item) => item.index === index);
  const isLine: boolean = trace?.type === "scatter" || trace?.type === "scattergl";
  const colour: unknown = isLine
    ? (trace?.line?.color ?? trace?.marker?.color)
    : trace?.marker?.color;
  return typeof colour === "string" ? colour : null;
}

export function sliceOf(element: Drawn, index: number, slot: number, name: unknown): Slice {
  const colours: (string | null)[] = [];
  for (const piece of element.calcdata?.[index] ?? [])
    if (piece.i !== undefined) colours[piece.i] = piece.color ?? null;
  return {
    slot,
    name: String(name),
    colours: Array.from(colours, (colour) => colour ?? null),
  };
}

const holds = (rect: DOMRect, point: PixelPoint, margin = 0): boolean =>
  rect.width > 0 &&
  point.x >= rect.left - margin &&
  point.x <= rect.right + margin &&
  point.y >= rect.top - margin &&
  point.y <= rect.bottom + margin;

const rectOf = (element: Element, selector: string): DOMRect | undefined =>
  element.querySelector(selector)?.getBoundingClientRect();

function enclosing(line: readonly PixelPoint[], origin: DOMRect): Sides {
  const horizontals: number[] = line.map((point) => point.x + origin.left);
  const verticals: number[] = line.map((point) => point.y + origin.top);
  return {
    left: Math.min(...horizontals),
    top: Math.min(...verticals),
    right: Math.max(...horizontals),
    bottom: Math.max(...verticals),
  };
}

type Probe = { element: Drawn; spec: ChartSpec; pointer: PixelPoint; origin: DOMRect };

function markHit({ element, spec, pointer, origin }: Probe, mark: MarkAt): Hit | null {
  const part: ChartPart = { kind: "mark", mark };
  if (mark.list === "annotations" && markAt(spec, mark).text !== "") {
    const rect: DOMRect | undefined = rectOf(
      element,
      `.annotation[data-index="${mark.i}"] .annotation-text-g`,
    );
    if (rect && holds(rect, pointer, MARK_TEXT_MARGIN_PX))
      return { part, sides: rect, moves: "mark" };
  }
  const frame: Frame | null = frameOf(element, mark);
  const line: PixelPoint[] = frame ? outline(spec, mark, frame) : [];
  const local: PixelPoint = { x: pointer.x - origin.left, y: pointer.y - origin.top };
  if (farFrom(local, line) > HIT_RADIUS_PX) return null;
  return { part, sides: enclosing(line, origin), moves: "mark" };
}

function marksHit(probe: Probe): Hit | null {
  for (const mark of marksOf(probe.spec).toReversed()) {
    const hit: Hit | null = markHit(probe, mark);
    if (hit) return hit;
  }
  return null;
}

function legendRowHit(element: Drawn, row: Element, rect: DOMRect): Hit | null {
  const data: LegendRowData | undefined = (row as Element & { __data__?: LegendRowData[] })
    .__data__?.[0];
  const index: number | undefined = data?.trace?.index;
  if (index === undefined) return null;
  const slice: Slice | null =
    data?.trace?.type === "pie" && data.i !== undefined
      ? sliceOf(element, index, data.i, data.label)
      : null;
  const colour: string | null = slice ? slice.colours[slice.slot] : colourOf(element, index);
  return {
    part: { kind: "trace", index, colour, point: null, slice },
    sides: rect,
    moves: "legend",
  };
}

function legendHit({ element, pointer }: Probe): Hit | null {
  const legend: DOMRect | undefined = rectOf(element, ".legend");
  if (!legend || !holds(legend, pointer)) return null;
  for (const row of Array.from(element.querySelectorAll(".legend .traces"))) {
    const rect: DOMRect = row.getBoundingClientRect();
    if (pointer.y < rect.top || pointer.y > rect.bottom || pointer.x < rect.left) continue;
    const hit: Hit | null = legendRowHit(element, row, rect);
    if (hit) return hit;
  }
  return { part: null, sides: legend, moves: "legend" };
}

function titleHit({ element, pointer }: Probe): Hit | null {
  const title: DOMRect | undefined = rectOf(element, ".g-gtitle");
  if (!title || !holds(title, pointer, TITLE_MARGIN_PX)) return null;
  return { part: { kind: "title" }, sides: title, moves: null };
}

function axisHit(element: Drawn, reference: string, sides: Sides): Hit {
  const axis: Axis = layoutAxis(element, reference) as Axis;
  const type: string = axis.type ?? "linear";
  const range: number[] | undefined =
    type === "log" ? axis.range?.map((value) => 10 ** Number(value)) : axis.range?.map(Number);
  const ends: number[] = range ?? [];
  return {
    part: {
      kind: "axis",
      axis: axisKey(reference),
      type,
      ends: type === "linear" || type === "log" ? [ends[0], ends[1]] : null,
    },
    sides,
    moves: null,
  };
}

function axisTitleHit({ element, pointer }: Probe): Hit | null {
  for (const title of Array.from(element.querySelectorAll("[class^='g-x'], [class^='g-y']"))) {
    const reference: string | undefined = /^g-([xy]\d*)title/.exec(
      title.getAttribute("class") ?? "",
    )?.[1];
    const rect: DOMRect = title.getBoundingClientRect();
    if (reference && holds(rect, pointer, TITLE_MARGIN_PX))
      return axisHit(element, reference, rect);
  }
  return null;
}

function axisDragHandleHit({ element, pointer, origin }: Probe, handle: Element): Hit | null {
  const way: string | undefined = /\b(?:ew|[ew]|ns|[ns])drag\b/.exec(
    handle.getAttribute("class") ?? "",
  )?.[0];
  const [, x, y] = /^(x\d*)(y\d*)$/.exec(handle.getAttribute("data-subplot") ?? "") ?? [];
  const rect: DOMRect = handle.getBoundingClientRect();
  if (!way || !x || !holds(rect, pointer)) return null;
  const isVertical: boolean = /[ns]/.test(way.slice(0, -4));
  const reference: string = isVertical ? y : x;
  const axis: Axis = layoutAxis(element, reference) as Axis;
  const start: number = axis._offset + (isVertical ? origin.top : origin.left);
  const sides: Sides = isVertical
    ? { left: rect.left, right: rect.right, top: start, bottom: start + axis._length }
    : { left: start, right: start + axis._length, top: rect.top, bottom: rect.bottom };
  return axisHit(element, reference, sides);
}

function axisDragHit(probe: Probe): Hit | null {
  const handles: Element[] = Array.from(probe.element.querySelectorAll("rect.drag[data-subplot]"));
  for (const handle of handles) {
    const hit: Hit | null = axisDragHandleHit(probe, handle);
    if (hit) return hit;
  }
  return null;
}

export function partAt(element: Drawn, spec: ChartSpec, pointer: PixelPoint): Hit | null {
  const probe: Probe = { element, spec, pointer, origin: element.getBoundingClientRect() };
  return (
    marksHit(probe) ??
    legendHit(probe) ??
    titleHit(probe) ??
    axisTitleHit(probe) ??
    axisDragHit(probe)
  );
}
