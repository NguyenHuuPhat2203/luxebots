// What of a drawn chart is under the pointer: read off the elements Plotly made.
import type { Picked, RawPoint, ChartSpec } from "./chart.ts";
import {
  farFrom,
  type Frame,
  type MarkAt,
  markAt,
  marksOf,
  outline,
  type Px,
  type Rule,
} from "./chart_edits.ts";

/** A side of what was picked, in the window's pixels. */
export type Sides = { left: number; top: number; right: number; bottom: number };

/** A slice of a pie: its place among the values, and the colour each of them has. */
export type Slice = { n: number; name: string; colours: (string | null)[] };

/** A part of a chart that can be changed. */
export type ChartPart =
  | {
      k: "trace";
      i: number;
      colour: string | null;
      point: Picked | null;
      slice: Slice | null;
    }
  | { k: "title" }
  | { k: "axis"; axis: string; type: string; ends: [number, number] | null }
  | { k: "mark"; mark: MarkAt };
/** `moves`: what a drag of it moves. */
export type Hit = { part: ChartPart | null; sides: Sides; moves: "mark" | "legend" | null };

type Axis = RawPoint["xaxis"] & {
  _offset: number;
  _length: number;
  type?: string;
  range?: unknown[];
  p2r: (px: number) => unknown;
  r2p: (v: unknown) => number;
};
type Trace = {
  index?: number;
  type?: string;
  marker?: { color?: unknown };
  line?: { color?: unknown };
};
/** What Plotly adds to the element it draws in. */
export type Drawn = HTMLDivElement & {
  on?: (event: string, fn: (e: never) => void) => void;
  _fullData?: Trace[];
  _fullLayout?: Record<string, unknown> & {
    _size: { l: number; t: number; w: number; h: number };
    _subplots?: { cartesian?: string[] };
    annotations?: { xref: string; yref: string }[];
    shapes?: { xref: string; yref: string }[];
  };
  calcdata?: { i?: number; color?: string }[][];
};

const HIT_RADIUS_PX = 8; // px
const axisKey = (ref: string) => `${ref[0]}axis${ref.slice(1)}`;

/** One side of a frame: an axis by its short name (`x2`), or the paper; null: a place Plotly alone knows (`x domain`). */
function rule(el: Drawn, ref: string): Rule | null {
  const l = el._fullLayout;
  if (!l) return null;
  const { l: left, t, w, h } = l._size;
  if (ref === "paper")
    return { at: (px) => (px - left) / w, px: (v) => left + Number(v) * w, log: false };
  if (ref === "paper-y")
    return { at: (px) => 1 - (px - t) / h, px: (v) => t + (1 - Number(v)) * h, log: false };
  const a = l[axisKey(ref)] as Axis | undefined;
  if (!/^[xy]\d*$/.test(ref) || !a?.p2r) return null;
  return {
    at: (px) => a.p2r(px - a._offset),
    px: (v) => a.r2p(v) + a._offset,
    log: a.type === "log",
  };
}
function frame(el: Drawn, xref: string, yref: string): Frame | null {
  const [x, y] = [rule(el, xref), rule(el, yref === "paper" ? "paper-y" : yref)];
  return x && y ? { xref, yref, x, y } : null;
}

/** Where a mark begun at `p` belongs: the axes there, so that it stays on the values when the chart is zoomed; else the paper. */
export function frameAt(el: Drawn, p: Px): Frame | null {
  for (const id of el._fullLayout?._subplots?.cartesian ?? []) {
    const [, xref, yref] = /^(x\d*)(y\d*)$/.exec(id) ?? [];
    const [x, y] = [el._fullLayout?.[axisKey(xref)], el._fullLayout?.[axisKey(yref)]] as (
      | Axis
      | undefined
    )[];
    const on = (a: Axis | undefined, v: number) =>
      a !== undefined && v >= a._offset && v <= a._offset + a._length;
    if (on(x, p.x) && on(y, p.y)) return frame(el, xref, yref);
  }
  return frame(el, "paper", "paper");
}
export function frameOf(el: Drawn, m: MarkAt): Frame | null {
  const full = el._fullLayout?.[m.list]?.[m.i];
  return full ? frame(el, full.xref, full.yref) : null;
}

/** The colour a trace is drawn with; null: it has several. */
export function colourOf(el: Drawn, i: number): string | null {
  const t = el._fullData?.find((x) => x.index === i);
  const c =
    t?.type === "scatter" || t?.type === "scattergl"
      ? (t.line?.color ?? t.marker?.color)
      : t?.marker?.color;
  return typeof c === "string" ? c : null;
}
export function sliceOf(el: Drawn, i: number, n: number, name: unknown): Slice {
  const colours: (string | null)[] = [];
  for (const p of el.calcdata?.[i] ?? []) if (p.i !== undefined) colours[p.i] = p.color ?? null;
  return { n, name: String(name), colours: Array.from(colours, (c) => c ?? null) };
}

