// A chart changed by its human: every change is a new `Spec`, the old one stays for Undo. Its numbers are never changed here. Pure,
// no DOM and no Plotly, node checks it (tests/ui/chart_edits.test.ts).
import type { ChartSpec } from "./chart.ts";
import { type Pen, RED } from "./picture_marks.ts";

type Obj = Record<string, unknown>;
export type Px = { x: number; y: number };
/** One axis as a mark is placed on it: a pixel as its value and back. `log`: the value of a label there is a power of ten. */
export type Rule = { at: (px: number) => unknown; px: (v: unknown) => number; log: boolean };
/** Where a mark is placed: on the axes under it, or on the paper beside them. */
export type Frame = { xref: string; yref: string; x: Rule; y: Rule };
/** A mark of a chart: Plotly keeps words and arrows apart from lines. */
export type MarkAt = { list: "annotations" | "shapes"; i: number };

const obj = (v: unknown): Obj =>
  typeof v === "object" && v !== null && !Array.isArray(v) ? (v as Obj) : {};
const list = (v: unknown): Obj[] => (Array.isArray(v) ? (v as Obj[]) : []);
const words = (v: unknown): string =>
  String((typeof v === "string" ? v : obj(v).text) ?? "").replace(/<br\s*\/?>/g, "\n");
const withLayout = (s: ChartSpec, to: Obj): ChartSpec => ({ ...s, layout: { ...s.layout, ...to } });
const title = (now: unknown, text: string): Obj => ({
  ...obj(now),
  text: text.replaceAll("\n", "<br>"),
});

export const titleOf = (s: ChartSpec): string => words(s.layout?.title);
export const titled = (s: ChartSpec, text: string): ChartSpec =>
  withLayout(s, { title: title(s.layout?.title, text) });

/** An axis by its name in the layout (`xaxis2`). */
export const axisOf = (s: ChartSpec, axis: string): Obj => obj(s.layout?.[axis]);
export const axisTitle = (s: ChartSpec, axis: string): string => words(axisOf(s, axis).title);
export const axisNamed = (s: ChartSpec, axis: string, text: string): ChartSpec =>
  withLayout(s, { [axis]: { ...axisOf(s, axis), title: title(axisOf(s, axis).title, text) } });
/** Its ends, in the values themselves (a log scale keeps powers of ten); null: Plotly chooses. */
export function ranged(
  s: ChartSpec,
  axis: string,
  ends: readonly [number, number] | null,
  log: boolean,
): ChartSpec {
  const { range: _, autorange: __, ...rest } = axisOf(s, axis);
  if (ends === null) return withLayout(s, { [axis]: rest });
  const range = log ? ends.map(Math.log10) : [...ends];
  return withLayout(s, { [axis]: { ...rest, range, autorange: false } });
}
/** The words and arrows on the axis stay on their values: on a log scale Plotly wants those as powers of ten. */
export function scaled(s: ChartSpec, axis: string, type: "linear" | "log"): ChartSpec {
  const was = axisOf(s, axis).type;
  const now = ranged(s, axis, null, false);
  const [way, ref] = [axis[0], axis.replace("axis", "")];
  const to = (v: unknown) =>
    typeof v !== "number" || (was === "log") === (type === "log")
      ? v
      : type === "log"
        ? Math.log10(v)
        : 10 ** v;
  const notes = list(s.layout?.annotations).map((m) => ({
    ...m,
    ...((m[`${way}ref`] ?? way) === ref ? { [way]: to(m[way]) } : {}),
    ...(m[`a${way}ref`] === ref ? { [`a${way}`]: to(m[`a${way}`]) } : {}),
  }));
  return withLayout(now, {
    [axis]: { ...axisOf(now, axis), type },
    ...(notes.length > 0 ? { annotations: notes } : {}),
  });
}

const trace = (s: ChartSpec, i: number, to: Obj): ChartSpec => ({
  ...s,
  data: s.data.with(i, { ...s.data[i], ...to }),
});
export const nameOf = (s: ChartSpec, i: number): string => String(s.data[i]?.name ?? "");
/** Plotly Express writes the name into the words of the pointer too. */
export function renamedTrace(s: ChartSpec, i: number, name: string): ChartSpec {
  const { hovertemplate: hover, name: was } = s.data[i];
  const says = typeof hover === "string" && typeof was === "string" && was !== "";
  return trace(s, i, {
    name,
    ...(says ? { hovertemplate: hover.replaceAll(`=${was}<`, `=${name}<`) } : {}),
  });
}
export const recoloured = (s: ChartSpec, i: number, colour: string): ChartSpec =>
  trace(s, i, {
    marker: { ...obj(s.data[i].marker), color: colour },
    ...(s.data[i].type === "bar" ? {} : { line: { ...obj(s.data[i].line), color: colour } }),
  });
