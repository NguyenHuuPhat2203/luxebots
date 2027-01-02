import type { ChartSpec } from "./chart.ts";
import { type Pen, RED } from "./picture_marks.ts";

type PlotlyObject = Record<string, unknown>;
export type PixelPoint = { x: number; y: number };
export type Rule = {
  valueAt: (pixel: number) => unknown;
  toPixel: (value: unknown) => number;
  log: boolean;
};
export type Frame = { xref: string; yref: string; x: Rule; y: Rule };
export type MarkAt = { list: "annotations" | "shapes"; i: number };
type Placed = { spec: ChartSpec; mark: MarkAt };

const objectOf = (value: unknown): PlotlyObject =>
  typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as PlotlyObject)
    : {};
const objectsOf = (value: unknown): PlotlyObject[] =>
  Array.isArray(value) ? (value as PlotlyObject[]) : [];
const wordsOf = (value: unknown): string =>
  String((typeof value === "string" ? value : objectOf(value).text) ?? "").replace(
    /<br\s*\/?>/g,
    "\n",
  );
const withLayout = (spec: ChartSpec, changes: PlotlyObject): ChartSpec => ({
  ...spec,
  layout: { ...spec.layout, ...changes },
});
const titleWith = (current: unknown, text: string): PlotlyObject => ({
  ...objectOf(current),
  text: text.replaceAll("\n", "<br>"),
});

export const titleOf = (spec: ChartSpec): string => wordsOf(spec.layout?.title);
export const titled = (spec: ChartSpec, text: string): ChartSpec =>
  withLayout(spec, { title: titleWith(spec.layout?.title, text) });

export const axisOf = (spec: ChartSpec, axis: string): PlotlyObject =>
  objectOf(spec.layout?.[axis]);
export const axisTitle = (spec: ChartSpec, axis: string): string =>
  wordsOf(axisOf(spec, axis).title);
export const axisNamed = (spec: ChartSpec, axis: string, text: string): ChartSpec =>
  withLayout(spec, {
    [axis]: { ...axisOf(spec, axis), title: titleWith(axisOf(spec, axis).title, text) },
  });

export function withAxisRange(
  spec: ChartSpec,
  axis: string,
  ends: readonly [number, number] | null,
  log: boolean,
): ChartSpec {
  const { range, autorange, ...rest } = axisOf(spec, axis);
  if (ends === null) return withLayout(spec, { [axis]: rest });
  const nextRange: number[] = log ? ends.map(Math.log10) : [...ends];
  return withLayout(spec, { [axis]: { ...rest, range: nextRange, autorange: false } });
}

function rescaledNotes(spec: ChartSpec, axis: string, type: "linear" | "log"): PlotlyObject[] {
  const wasLog: boolean = axisOf(spec, axis).type === "log";
  const letter: string = axis[0];
  const reference: string = axis.replace("axis", "");
  const convert = (value: unknown): unknown => {
    if (typeof value !== "number" || wasLog === (type === "log")) return value;
    return type === "log" ? Math.log10(value) : 10 ** value;
  };
  return objectsOf(spec.layout?.annotations).map(
    (note: PlotlyObject): PlotlyObject => ({
      ...note,
      ...((note[`${letter}ref`] ?? letter) === reference
        ? { [letter]: convert(note[letter]) }
        : {}),
      ...(note[`a${letter}ref`] === reference
        ? { [`a${letter}`]: convert(note[`a${letter}`]) }
        : {}),
    }),
  );
}

export function withAxisScale(spec: ChartSpec, axis: string, type: "linear" | "log"): ChartSpec {
  const unranged: ChartSpec = withAxisRange(spec, axis, null, false);
  const notes: PlotlyObject[] = rescaledNotes(spec, axis, type);
  return withLayout(unranged, {
    [axis]: { ...axisOf(unranged, axis), type },
    ...(notes.length > 0 ? { annotations: notes } : {}),
  });
}

const withTrace = (spec: ChartSpec, index: number, changes: PlotlyObject): ChartSpec => ({
  ...spec,
  data: spec.data.with(index, { ...spec.data[index], ...changes }),
});
export const nameOf = (spec: ChartSpec, index: number): string =>
  String(spec.data[index]?.name ?? "");
