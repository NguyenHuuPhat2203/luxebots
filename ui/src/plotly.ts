// Plotly, which draws the charts: large, so it is loaded with the first one.
import { request } from "./api.ts";
import { layoutWith, type Pin, type ChartSpec } from "./chart.ts";

type Plotly = typeof import("plotly.js-dist-min");
let loading: Promise<Plotly> | null = null;

export function plotly(): Promise<Plotly> {
  loading ??= import("plotly.js-dist-min").then(
    (m) => (m as Plotly & { default?: Plotly }).default ?? m,
  );
  loading.catch(() => {
    loading = null; // the next chart asks again
  });
  return loading;
}

const specByUrl = new Map<string, Promise<ChartSpec>>();

/** The chart at an address of the server. One on the Canvas never changes, being named by its bytes (`kept`). */
export function specAt(url: string, kept: boolean): Promise<ChartSpec> {
  const known = kept ? specByUrl.get(url) : undefined;
  if (known) return known;
  const asked = kept
    ? request<ChartSpec>(url).then((r) => {
        if (!r.ok) throw new Error(r.error);
        return r.body;
      })
    : request<{ text: string | null; why?: string }>(url).then((r) => {
        if (!r.ok) throw new Error(r.error);
        if (r.body.text === null) throw new Error(r.body.why);
        const spec = JSON.parse(r.body.text) as ChartSpec;
        if (!Array.isArray(spec?.data)) throw new Error("This file is not a chart.");
        return spec;
      });
  if (kept) {
    specByUrl.set(url, asked);
    asked.catch(() => specByUrl.delete(url));
  }
  return asked;
}

const numberOr = (v: unknown, otherwise: number) => (typeof v === "number" ? v : otherwise);

/** The chart as a picture (a data URL), with the pins on it: for a tile, the chat, a saved page or a message. */
export async function pictureOf(
  spec: ChartSpec,
  format: "png" | "jpeg" = "png",
  pins: readonly (Pin | null)[] = [],
): Promise<string> {
  const P = await plotly();
  const { layout = {} } = spec;
  return P.toImage(
    { data: structuredClone(spec.data), layout: layoutWith(spec, pins) } as never,
    { format, width: numberOr(layout.width, 1000), height: numberOr(layout.height, 620) } as never,
  );
}
