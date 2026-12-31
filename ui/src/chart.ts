import { truncate } from "./format.ts";

export type ChartSpec = {
  data: Record<string, unknown>[];
  layout?: Record<string, unknown>;
};

type Axis = { _id?: string; type?: string; title?: { text?: string } };
export type RawPoint = {
  curveNumber: number;
  pointNumber?: number | number[];
  pointNumbers?: number[];
  x?: unknown;
  y?: unknown;
  z?: unknown;
  label?: unknown;
  value?: unknown;
  percent?: number;
  text?: unknown;
  customdata?: unknown;
  fullData?: { name?: string; type?: string; xaxis?: unknown; yaxis?: unknown };
  xaxis?: Axis;
  yaxis?: Axis;
};
export type RawArea = {
  points: RawPoint[];
  range?: Record<string, [unknown, unknown]>;
};

export type Pin = {
  xref: string;
  yref: string;
  x: unknown;
  y: unknown;
  end: { x: unknown; y: unknown } | null;
  log: { x: boolean; y: boolean };
};
export type Picked = { label: string; words: string; pin: Pin | null };

type Say = (value: unknown) => string;
type NamedValue = { name: string; text: string };

const MAX_VALUE_CHARS: number = 120;
const MAX_CUSTOM_DATA_CHARS: number = 200;
const MAX_LABEL_CHARS: number = 90;
const MAX_AREA_VALUE_CHARS: number = 40;
const MAX_LISTED_AREA_POINTS: number = 10;
const SIGNIFICANT_DIGITS: number = 6;

function valueText(value: unknown): string {
  if (typeof value === "string") return value;
  return typeof value === "number" ? String(value) : JSON.stringify(value);
}

const rounded = (value: unknown): string =>
  typeof value === "number"
    ? String(Number(value.toPrecision(SIGNIFICANT_DIGITS)))
    : valueText(value).replace(/(\d\d:\d\d(?::\d\d)?)\.\d+$/, "$1");

const isPresent = (value: unknown): boolean =>
  value !== undefined && value !== null && value !== "";

const axisName = (axis: Axis | undefined, fallback: string): string =>
  axis?.title?.text?.replace(/<[^>]*>|^Click to enter .* title$/g, "").trim() || fallback;

function sliceValues(point: RawPoint, say: Say): NamedValue[] {
  const share: NamedValue[] =
    point.percent === undefined
      ? []
      : [{ name: "share", text: `${(point.percent * 100).toFixed(1)}%` }];
  return [
    { name: "slice", text: say(point.label) },
    { name: "value", text: say(point.value) },
    ...share,
  ];
}

function valuesOf(point: RawPoint, say: Say = valueText): NamedValue[] {
  if (!isPresent(point.x) && (isPresent(point.label) || isPresent(point.value)))
    return sliceValues(point, say);
  return [
    { name: axisName(point.xaxis, "x"), value: point.x },
    { name: axisName(point.yaxis, "y"), value: point.y },
    { name: "z", value: point.z },
  ].flatMap(({ name, value }): NamedValue[] =>
    isPresent(value) ? [{ name, text: say(value) }] : [],
  );
}

const traceName = (point: RawPoint): string => point.fullData?.name ?? `trace ${point.curveNumber}`;

function placeInTrace(point: RawPoint): string {
  if (point.pointNumbers?.length) return `made of ${point.pointNumbers.length} values`;
  if (point.pointNumber === undefined) return "";
  return `index ${valueText(point.pointNumber)} of trace ${point.curveNumber}, both counted from 0`;
}

function wordsOf(point: RawPoint, name: string): string {
  const said: string = valuesOf(point)
    .map((value: NamedValue): string => `${value.name} = ${truncate(value.text, MAX_VALUE_CHARS)}`)
    .join(", ");
  return [
    `"${name}": ${said}`,
    placeInTrace(point),
    isPresent(point.text) ? `text ${truncate(valueText(point.text), MAX_VALUE_CHARS)}` : "",
    isPresent(point.customdata)
      ? `customdata ${truncate(JSON.stringify(point.customdata), MAX_CUSTOM_DATA_CHARS)}`
      : "",
  ]
    .filter(Boolean)
    .join("; ");
}