export function renamedTrace(spec: ChartSpec, index: number, name: string): ChartSpec {
  const { hovertemplate: hover, name: previous } = spec.data[index];
  const mentionsName: boolean =
    typeof hover === "string" && typeof previous === "string" && previous !== "";
  return withTrace(spec, index, {
    name,
    ...(mentionsName
      ? { hovertemplate: (hover as string).replaceAll(`=${previous}<`, `=${name}<`) }
      : {}),
  });
}
export const recoloured = (spec: ChartSpec, index: number, colour: string): ChartSpec => {
  const trace: PlotlyObject = spec.data[index];
  return withTrace(spec, index, {
    marker: { ...objectOf(trace.marker), color: colour },
    ...(trace.type === "bar" ? {} : { line: { ...objectOf(trace.line), color: colour } }),
  });
};
export function slice(
  spec: ChartSpec,
  index: number,
  sliceIndex: number,
  colour: string,
  current: readonly (string | null)[],
): ChartSpec {
  return withTrace(spec, index, {
    marker: { ...objectOf(spec.data[index].marker), colors: current.with(sliceIndex, colour) },
  });
}

export const LOOKS: {
  readonly line: "Line";
  readonly dash: "Dashed";
  readonly points: "Points";
  readonly bar: "Bars";
} = { line: "Line", dash: "Dashed", points: "Points", bar: "Bars" } as const;
export type PlotlySeriesStyle = keyof typeof LOOKS;
const RESTYLABLE_TYPES: ReadonlySet<unknown> = new Set([undefined, "scatter", "scattergl", "bar"]);

function canRestyle(trace: PlotlyObject): boolean {
  if (!RESTYLABLE_TYPES.has(trace.type) || trace.y === undefined || trace.x === undefined)
    return false;
  const isFilled: boolean = trace.fill !== undefined && trace.fill !== "none";
  return !(isFilled || trace.stackgroup);
}

export function lookOf(spec: ChartSpec, index: number): PlotlySeriesStyle | null {
  const trace: PlotlyObject = spec.data[index];
  if (!canRestyle(trace)) return null;
  if (trace.type === "bar") return "bar";
  if (typeof trace.mode === "string" && !trace.mode.includes("lines")) return "points";
  const { dash = "solid" } = objectOf(trace.line);
  return dash === "solid" ? "line" : "dash";
}

export function drawnAs(
  spec: ChartSpec,
  index: number,
  look: PlotlySeriesStyle,
  colour: string | null,
): ChartSpec {
  const trace: PlotlyObject = spec.data[index];
  const coloured: ChartSpec = colour === null ? spec : recoloured(spec, index, colour);
  if (look === "bar") return withTrace(coloured, index, { type: "bar" });
  const lineMode: string =
    typeof trace.mode === "string" && trace.mode.includes("lines") ? trace.mode : "lines+markers";
  return withTrace(coloured, index, {
    type: trace.type === "bar" || trace.type === undefined ? "scatter" : trace.type,
    mode: look === "points" ? "markers" : lineMode,
    line: {
      ...objectOf(coloured.data[index].line),
      ...(colour ? { color: colour } : {}),
      dash: look === "dash" ? "dash" : "solid",
    },
  });
}
export const isHidden = (spec: ChartSpec, index: number): boolean =>
  spec.data[index].visible === "legendonly";
export const withTraceHidden = (spec: ChartSpec, index: number, isOff: boolean): ChartSpec =>
  withTrace(spec, index, { visible: isOff ? "legendonly" : true });

export const legendAt = (spec: ChartSpec, x: number, y: number): ChartSpec => {
  const { xref, yref, ...rest } = objectOf(spec.layout?.legend);
  return withLayout(spec, { legend: { ...rest, x, y, xanchor: "left", yanchor: "top" } });
};

const HUMAN_SHAPE_NAME: string = "note";
const shapeValue = (rule: Rule, pixel: number): unknown =>
  rule.log ? 10 ** Number(rule.valueAt(pixel)) : rule.valueAt(pixel);
const shapePixel = (rule: Rule, value: unknown): number =>
  rule.toPixel(rule.log ? Math.log10(Number(value)) : value);
const pathSafeValue = (value: unknown): string => String(value).replace(" ", "_");

const pathOf = (frame: Frame, points: readonly PixelPoint[]): string =>
  `M${points
    .map(
      (point: PixelPoint): string =>
        `${pathSafeValue(shapeValue(frame.x, point.x))},${pathSafeValue(shapeValue(frame.y, point.y))}`,
    )
    .join("L")}`;

const pathValue = (text: string): number | string =>
  /^-?[\d.]+(e[-+]?\d+)?$/i.test(text) ? Number(text) : text.replace("_", " ");

const pointsOf = (frame: Frame, path: unknown): PixelPoint[] =>
  String(path)
    .slice(1)
    .split("L")
    .map((pair: string): PixelPoint => {
      const [x, y] = pair.split(",").map(pathValue);
      return { x: shapePixel(frame.x, x), y: shapePixel(frame.y, y) };
    });

