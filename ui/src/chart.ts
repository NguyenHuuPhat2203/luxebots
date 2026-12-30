// A chart's points as the human picks them: pure, no React, no DOM and no Plotly, so node checks it (tests/ui/chart.test.ts).

/** A chart as it is kept: Plotly's traces and layout. */
export type ChartSpec = {
  data: Record<string, unknown>[];
  layout?: Record<string, unknown>;
};

type Axis = { _id?: string; type?: string; title?: { text?: string } };
/** What Plotly says of a point that was clicked or selected; which fields there are depends on the kind of trace. */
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
  /** the trace as it is drawn; `xaxis`: which one it is drawn on (`x2`) */
  fullData?: { name?: string; type?: string; xaxis?: unknown; yaxis?: unknown };
  xaxis?: Axis;
  yaxis?: Axis;
};
/** What Plotly says of a drag with the select tool: the points, and the sides of the box by axis (`x`, `y2`). */
export type RawArea = {
  points: RawPoint[];
  range?: Record<string, [unknown, unknown]>;
};

/** Where a mark is drawn: a point of two axes, or the box between two. */
export type Pin = {
  xref: string;
  yref: string;
  x: unknown;
  y: unknown;
  /** the box's other corner; null: a point */
  to: { x: unknown; y: unknown } | null;
  /** the axes with a log scale: a label's place on one is a power of ten, a box's is not */
  log: { x: boolean; y: boolean };
};
/** What was picked: `label` for the human, `words` for the agent; `pin` null: this kind of chart has no axes to draw it on. */
export type Picked = { label: string; words: string; pin: Pin | null };

const valueText = (v: unknown): string =>
  typeof v === "string" ? v : typeof v === "number" ? String(v) : JSON.stringify(v);
const truncate = (s: string, n: number) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
/** A number or a date without the digits a mouse leaves behind. */
const rounded = (v: unknown): string =>
  typeof v === "number"
    ? String(Number(v.toPrecision(6)))
    : valueText(v).replace(/(\d\d:\d\d(?::\d\d)?)\.\d+$/, "$1");
const has = (v: unknown) => v !== undefined && v !== null && v !== "";

/** An axis nobody named carries Plotly's own "Click to enter X axis title". */
const axisName = (axis: Axis | undefined, fallback: string): string =>
  axis?.title?.text?.replace(/<[^>]*>|^Click to enter .* title$/g, "").trim() || fallback;

/** The values of a point, each with its axis' name, written by `say`. */
function values(p: RawPoint, say = valueText): [string, string][] {
  // a bar has a label and a value too, beside its axes
  if (!has(p.x) && (has(p.label) || has(p.value)))
    return [
      ["slice", say(p.label)],
      ["value", say(p.value)],
      ...(p.percent === undefined
        ? []
        : [["share", `${(p.percent * 100).toFixed(1)}%`] as [string, string]]),
    ];
  const at: [string, unknown][] = [
    [axisName(p.xaxis, "x"), p.x],
    [axisName(p.yaxis, "y"), p.y],
    ["z", p.z],
  ];
  return at.flatMap(([k, v]) => (has(v) ? [[k, say(v)] as [string, string]] : []));
}

/** The point Plotly named; its place in the trace leads the agent to its row. */
export function pointOf(p: RawPoint): Picked {
  const name = p.fullData?.name ?? `trace ${p.curveNumber}`;
  const at = values(p);
  const said = at.map(([k, v]) => `${k} = ${truncate(v, 120)}`).join(", ");
  const n = p.pointNumbers?.length
    ? `made of ${p.pointNumbers.length} values`
    : p.pointNumber === undefined
      ? ""
      : `index ${valueText(p.pointNumber)} of trace ${p.curveNumber}, both counted from 0`; // two panels may name theirs the same
  const more = [
    has(p.text) ? `text ${truncate(valueText(p.text), 120)}` : "",
    has(p.customdata) ? `customdata ${truncate(JSON.stringify(p.customdata), 200)}` : "",
  ];
  const words = [`"${name}": ${said}`, n, ...more].filter(Boolean).join("; ");
  return {
    // a trace nobody named is called "trace 0": no word for a human
    label: truncate(
      [/^trace \d+$/.test(name) ? "" : name, ...values(p, rounded).map(([, v]) => v)]
        .filter(Boolean)
        .join(" · "),
      90,
    ),
    words: `the point ${words}`,
    pin:
      p.xaxis?._id && p.yaxis?._id && has(p.x) && has(p.y)
        ? {
            xref: p.xaxis._id,
            yref: p.yaxis._id,
            x: p.x,
            y: p.y,
            to: null,
            log: { x: p.xaxis.type === "log", y: p.yaxis.type === "log" },
          }
        : null,
  };
}