function labelOf(point: RawPoint, name: string): string {
  const shownName: string = /^trace \d+$/.test(name) ? "" : name;
  const parts: string[] = [
    shownName,
    ...valuesOf(point, rounded).map((value: NamedValue): string => value.text),
  ];
  return truncate(parts.filter(Boolean).join(" · "), MAX_LABEL_CHARS);
}

const isLog = (axis: Axis | undefined): boolean => axis?.type === "log";

function pointPin(point: RawPoint): Pin | null {
  const { xaxis, yaxis, x, y } = point;
  if (!(xaxis?._id && yaxis?._id && isPresent(x) && isPresent(y))) return null;
  return {
    xref: xaxis._id,
    yref: yaxis._id,
    x,
    y,
    end: null,
    log: { x: isLog(xaxis), y: isLog(yaxis) },
  };
}

export function pointOf(point: RawPoint): Picked {
  const name: string = traceName(point);
  return {
    label: labelOf(point, name),
    words: `the point ${wordsOf(point, name)}`,
    pin: pointPin(point),
  };
}

function countsByTrace(points: readonly RawPoint[]): string {
  const amounts: Map<string, number> = new Map<string, number>();
  for (const point of points) {
    const name: string = traceName(point);
    amounts.set(name, (amounts.get(name) ?? 0) + 1);
  }
  return [...amounts].map(([name, amount]): string => `"${name}": ${amount}`).join(", ");
}

function sidesText(range: NonNullable<RawArea["range"]>, first: RawPoint): string {
  return Object.entries(range)
    .map(([id, [start, end]]): string => {
      const axis: Axis | undefined = id.startsWith("x") ? first.xaxis : first.yaxis;
      return `, ${axisName(axis, id)} from ${rounded(start)} to ${rounded(end)}`;
    })
    .join("");
}

function listedPoints(points: readonly RawPoint[]): string {
  const listed: string = points
    .slice(0, MAX_LISTED_AREA_POINTS)
    .map((point: RawPoint): string =>
      valuesOf(point)
        .map((value: NamedValue): string => truncate(value.text, MAX_AREA_VALUE_CHARS))
        .join(", "),
    )
    .join(" | ");
  return points.length > MAX_LISTED_AREA_POINTS ? `${listed} | …` : listed;
}

function areaPin(range: NonNullable<RawArea["range"]>, first: RawPoint): Pin | null {
  const { xaxis, yaxis } = first;
  const x: [unknown, unknown] | undefined = range[xaxis?._id ?? ""];
  const y: [unknown, unknown] | undefined = range[yaxis?._id ?? ""];
  if (!(x && y && xaxis?._id && yaxis?._id)) return pointPin(first);
  return {
    xref: xaxis._id,
    yref: yaxis._id,
    x: x[0],
    y: y[0],
    end: { x: x[1], y: y[1] },
    log: { x: isLog(xaxis), y: isLog(yaxis) },
  };
}

export function areaOf(area: RawArea | undefined): Picked | null {
  const first: RawPoint | undefined = area?.points[0];
  if (!area || !first) return null;
  const { points, range = {} } = area;
  const amount: string = points.length === 1 ? "1 point" : `${points.length} points`;
  return {
    label: `An area with ${amount}`,
    words: `an area${sidesText(range, first)}, holding ${amount} (${countsByTrace(points)}): ${listedPoints(points)}`,
    pin: areaPin(range, first),
  };
}

const SELECTABLE_TRACE_TYPES: ReadonlySet<unknown> = new Set([
  undefined,
  "scatter",
  "scattergl",
  "bar",
  "histogram",
  "box",
  "violin",
  "waterfall",
  "funnel",
]);
export const selects = (spec: ChartSpec): boolean =>
  spec.data.some((trace): boolean => SELECTABLE_TRACE_TYPES.has(trace.type));