function appended(spec: ChartSpec, list: MarkAt["list"], mark: PlotlyObject): Placed {
  const current: PlotlyObject[] = objectsOf(spec.layout?.[list]);
  return {
    spec: withLayout(spec, { [list]: [...current, mark] }),
    mark: { list, i: current.length },
  };
}

type Stroke = { points: readonly PixelPoint[]; frame: Frame };
type Ends = { start: PixelPoint; end: PixelPoint };

function textMark(frame: Frame, { start }: Ends): PlotlyObject {
  return {
    x: frame.x.valueAt(start.x),
    y: frame.y.valueAt(start.y),
    text: "Note",
    showarrow: false,
    xanchor: "left",
    bgcolor: "rgba(255,255,255,.85)",
    font: { color: RED, size: 16 },
  };
}

function arrowMark(frame: Frame, { start, end }: Ends): PlotlyObject {
  const onPaper: boolean = frame.xref === "paper";
  const tail: PlotlyObject = onPaper
    ? { ax: start.x - end.x, ay: start.y - end.y }
    : {
        axref: frame.xref,
        ayref: frame.yref,
        ax: frame.x.valueAt(start.x),
        ay: frame.y.valueAt(start.y),
      };
  return {
    x: frame.x.valueAt(end.x),
    y: frame.y.valueAt(end.y),
    ...tail,
    text: "",
    showarrow: true,
    arrowhead: 2,
    arrowwidth: 2.5,
    arrowcolor: RED,
  };
}

function shapeMark(pen: Pen, { points, frame }: Stroke, { start, end }: Ends): PlotlyObject {
  const line: PlotlyObject = { color: RED, width: 3 };
  if (pen === "pen") return { type: "path", path: pathOf(frame, points), line };
  return {
    type: pen === "oval" ? "circle" : "rect",
    x0: shapeValue(frame.x, start.x),
    y0: shapeValue(frame.y, start.y),
    x1: shapeValue(frame.x, end.x),
    y1: shapeValue(frame.y, end.y),
    line,
  };
}

export function withMark(
  spec: ChartSpec,
  pen: Pen,
  points: readonly PixelPoint[],
  frame: Frame,
): Placed {
  const ends: Ends = { start: points[0], end: points[points.length - 1] };
  const anchor: PlotlyObject = { name: HUMAN_SHAPE_NAME, xref: frame.xref, yref: frame.yref };
  if (pen === "text") return appended(spec, "annotations", { ...anchor, ...textMark(frame, ends) });
  if (pen === "arrow")
    return appended(spec, "annotations", { ...anchor, ...arrowMark(frame, ends) });
  return appended(spec, "shapes", { ...anchor, ...shapeMark(pen, { points, frame }, ends) });
}

export const marksOf = (spec: ChartSpec): MarkAt[] => [
  ...objectsOf(spec.layout?.annotations).map(
    (_, index: number): MarkAt => ({ list: "annotations", i: index }),
  ),
  ...objectsOf(spec.layout?.shapes).flatMap((shape: PlotlyObject, index: number): MarkAt[] =>
    shape.name === HUMAN_SHAPE_NAME ? [{ list: "shapes", i: index }] : [],
  ),
];
export const markAt = (spec: ChartSpec, handle: MarkAt): PlotlyObject =>
  objectsOf(spec.layout?.[handle.list])[handle.i] ?? {};
const remarked = (spec: ChartSpec, handle: MarkAt, changes: PlotlyObject | null): ChartSpec => {
  const current: PlotlyObject[] = objectsOf(spec.layout?.[handle.list]);
  return withLayout(spec, {
    [handle.list]: changes
      ? current.with(handle.i, { ...current[handle.i], ...changes })
      : current.toSpliced(handle.i, 1),
  });
};
export const unmarked = (spec: ChartSpec, handle: MarkAt): ChartSpec =>
  remarked(spec, handle, null);
export const markText = (spec: ChartSpec, handle: MarkAt): string =>
  wordsOf(markAt(spec, handle).text);
export const markWritten = (spec: ChartSpec, handle: MarkAt, text: string): ChartSpec =>
  remarked(spec, handle, { text: text.replaceAll("\n", "<br>") });
