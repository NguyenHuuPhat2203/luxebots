import type { ChartSpec } from "./chart.ts";

export type Output =
  | { kind: "text"; text: string; failed: boolean }
  | { kind: "image"; src: string }
  | { kind: "chart"; spec: ChartSpec };
export type Cell = {
  kind: "markdown" | "code" | "raw";
  source: string;
  run: number | null;
  outputs: Output[];
};

const textOfLines = (value: unknown): string => {
  if (Array.isArray(value)) return value.join("");
  return typeof value === "string" ? value : "";
};

const ESCAPE = String.fromCharCode(27);
const TERMINAL_COLOURS = new RegExp(`${ESCAPE}\\[[0-9;]*m`, "g");

type JsonObject = Record<string, unknown>;
const objectOf = (value: unknown): JsonObject =>
  typeof value === "object" && value !== null ? (value as JsonObject) : {};

const isChartSpec = (value: unknown): value is ChartSpec => Array.isArray(objectOf(value).data);

function imageOf(data: JsonObject): Output | null {
  for (const type of ["image/png", "image/jpeg", "image/gif"])
    if (data[type]) {
      const base64 = textOfLines(data[type]).replace(/\s/g, "");
      return { kind: "image", src: `data:${type};base64,${base64}` };
    }
  const svg = data["image/svg+xml"];
  if (!svg) return null;
  return { kind: "image", src: `data:image/svg+xml,${encodeURIComponent(textOfLines(svg))}` };
}

function bestOutput(data: JsonObject): Output | null {
  const chart = data["application/vnd.plotly.v1+json"];
  if (isChartSpec(chart)) return { kind: "chart", spec: chart };
  const image = imageOf(data);
  if (image) return image;
  const text = textOfLines(data["text/plain"]);
  return text ? { kind: "text", text, failed: false } : null;
}

function outputOf(raw: unknown): Output | null {
  const output = objectOf(raw);
  if (output.output_type === "stream") {
    const text = textOfLines(output.text).replace(TERMINAL_COLOURS, "");
    return { kind: "text", text, failed: false };
  }
  if (output.output_type !== "error") return bestOutput(objectOf(output.data));
  const trace = Array.isArray(output.traceback) ? output.traceback.join("\n") : "";
  const failure = trace || `${output.ename}: ${output.evalue}`;
  return { kind: "text", text: failure.replace(TERMINAL_COLOURS, ""), failed: true };
}

function cellOf(raw: unknown): Cell {
  const cell = objectOf(raw);
  const outputs = Array.isArray(cell.outputs) ? cell.outputs : [];
  return {
    kind: cell.cell_type === "markdown" || cell.cell_type === "code" ? cell.cell_type : "raw",
    source: textOfLines(cell.source),
    run: typeof cell.execution_count === "number" ? cell.execution_count : null,
    outputs: outputs.flatMap((output) => outputOf(output) ?? []),
  };
}

function cellsOfText(text: string): unknown {
  try {
    return objectOf(JSON.parse(text)).cells;
  } catch {
    return null;
  }
}

export function readNotebook(text: string): Cell[] | null {
  const cells = cellsOfText(text);
  return Array.isArray(cells) ? cells.map(cellOf) : null;
}