const holds = (r: DOMRect, e: Px, by = 0) =>
  r.width > 0 &&
  e.x >= r.left - by &&
  e.x <= r.right + by &&
  e.y >= r.top - by &&
  e.y <= r.bottom + by;

/** The part under `at` (the window's pixels) that is no point of the data: those Plotly names itself. */
export function partAt(el: Drawn, spec: ChartSpec, at: Px): Hit | null {
  const own = el.getBoundingClientRect();
  const p = { x: at.x - own.left, y: at.y - own.top };
  for (const mark of marksOf(spec).toReversed()) {
    const part = { k: "mark", mark } as const;
    if (mark.list === "annotations" && markAt(spec, mark).text !== "") {
      const r = el
        .querySelector(`.annotation[data-index="${mark.i}"] .annotation-text-g`)
        ?.getBoundingClientRect();
      if (r && holds(r, at, 4)) return { part, sides: r, moves: "mark" };
    }
    const f = frameOf(el, mark);
    const line = f ? outline(spec, mark, f) : [];
    if (farFrom(p, line) > HIT_RADIUS_PX) continue;
    const [xs, ys] = [line.map((q) => q.x + own.left), line.map((q) => q.y + own.top)];
    const sides = {
      left: Math.min(...xs),
      top: Math.min(...ys),
      right: Math.max(...xs),
      bottom: Math.max(...ys),
    };
    return { part, sides, moves: "mark" };
  }
  const legend = el.querySelector(".legend")?.getBoundingClientRect();
  if (legend && holds(legend, at)) {
    for (const row of Array.from(el.querySelectorAll(".legend .traces"))) {
      const r = row.getBoundingClientRect();
      if (at.y < r.top || at.y > r.bottom || at.x < r.left) continue;
      const d = (
        row as Element & {
          __data__?: { trace?: { index?: number; type?: string }; i?: number; label?: unknown }[];
        }
      ).__data__?.[0];
      const i = d?.trace?.index;
      if (i === undefined) continue;
      const slice =
        d?.trace?.type === "pie" && d.i !== undefined ? sliceOf(el, i, d.i, d.label) : null;
      const colour = slice ? slice.colours[slice.n] : colourOf(el, i);
      return { part: { k: "trace", i, colour, point: null, slice }, sides: r, moves: "legend" };
    }
    return { part: null, sides: legend, moves: "legend" };
  }
  const name = el.querySelector(".g-gtitle")?.getBoundingClientRect();
  if (name && holds(name, at, 6)) return { part: { k: "title" }, sides: name, moves: null };
  for (const t of Array.from(el.querySelectorAll("[class^='g-x'], [class^='g-y']"))) {
    const ref = /^g-([xy]\d*)title/.exec(t.getAttribute("class") ?? "")?.[1];
    const r = t.getBoundingClientRect();
    if (ref && holds(r, at, 6)) return axisHit(el, ref, r);
  }
  for (const t of Array.from(el.querySelectorAll("rect.drag[data-subplot]"))) {
    const way = /\b(?:ew|[ew]|ns|[ns])drag\b/.exec(t.getAttribute("class") ?? "")?.[0];
    const [, x, y] = /^(x\d*)(y\d*)$/.exec(t.getAttribute("data-subplot") ?? "") ?? [];
    const r = t.getBoundingClientRect();
    if (!way || !x || !holds(r, at)) continue;
    // the numbers of the whole side, not the third of it the pointer is on
    const up = /[ns]/.test(way.slice(0, -4));
    const a = el._fullLayout?.[axisKey(up ? y : x)] as Axis;
    const start = a._offset + (up ? own.top : own.left);
    const sides = up
      ? { left: r.left, right: r.right, top: start, bottom: start + a._length }
      : { left: start, right: start + a._length, top: r.top, bottom: r.bottom };
    return axisHit(el, up ? y : x, sides);
  }
  return null;
}

function axisHit(el: Drawn, ref: string, sides: Sides): Hit {
  const a = el._fullLayout?.[axisKey(ref)] as Axis;
  const type = a.type ?? "linear";
  const ends = (type === "log" ? a.range?.map((v) => 10 ** Number(v)) : a.range?.map(Number)) ?? [];
  return {
    part: {
      k: "axis",
      axis: axisKey(ref),
      type,
      ends: type === "linear" || type === "log" ? [ends[0], ends[1]] : null,
    },
    sides,
    moves: null,
  };
}