/** The slice `n` of a pie in another colour. `now`: what each slice has; without it Plotly would deal its colours out again. */
export function slice(
  s: ChartSpec,
  i: number,
  n: number,
  colour: string,
  now: readonly (string | null)[],
): ChartSpec {
  return trace(s, i, { marker: { ...obj(s.data[i].marker), colors: now.with(n, colour) } });
}

export const LOOKS = { line: "Line", dash: "Dashed", points: "Points", bar: "Bars" } as const;
export type PlotlySeriesStyle = keyof typeof LOOKS;
const PLAIN = new Set([undefined, "scatter", "scattergl", "bar"]);
/** How a trace is drawn, when it could be drawn another way; null: it could not. */
export function lookOf(s: ChartSpec, i: number): PlotlySeriesStyle | null {
  const t = s.data[i];
  if (!PLAIN.has(t.type as string | undefined) || t.y === undefined || t.x === undefined)
    return null;
  if ((t.fill !== undefined && t.fill !== "none") || t.stackgroup) return null;
  if (t.type === "bar") return "bar";
  if (typeof t.mode === "string" && !t.mode.includes("lines")) return "points";
  const { dash = "solid" } = obj(t.line);
  return dash === "solid" ? "line" : "dash";
}
/** `colour`: what it is drawn with now, which another kind would not keep. */
export function drawnAs(
  s: ChartSpec,
  i: number,
  look: PlotlySeriesStyle,
  colour: string | null,
): ChartSpec {
  const t = s.data[i];
  const now = colour === null ? s : recoloured(s, i, colour);
  if (look === "bar") return trace(now, i, { type: "bar" });
  const mode = typeof t.mode === "string" && t.mode.includes("lines") ? t.mode : "lines+markers";
  return trace(now, i, {
    type: t.type === "bar" || t.type === undefined ? "scatter" : t.type,
    mode: look === "points" ? "markers" : mode,
    line: {
      ...obj(now.data[i].line),
      ...(colour ? { color: colour } : {}),
      dash: look === "dash" ? "dash" : "solid",
    },
  });
}
export const isHidden = (s: ChartSpec, i: number): boolean => s.data[i].visible === "legendonly";
export const hidden = (s: ChartSpec, i: number, on: boolean): ChartSpec =>
  trace(s, i, { visible: on ? "legendonly" : true });

/** The legend with its top left corner at a share of the plot. */
export const legendAt = (s: ChartSpec, x: number, y: number): ChartSpec => {
  const { xref: _, yref: __, ...rest } = obj(s.layout?.legend);
  return withLayout(s, { legend: { ...rest, x, y, xanchor: "left", yanchor: "top" } });
};

// --- the human's marks: Plotly draws them, so a saved picture and the agent see them too

const NOTE = "note"; // what tells the human's shapes from the agent's
const lined = (r: Rule, px: number): unknown => (r.log ? 10 ** Number(r.at(px)) : r.at(px)); // a shape has the value itself
const pxLined = (r: Rule, v: unknown): number => r.px(r.log ? Math.log10(Number(v)) : v);
const pathSafeValue = (v: unknown) => String(v).replace(" ", "_"); // a date with its time, inside a path

/** The path of a line through `at`. */
const pathOf = (f: Frame, at: readonly Px[]) =>
  `M${at.map((p) => `${pathSafeValue(lined(f.x, p.x))},${pathSafeValue(lined(f.y, p.y))}`).join("L")}`;
const pointsOf = (f: Frame, path: unknown): Px[] =>
  String(path)
    .slice(1)
    .split("L")
    .map((p) => {
      const [x, y] = p
        .split(",")
        .map((v) => (/^-?[\d.]+(e[-+]?\d+)?$/i.test(v) ? Number(v) : v.replace("_", " ")));
      return { x: pxLined(f.x, x), y: pxLined(f.y, y) };
    });