/** How many points of an area are written out; the rest are counted. */
const NAMED = 10;

/** The area Plotly named, and what is in it; null: no point is. */
export function areaOf(area: RawArea | undefined): Picked | null {
  const first = area?.points[0];
  if (!area || !first) return null;
  const { points, range = {} } = area;
  const by = new Map<string, number>();
  for (const p of points) {
    const name = p.fullData?.name ?? `trace ${p.curveNumber}`;
    by.set(name, (by.get(name) ?? 0) + 1);
  }
  const sides = Object.entries(range).map(([id, [a, b]]) => {
    const axis = id.startsWith("x") ? first.xaxis : first.yaxis;
    return `${axisName(axis, id)} from ${rounded(a)} to ${rounded(b)}`;
  });
  const counts = [...by].map(([name, n]) => `"${name}": ${n}`).join(", ");
  const listed = points
    .slice(0, NAMED)
    .map((p) =>
      values(p)
        .map(([, v]) => truncate(v, 40))
        .join(", "),
    )
    .join(" | ");
  const [x, y] = [range[first.xaxis?._id ?? ""], range[first.yaxis?._id ?? ""]];
  const many = points.length === 1 ? "1 point" : `${points.length} points`;
  return {
    label: `An area with ${many}`,
    words:
      `an area${sides.length > 0 ? `, ${sides.join(", ")}` : ""}, holding ${many} (${counts}): ${listed}` +
      (points.length > NAMED ? " | …" : ""),
    pin:
      x && y && first.xaxis?._id && first.yaxis?._id
        ? {
            xref: first.xaxis._id,
            yref: first.yaxis._id,
            x: x[0],
            y: y[0],
            to: { x: x[1], y: y[1] },
            log: { x: first.xaxis.type === "log", y: first.yaxis.type === "log" },
          }
        : pointOf(first).pin,
  };
}

/** The kinds of trace whose points a box can select. */
const SELECTS = new Set([
  undefined, // Plotly's own default is a scatter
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
  spec.data.some((t) => SELECTS.has(t.type as string | undefined));

const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const GOLD = "#ffcb47";
const INK = "#2a1e00";

/** The layout a chart is drawn with: its own, filling its box, with a gold number at each pin (null: none is drawn). */
export function layoutWith(
  spec: ChartSpec,
  pins: readonly (Pin | null)[] = [],
  more: Record<string, unknown> = {},
): Record<string, unknown> {
  const layout = structuredClone(spec.layout ?? {});
  const power = (v: unknown, log: boolean) => (log ? Math.log10(Number(v)) : v);
  const labels = pins.flatMap((p, i) =>
    p === null
      ? []
      : [
          {
            xref: p.xref,
            yref: p.yref,
            x: power(p.x, p.log.x),
            y: power(p.y, p.log.y),
            text: `<b>${i + 1}</b>`,
            showarrow: false,
            yshift: p.to ? 0 : 22, // over its point, which stays to be seen
            bgcolor: GOLD,
            bordercolor: INK,
            borderwidth: 1,
            borderpad: 4,
            font: { color: INK, size: 14 },
          },
        ],
  );
  const boxes = pins.flatMap((p) =>
    p?.to
      ? [
          {
            type: "rect",
            xref: p.xref,
            yref: p.yref,
            x0: p.x,
            y0: p.y,
            x1: p.to.x,
            y1: p.to.y,
            line: { color: INK, width: 1.5, dash: "dot" },
            fillcolor: GOLD,
            opacity: 0.25,
          },
        ]
      : [],
  );
  return {
    ...layout,
    ...more,
    annotations: [...list(layout.annotations), ...labels],
    // one from the web would tell its server that the chart was looked at
    images: list(layout.images).filter((i) =>
      String((i as { source?: unknown } | null)?.source).startsWith("data:"),
    ),
    shapes: [...list(layout.shapes), ...boxes],
    selections: [],
  };
}