export const markColour = (spec: ChartSpec, handle: MarkAt): string | null => {
  const mark: PlotlyObject = markAt(spec, handle);
  const colour: unknown =
    handle.list === "shapes"
      ? objectOf(mark.line).color
      : (objectOf(mark.font).color ?? mark.arrowcolor);
  return typeof colour === "string" ? colour : null;
};
export const markColoured = (spec: ChartSpec, handle: MarkAt, color: string): ChartSpec => {
  const mark: PlotlyObject = markAt(spec, handle);
  if (handle.list === "shapes")
    return remarked(spec, handle, { line: { ...objectOf(mark.line), color } });
  return remarked(spec, handle, {
    font: { ...objectOf(mark.font), color },
    ...(mark.showarrow === false ? {} : { arrowcolor: color }),
  });
};

type TailAxis = { reference: unknown; value: unknown; rule: Rule; head: number; usual: number };

const tailPixel = ({ reference, value, rule, head, usual }: TailAxis): number =>
  reference === undefined || reference === "pixel"
    ? head + Number(value ?? usual)
    : rule.toPixel(value);

function annotationOutline(mark: PlotlyObject, frame: Frame): PixelPoint[] {
  if (mark.showarrow === false) return [];
  const head: PixelPoint = {
    x: frame.x.toPixel(mark.x) + Number(mark.xshift ?? 0),
    y: frame.y.toPixel(mark.y) - Number(mark.yshift ?? 0),
  };
  const tail: PixelPoint = {
    x: tailPixel({
      reference: mark.axref,
      value: mark.ax,
      rule: frame.x,
      head: head.x,
      usual: -10,
    }),
    y: tailPixel({
      reference: mark.ayref,
      value: mark.ay,
      rule: frame.y,
      head: head.y,
      usual: -30,
    }),
  };
  return [tail, head];
}

const OVAL_SEGMENTS: number = 32;

function boxOutline(mark: PlotlyObject, frame: Frame): PixelPoint[] {
  const x0: number = shapePixel(frame.x, mark.x0);
  const x1: number = shapePixel(frame.x, mark.x1);
  const y0: number = shapePixel(frame.y, mark.y0);
  const y1: number = shapePixel(frame.y, mark.y1);
  if (mark.type !== "circle")
    return [
      { x: x0, y: y0 },
      { x: x1, y: y0 },
      { x: x1, y: y1 },
      { x: x0, y: y1 },
      { x: x0, y: y0 },
    ];
  return Array.from({ length: OVAL_SEGMENTS + 1 }, (_, index: number): PixelPoint => {
    const angle: number = (index / OVAL_SEGMENTS) * 2 * Math.PI;
    return {
      x: (x0 + x1) / 2 + ((x1 - x0) / 2) * Math.cos(angle),
      y: (y0 + y1) / 2 + ((y1 - y0) / 2) * Math.sin(angle),
    };
  });
}

export function outline(spec: ChartSpec, handle: MarkAt, frame: Frame): PixelPoint[] {
  const mark: PlotlyObject = markAt(spec, handle);
  if (handle.list === "annotations") return annotationOutline(mark, frame);
  if (mark.type === "path") return pointsOf(frame, mark.path);
  return boxOutline(mark, frame);
}

function segmentDistance(point: PixelPoint, start: PixelPoint, end: PixelPoint): number {
  const stepX: number = end.x - start.x;
  const stepY: number = end.y - start.y;
  const projection: number =
    ((point.x - start.x) * stepX + (point.y - start.y) * stepY) /
    (stepX * stepX + stepY * stepY || 1);
  const share: number = Math.min(1, Math.max(0, projection));
  return Math.hypot(point.x - start.x - share * stepX, point.y - start.y - share * stepY);
}

export const farFrom = (point: PixelPoint, line: readonly PixelPoint[]): number =>
  line
    .slice(1)
    .reduce(
      (nearest: number, end: PixelPoint, index: number): number =>
        Math.min(nearest, segmentDistance(point, line[index], end)),
      Number.POSITIVE_INFINITY,
    );

function movedAnnotation(mark: PlotlyObject, drag: PixelPoint, frame: Frame): PlotlyObject {
  const shifted = (rule: Rule, value: unknown, by: number): unknown =>
    rule.valueAt(rule.toPixel(value) + by);
  return {
    x: shifted(frame.x, mark.x, drag.x),
    y: shifted(frame.y, mark.y, drag.y),
    ...(mark.axref && mark.axref !== "pixel" ? { ax: shifted(frame.x, mark.ax, drag.x) } : {}),
    ...(mark.ayref && mark.ayref !== "pixel" ? { ay: shifted(frame.y, mark.ay, drag.y) } : {}),
  };
}