/** `s` with a mark drawn from the first of `at` to the last; `colour` as the picture's marks have. */
export function marked(
  s: ChartSpec,
  pen: Pen,
  at: readonly Px[],
  f: Frame,
): { spec: ChartSpec; mark: MarkAt } {
  const [a, b] = [at[0], at[at.length - 1]];
  const where = { name: NOTE, xref: f.xref, yref: f.yref };
  const add = (to: MarkAt["list"], mark: Obj) => {
    const now = list(s.layout?.[to]);
    return {
      spec: withLayout(s, { [to]: [...now, { ...where, ...mark }] }),
      mark: { list: to, i: now.length },
    };
  };
  if (pen === "text")
    return add("annotations", {
      x: f.x.at(a.x),
      y: f.y.at(a.y),
      text: "Note",
      showarrow: false,
      xanchor: "left",
      bgcolor: "rgba(255,255,255,.85)", // to be read over bars too
      font: { color: RED, size: 16 },
    });
  if (pen === "arrow") {
    const paper = f.xref === "paper"; // there Plotly knows the tail by its distance only
    return add("annotations", {
      x: f.x.at(b.x),
      y: f.y.at(b.y),
      ...(paper
        ? { ax: a.x - b.x, ay: a.y - b.y }
        : { axref: f.xref, ayref: f.yref, ax: f.x.at(a.x), ay: f.y.at(a.y) }),
      text: "",
      showarrow: true,
      arrowhead: 2,
      arrowwidth: 2.5,
      arrowcolor: RED,
    });
  }
  const line = { color: RED, width: 3 };
  if (pen === "pen") return add("shapes", { type: "path", path: pathOf(f, at), line });
  const box = {
    x0: lined(f.x, a.x),
    y0: lined(f.y, a.y),
    x1: lined(f.x, b.x),
    y1: lined(f.y, b.y),
  };
  return add("shapes", { type: pen === "oval" ? "circle" : "rect", ...box, line });
}

/** The marks that can be taken hold of: every word and arrow, and the lines the human drew. */
export const marksOf = (s: ChartSpec): MarkAt[] => [
  ...list(s.layout?.annotations).map((_, i) => ({ list: "annotations" as const, i })),
  ...list(s.layout?.shapes).flatMap((m, i) =>
    m.name === NOTE ? [{ list: "shapes" as const, i }] : [],
  ),
];
export const markAt = (s: ChartSpec, m: MarkAt): Obj => list(s.layout?.[m.list])[m.i] ?? {};
const remarked = (s: ChartSpec, m: MarkAt, to: Obj | null): ChartSpec => {
  const now = list(s.layout?.[m.list]);
  return withLayout(s, {
    [m.list]: to ? now.with(m.i, { ...now[m.i], ...to }) : now.toSpliced(m.i, 1),
  });
};
export const unmarked = (s: ChartSpec, m: MarkAt): ChartSpec => remarked(s, m, null);
export const markText = (s: ChartSpec, m: MarkAt): string => words(markAt(s, m).text);
export const markWritten = (s: ChartSpec, m: MarkAt, text: string): ChartSpec =>
  remarked(s, m, { text: text.replaceAll("\n", "<br>") });
export const markColour = (s: ChartSpec, m: MarkAt): string | null => {
  const mark = markAt(s, m);
  const c = m.list === "shapes" ? obj(mark.line).color : (obj(mark.font).color ?? mark.arrowcolor);
  return typeof c === "string" ? c : null;
};
export const markColoured = (s: ChartSpec, m: MarkAt, color: string): ChartSpec => {
  const mark = markAt(s, m);
  if (m.list === "shapes") return remarked(s, m, { line: { ...obj(mark.line), color } });
  return remarked(s, m, {
    font: { ...obj(mark.font), color },
    ...(mark.showarrow === false ? {} : { arrowcolor: color }),
  });
};

/** The line of a mark in pixels, to know whether the pointer is on it; words have none. */
export function outline(s: ChartSpec, m: MarkAt, f: Frame): Px[] {
  const mark = markAt(s, m);
  if (m.list === "annotations") {
    if (mark.showarrow === false) return [];
    const to = {
      x: f.x.px(mark.x) + Number(mark.xshift ?? 0),
      y: f.y.px(mark.y) - Number(mark.yshift ?? 0),
    };
    const tail = (ref: unknown, v: unknown, r: Rule, end: number, usual: number) =>
      ref === undefined || ref === "pixel" ? end + Number(v ?? usual) : r.px(v);
    return [
      {
        x: tail(mark.axref, mark.ax, f.x, to.x, -10),
        y: tail(mark.ayref, mark.ay, f.y, to.y, -30),
      },
      to,
    ];
  }
  if (mark.type === "path") return pointsOf(f, mark.path);
  const [x0, x1] = [pxLined(f.x, mark.x0), pxLined(f.x, mark.x1)];
  const [y0, y1] = [pxLined(f.y, mark.y0), pxLined(f.y, mark.y1)];
  if (mark.type !== "circle")
    return [
      { x: x0, y: y0 },
      { x: x1, y: y0 },
      { x: x1, y: y1 },
      { x: x0, y: y1 },
      { x: x0, y: y0 },
    ];
  return Array.from({ length: 33 }, (_, i) => {
    const t = (i / 32) * 2 * Math.PI;
    return {
      x: (x0 + x1) / 2 + ((x1 - x0) / 2) * Math.cos(t),
      y: (y0 + y1) / 2 + ((y1 - y0) / 2) * Math.sin(t),
    };
  });
}

