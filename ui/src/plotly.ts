import { request } from "./api.ts";
import { type ChartSpec, layoutWith, type Pin, tracesOf } from "./chart.ts";

type PlotlyFigure = { data: ChartSpec["data"]; layout: Record<string, unknown> };

export type Plotly = {
  react: (
    element: HTMLElement,
    data: ChartSpec["data"],
    layout: object,
    config: Record<string, unknown>,
  ) => Promise<unknown>;
  toImage: (
    figure: PlotlyFigure,
    options: { format: "png" | "jpeg"; width: number; height: number },
  ) => Promise<string>;
  purge: (element: HTMLElement) => void;
  Plots: { resize: (element: HTMLElement) => void };
};
let loading: Promise<Plotly> | null = null;

export function plotly(): Promise<Plotly> {
  loading ??= import("plotly.js-dist-min").then((module) => {
    const loaded = module as Plotly & { default?: Plotly };
    return loaded.default ?? loaded;
  });
  loading.catch(() => {
    loading = null;
  });
  return loading;
}

const MAX_CACHED_SPECS = 50;
const specByUrl = new Map<string, Promise<ChartSpec>>();

async function canvasSpec(url: string): Promise<ChartSpec> {
  const reply = await request<ChartSpec>(url);
  if (!reply.ok) throw new Error(reply.error);
  return reply.body;
}

async function fileSpec(url: string): Promise<ChartSpec> {
  const reply = await request<{ text: string | null; why?: string }>(url);
  if (!reply.ok) throw new Error(reply.error);
  if (reply.body.text === null) throw new Error(reply.body.why);
  const spec = JSON.parse(reply.body.text) as ChartSpec;
  if (!Array.isArray(spec?.data)) throw new Error("This file is not a chart.");
  return spec;
}

export type SpecSource = { isFromCanvas: boolean };

export function specAt(url: string, { isFromCanvas }: SpecSource): Promise<ChartSpec> {
  if (!isFromCanvas) return fileSpec(url);
  const known = specByUrl.get(url);
  if (known) return known;
  const asked = canvasSpec(url);
  const oldest = specByUrl.keys().next().value;
  if (specByUrl.size >= MAX_CACHED_SPECS && oldest !== undefined) specByUrl.delete(oldest);
  specByUrl.set(url, asked);
  asked.catch(() => specByUrl.delete(url));
  return asked;
}

const DEFAULT_WIDTH_PX = 1000;
const DEFAULT_HEIGHT_PX = 620;

const numberOr = (value: unknown, fallback: number): number =>
  typeof value === "number" ? value : fallback;

export async function pictureOf(
  spec: ChartSpec,
  format: "png" | "jpeg" = "png",
  pins: readonly (Pin | null)[] = [],
): Promise<string> {
  const plotlyLibrary = await plotly();
  const { layout = {} } = spec;
  const figure: PlotlyFigure = {
    data: structuredClone(tracesOf(spec)),
    layout: layoutWith(spec, pins),
  };
  return plotlyLibrary.toImage(figure, {
    format,
    width: numberOr(layout.width, DEFAULT_WIDTH_PX),
    height: numberOr(layout.height, DEFAULT_HEIGHT_PX),
  });
}