const listOf = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
const GOLD: string = "#ffcb47";
const INK: string = "#2a1e00";
const PIN_LABEL_OFFSET_PX: number = 22;

function pinLabel(pin: Pin, number: number): Record<string, unknown> {
  const power = (value: unknown, log: boolean): unknown =>
    log ? Math.log10(Number(value)) : value;
  return {
    xref: pin.xref,
    yref: pin.yref,
    x: power(pin.x, pin.log.x),
    y: power(pin.y, pin.log.y),
    text: `<b>${number}</b>`,
    showarrow: false,
    yshift: pin.end ? 0 : PIN_LABEL_OFFSET_PX,
    bgcolor: GOLD,
    bordercolor: INK,
    borderwidth: 1,
    borderpad: 4,
    font: { color: INK, size: 14 },
  };
}

function pinBoxes(pin: Pin | null): Record<string, unknown>[] {
  if (!pin?.end) return [];
  return [
    {
      type: "rect",
      xref: pin.xref,
      yref: pin.yref,
      x0: pin.x,
      y0: pin.y,
      x1: pin.end.x,
      y1: pin.end.y,
      line: { color: INK, width: 1.5, dash: "dot" },
      fillcolor: GOLD,
      opacity: 0.25,
    },
  ];
}

const isInlineImage = (image: unknown): boolean =>
  String((image as { source?: unknown } | null)?.source).startsWith("data:");

const withoutRemoteImages = (images: unknown): unknown[] => listOf(images).filter(isInlineImage);

type PlotlyObject = Record<string, unknown>;

const isObject = (value: unknown): value is PlotlyObject =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const BUILT_IN_STYLE: RegExp = /^[a-z0-9-]+$/;
const MAP_KEY: RegExp = /^(?:map|mapbox)\d*$/;

function inlineTrace(trace: PlotlyObject): PlotlyObject {
  if (typeof trace.geojson !== "string") return trace;
  const { geojson: _remote, ...inline } = trace;
  return inline;
}

export const tracesOf = (spec: ChartSpec): ChartSpec["data"] =>
  spec.data.map((trace) => ({ ...inlineTrace(trace) }));

function inlineMap(map: PlotlyObject): PlotlyObject {
  const { style, layers, ...rest } = map;
  return {
    ...rest,
    ...(typeof style === "string" && BUILT_IN_STYLE.test(style) ? { style } : {}),
    layers: listOf(layers).filter((layer) => isObject(layer) && isObject(layer.source)),
  };
}

function inlineLayout(layout: PlotlyObject): PlotlyObject {
  const inline: PlotlyObject = { ...layout, images: withoutRemoteImages(layout.images) };
  for (const [key, value] of Object.entries(layout)) {
    if (MAP_KEY.test(key) && isObject(value)) inline[key] = inlineMap(value);
  }
  return inline;
}

function inlineTemplate(template: unknown): PlotlyObject | undefined {
  if (!isObject(template)) return undefined;
  const { layout, data } = template;
  return {
    layout: isObject(layout) ? inlineLayout(layout) : {},
    data: Object.fromEntries(
      Object.entries(isObject(data) ? data : {}).map(([type, traces]) => [
        type,
        listOf(traces).filter(isObject).map(inlineTrace),
      ]),
    ),
  };
}

export function layoutWith(
  spec: ChartSpec,
  pins: readonly (Pin | null)[] = [],
  extra: Record<string, unknown> = {},
): Record<string, unknown> {
  const layout: Record<string, unknown> = structuredClone(spec.layout ?? {});
  const labels: Record<string, unknown>[] = pins.flatMap(
    (pin: Pin | null, index: number): Record<string, unknown>[] =>
      pin === null ? [] : [pinLabel(pin, index + 1)],
  );
  const template: PlotlyObject | undefined = inlineTemplate(layout.template);
  return {
    ...inlineLayout(layout),
    ...extra,
    template,
    annotations: [...listOf(layout.annotations), ...labels],
    shapes: [...listOf(layout.shapes), ...pins.flatMap(pinBoxes)],
    selections: [],
  };
}