function movedShape(mark: PlotlyObject, drag: PixelPoint, frame: Frame): PlotlyObject {
  if (mark.type === "path") {
    const moved: PixelPoint[] = pointsOf(frame, mark.path).map(
      (point: PixelPoint): PixelPoint => ({ x: point.x + drag.x, y: point.y + drag.y }),
    );
    return { path: pathOf(frame, moved) };
  }
  const shifted = (rule: Rule, value: unknown, by: number): unknown =>
    shapeValue(rule, shapePixel(rule, value) + by);
  return {
    x0: shifted(frame.x, mark.x0, drag.x),
    x1: shifted(frame.x, mark.x1, drag.x),
    y0: shifted(frame.y, mark.y0, drag.y),
    y1: shifted(frame.y, mark.y1, drag.y),
  };
}

export function markMoved(
  spec: ChartSpec,
  handle: MarkAt,
  drag: PixelPoint,
  frame: Frame,
): ChartSpec {
  const mark: PlotlyObject = markAt(spec, handle);
  const move: typeof movedShape = handle.list === "annotations" ? movedAnnotation : movedShape;
  return remarked(spec, handle, move(mark, drag, frame));
}

type Report = string[];

function reportIfChanged(report: Report, what: string, was: unknown, current: unknown): void {
  if (JSON.stringify(was) === JSON.stringify(current)) return;
  const said: string = current === undefined ? "as Plotly chooses" : JSON.stringify(current);
  report.push(`- ${what}: ${said}`);
}

type Versions = { before: ChartSpec; after: ChartSpec };

function reportAxes(report: Report, { before, after }: Versions): void {
  for (const key of Object.keys(after.layout ?? {}).filter((name) => /^[xy]axis\d*$/.test(name))) {
    const was: PlotlyObject = axisOf(before, key);
    const current: PlotlyObject = axisOf(after, key);
    reportIfChanged(report, `layout.${key}.title`, axisTitle(before, key), axisTitle(after, key));
    reportIfChanged(report, `layout.${key}.range`, was.range, current.range);
    if (current.type !== undefined)
      reportIfChanged(report, `layout.${key}.type`, was.type, current.type);
  }
}

function reportTrace(report: Report, { before, after }: Versions, index: number): void {
  const current: PlotlyObject = after.data[index];
  const was: PlotlyObject = before.data[index] ?? {};
  const who: string = `trace "${was.name ?? index}"`;
  reportIfChanged(report, `${who} name`, was.name, current.name);
  reportIfChanged(
    report,
    `${who} colour`,
    objectOf(was.marker).color,
    objectOf(current.marker).color,
  );
  if (objectOf(current.marker).colors)
    reportIfChanged(
      report,
      `${who} slice colours`,
      objectOf(was.marker).colors,
      objectOf(current.marker).colors,
    );
  if (lookOf(before, index) !== lookOf(after, index))
    report.push(`- ${who}: drawn as ${LOOKS[lookOf(after, index) ?? "line"].toLowerCase()}`);
  if (isHidden(before, index) !== isHidden(after, index))
    report.push(`- ${who}: ${isHidden(after, index) ? "hidden (visible: legendonly)" : "shown"}`);
}

function reportLegend(report: Report, { before, after }: Versions): void {
  const { x, y } = objectOf(after.layout?.legend);
  const previous: PlotlyObject = objectOf(before.layout?.legend);
  if (x !== previous.x || y !== previous.y)
    report.push(`- layout.legend: moved to x ${Number(x).toFixed(2)}, y ${Number(y).toFixed(2)}`);
}

function newIn(marks: PlotlyObject[], others: PlotlyObject[]): string[] {
  const known: Set<string> = new Set(others.map((mark) => JSON.stringify(mark)));
  return marks
    .map((mark) => JSON.stringify(mark))
    .filter((text: string): boolean => !known.has(text) && !text.includes('"type":"path"'));
}

function reportMarks(report: Report, { before, after }: Versions): void {
  for (const key of ["annotations", "shapes"]) {
    const was: PlotlyObject[] = objectsOf(before.layout?.[key]);
    const current: PlotlyObject[] = objectsOf(after.layout?.[key]);
    const added: string[] = newIn(current, was);
    const gone: string[] = newIn(was, current);
    if (added.length > 0) report.push(`- layout.${key}, with these: [${added.join(",")}]`);
    if (gone.length > 0) report.push(`- layout.${key}, without: [${gone.join(",")}]`);
  }
}

export function changesOf(before: ChartSpec, after: ChartSpec): string {
  const report: Report = [];
  const versions: Versions = { before, after };
  reportIfChanged(report, "title", titleOf(before), titleOf(after));
  reportAxes(report, versions);
  for (const index of after.data.keys()) reportTrace(report, versions, index);
  reportLegend(report, versions);
  reportMarks(report, versions);
  return report.join("\n");
}