/** How far `p` is from the line through `at`. */
export const farFrom = (p: Px, at: readonly Px[]): number =>
  at.slice(1).reduce((far, b, i) => {
    const a = at[i];
    const [dx, dy] = [b.x - a.x, b.y - a.y];
    const t = Math.min(
      1,
      Math.max(0, ((p.x - a.x) * dx + (p.y - a.y) * dy) / (dx * dx + dy * dy || 1)),
    );
    return Math.min(far, Math.hypot(p.x - a.x - t * dx, p.y - a.y - t * dy));
  }, Number.POSITIVE_INFINITY);

/** The mark moved by `d` pixels. */
export function markMoved(s: ChartSpec, m: MarkAt, d: Px, f: Frame): ChartSpec {
  const mark = markAt(s, m);
  const on = (r: Rule, v: unknown, by: number) => r.at(r.px(v) + by);
  if (m.list === "annotations")
    return remarked(s, m, {
      x: on(f.x, mark.x, d.x),
      y: on(f.y, mark.y, d.y),
      ...(mark.axref && mark.axref !== "pixel" ? { ax: on(f.x, mark.ax, d.x) } : {}),
      ...(mark.ayref && mark.ayref !== "pixel" ? { ay: on(f.y, mark.ay, d.y) } : {}),
    });
  if (mark.type === "path")
    return remarked(s, m, {
      path: pathOf(
        f,
        pointsOf(f, mark.path).map((p) => ({ x: p.x + d.x, y: p.y + d.y })),
      ),
    });
  const by = (r: Rule, v: unknown, n: number) => lined(r, pxLined(r, v) + n);
  return remarked(s, m, {
    x0: by(f.x, mark.x0, d.x),
    x1: by(f.x, mark.x1, d.x),
    y0: by(f.y, mark.y0, d.y),
    y1: by(f.y, mark.y1, d.y),
  });
}

/** What was changed from `a` to `b`, in words for the agent that may draw the chart again. */
export function changesOf(a: ChartSpec, b: ChartSpec): string {
  const out: string[] = [];
  const said = (what: string, was: unknown, now: unknown) => {
    if (JSON.stringify(was) !== JSON.stringify(now))
      out.push(`- ${what}: ${now === undefined ? "as Plotly chooses" : JSON.stringify(now)}`);
  };
  said("title", titleOf(a), titleOf(b));
  for (const key of Object.keys(b.layout ?? {}).filter((k) => /^[xy]axis\d*$/.test(k))) {
    const [was, now] = [axisOf(a, key), axisOf(b, key)];
    said(`layout.${key}.title`, axisTitle(a, key), axisTitle(b, key));
    said(`layout.${key}.range`, was.range, now.range);
    if (now.type !== undefined) said(`layout.${key}.type`, was.type, now.type);
  }
  b.data.forEach((now, i) => {
    const was = a.data[i] ?? {};
    const who = `trace "${was.name ?? i}"`;
    said(`${who} name`, was.name, now.name);
    said(`${who} colour`, obj(was.marker).color, obj(now.marker).color);
    if (obj(now.marker).colors)
      said(`${who} slice colours`, obj(was.marker).colors, obj(now.marker).colors);
    if (lookOf(a, i) !== lookOf(b, i))
      out.push(`- ${who}: drawn as ${LOOKS[lookOf(b, i) ?? "line"].toLowerCase()}`);
    if (isHidden(a, i) !== isHidden(b, i))
      out.push(`- ${who}: ${isHidden(b, i) ? "hidden (visible: legendonly)" : "shown"}`);
  });
  const { x, y } = obj(b.layout?.legend);
  const from = obj(a.layout?.legend);
  if (x !== from.x || y !== from.y)
    out.push(`- layout.legend: moved to x ${Number(x).toFixed(2)}, y ${Number(y).toFixed(2)}`);
  for (const key of ["annotations", "shapes"]) {
    const [was, now] = [list(a.layout?.[key]), list(b.layout?.[key])];
    const news = (of: Obj[], than: Obj[]) => {
      const old = new Set(than.map((m) => JSON.stringify(m)));
      // a line drawn by hand is seen in the picture; as numbers it is only long
      return of
        .map((m) => JSON.stringify(m))
        .filter((m) => !old.has(m) && !m.includes('"type":"path"'));
    };
    const [added, gone] = [news(now, was), news(was, now)];
    if (added.length > 0) out.push(`- layout.${key}, with these: [${added.join(",")}]`);
    if (gone.length > 0) out.push(`- layout.${key}, without: [${gone.join(",")}]`);
  }
  return out.join("\n");
}
