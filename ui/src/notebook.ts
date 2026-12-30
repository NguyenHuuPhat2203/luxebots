// A Jupyter notebook read for showing it: pure, no React and no DOM, so node checks it (tests/ui/notebook.test.ts).
import type { ChartSpec } from "./chart.ts";

export type Output =
  | { t: "text"; v: string; failed: boolean }
  | { t: "image"; src: string }
  | { t: "chart"; spec: ChartSpec };
export type Cell = {
  kind: "markdown" | "code" | "raw";
  source: string;
  /** the number Jupyter gave its last run; null: it did not run */
  run: number | null;
  outputs: Output[];
};

/** Jupyter keeps a text whole or as its lines. */
const joined = (v: unknown): string =>
  Array.isArray(v) ? v.join("") : typeof v === "string" ? v : "";
// biome-ignore lint/suspicious/noControlCharactersInRegex: the colours of a terminal are control characters
const COLOURS = /\x1b\[[0-9;]*m/g;

type Json = Record<string, unknown>;
const object = (v: unknown): Json => (typeof v === "object" && v !== null ? (v as Json) : {});

/** The best of the forms an output is kept in. A table's HTML is not shown: its text says the same. */
function bestOutput(data: Json): Output | null {
  const chart = data["application/vnd.plotly.v1+json"];
  if (Array.isArray(object(chart).data)) return { t: "chart", spec: chart as ChartSpec };
  for (const type of ["image/png", "image/jpeg", "image/gif"])
    if (data[type])
      return { t: "image", src: `data:${type};base64,${joined(data[type]).replace(/\s/g, "")}` };
  if (data["image/svg+xml"])
    return {
      t: "image",
      src: `data:image/svg+xml,${encodeURIComponent(joined(data["image/svg+xml"]))}`,
    };
  const text = joined(data["text/plain"]);
  return text ? { t: "text", v: text, failed: false } : null;
}

function outputOf(raw: unknown): Output | null {
  const o = object(raw);
  if (o.output_type === "stream")
    return { t: "text", v: joined(o.text).replace(COLOURS, ""), failed: false };
  if (o.output_type === "error") {
    const trace = Array.isArray(o.traceback) ? o.traceback.join("\n") : "";
    return {
      t: "text",
      v: (trace || `${o.ename}: ${o.evalue}`).replace(COLOURS, ""),
      failed: true,
    };
  }
  return bestOutput(object(o.data));
}

/** The cells of a notebook's text; null: it is none, or of a format before 4 (2013). */
export function readNotebook(text: string): Cell[] | null {
  let cells: unknown;
  try {
    cells = object(JSON.parse(text)).cells;
  } catch {
    return null;
  }
  if (!Array.isArray(cells)) return null;
  return cells.map(object).map((c) => ({
    kind: c.cell_type === "markdown" || c.cell_type === "code" ? c.cell_type : "raw",
    source: joined(c.source),
    run: typeof c.execution_count === "number" ? c.execution_count : null,
    outputs: (Array.isArray(c.outputs) ? c.outputs : []).flatMap((o) => outputOf(o) ?? []),
  }));
}
