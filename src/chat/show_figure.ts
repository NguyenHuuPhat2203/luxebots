import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import { type HarnessTool, newHarnessTool } from "../core/domain.ts";
import { isFile, relativeTo, resolveReal } from "../std/compat.ts";
import {
  asPicture,
  diagramProblem,
  isChart,
  KINDS,
  kindOf,
  MAX_FIGURE_BYTES,
  NO_CHART,
} from "./figure_formats.ts";

export interface FigureSources {
  script?: string;
  data?: string[];
}

export interface ShownFigure extends FigureSources {
  title: string;
  file: string | null;
  bytes: Buffer;
  from: string;
}

export interface KeptFigure {
  version: number;
  name: string;
  lostHand: string | undefined;
}

export interface FigureShelf {
  keep(figure: ShownFigure): KeptFigure;
}

interface DrawnKind {
  from: string;
  problem?: (source: string) => string | null;
  prepare?: (source: string) => string;
}

type DrawnName = "chart" | "diagram" | "svg" | "html";

const SVG_ROOT = /<svg\b/;

const DRAWN: Readonly<Record<DrawnName, DrawnKind>> = {
  chart: {
    from: "drawn.json",
    problem: (source: string): string | null => (isChart(source) ? null : `chart ${NO_CHART}`),
  },
  diagram: {
    from: "drawn.mmd",
    problem: (source: string): string | null => {
      const problem: string | null = diagramProblem(source);
      return problem === null ? null : `diagram ${problem}`;
    },
  },
  svg: {
    from: "drawn.svg",
    problem: (source: string): string | null =>
      SVG_ROOT.test(source) ? null : "svg is not an SVG document",
    prepare: asPicture,
  },
  html: { from: "drawn.html" },
};

const trimmedText = (value: unknown): string => (typeof value === "string" ? value.trim() : "");

function fileNameIn(cwd: string, file: string): string | null {
  const full: string = resolveReal(path.resolve(cwd, file));
  return isFile(full) ? (relativeTo(resolveReal(cwd), full) ?? full).replaceAll("\\", "/") : null;
}

function sourcesOf(cwd: string, args: Record<string, unknown>): FigureSources | string {
  const script: string = trimmedText(args.script);
  const dataFiles: string[] = Array.isArray(args.dataFiles) ? args.dataFiles.map(trimmedText) : [];
  const sources: FigureSources = {};
  for (const file of [script, ...dataFiles]) {
    if (file === "") continue;
    const kept: string | null = fileNameIn(cwd, file);
    if (kept === null) return `no such file: ${file}`;
    if (file === script) sources.script = kept;
    else sources.data = [...(sources.data ?? []), kept];
  }
  return sources;
}

type Contents = Pick<ShownFigure, "file" | "bytes" | "from">;

function repoFile(cwd: string, file: string): Contents | string {
  const full: string = resolveReal(path.resolve(cwd, file));
  const relative: string | null = relativeTo(resolveReal(cwd), full);
  if (relative === null) return `${file} is outside the repo`;
  if (kindOf(relative) === undefined) {
    return `${file} is not one of ${Object.keys(KINDS).join(", ")}`;
  }
  if (!isFile(full)) return `no such file: ${file}`;
  if (statSync(full).size > MAX_FIGURE_BYTES) return `${file} is larger than 20 MB`;
  const bytes: Buffer = readFileSync(full);
  const problem: string | null = contentProblem(relative, bytes);
  return problem === null ? { file: relative, bytes, from: relative } : `${file} ${problem}`;
}

export function contentProblem(file: string, bytes: Buffer): string | null {
  if (kindOf(file) === "chart") return isChart(bytes.toString("utf-8")) ? null : NO_CHART;
  if (kindOf(file) === "diagram") return diagramProblem(bytes.toString("utf-8"));
  return null;
}

function drawnSources(args: Record<string, unknown>): Record<DrawnName, string> {
  const chart: unknown = args.chart;
  return {
    chart: typeof chart === "object" && chart ? JSON.stringify(chart) : trimmedText(chart),
    diagram: trimmedText(args.diagram),
    svg: trimmedText(args.svg),
    html: trimmedText(args.html),
  };
}

function figureOf(cwd: string, args: Record<string, unknown>): ShownFigure | string {
  const title: string = trimmedText(args.title);
  const file: string = trimmedText(args.file);
  const drawn: Record<DrawnName, string> = drawnSources(args);
  if (title === "") return "title is empty";
  const given: DrawnName[] = (Object.keys(DRAWN) as DrawnName[]).filter(
    (candidate) => drawn[candidate] !== "",
  );
  if (given.length + (file === "" ? 0 : 1) !== 1) {
    return "give exactly one of file, chart, diagram, svg and html";
  }
  const [name] = given;
  const problem: string | null = name ? (DRAWN[name].problem?.(drawn[name]) ?? null) : null;
  if (problem !== null) return problem;
  const sources: FigureSources | string = sourcesOf(cwd, args);
  if (typeof sources === "string") return sources;
  const contents: Contents | string = name ? drawnContents(name, drawn[name]) : repoFile(cwd, file);
  return typeof contents === "string" ? contents : { ...contents, ...sources, title };
}

function drawnContents(name: DrawnName, source: string): Contents {
  const { from, prepare } = DRAWN[name];
  return { file: null, bytes: Buffer.from(prepare?.(source) ?? source, "utf-8"), from };
}

const DESCRIPTION =
  "Put a figure on the Canvas, where the human zooms into it, compares its versions and writes notes on it:" +
  " a chart, a diagram, a mockup, a screenshot. Use it whenever they ask to see, draw, sketch or plot" +
  " something. Give exactly one of: file (a png, jpg, gif, webp, svg, pdf, html, .mmd or .plotly.json file of the" +
  " repo, by its path), chart (a Plotly figure as JSON: {data, layout}), diagram (Mermaid: classDiagram," +
  " erDiagram, flowchart, sequenceDiagram, stateDiagram-v2 and the like, with no settings in it), svg (a whole SVG document you draw," +
  " with a viewBox and a white background) or html (a whole page, its styles and scripts inline). Show" +
  " numbers as a chart (chart, or a .plotly.json file written with fig.write_json): the human clicks its" +
  " points and asks about them; html cannot be clicked. Draw classes, tables of a database, flows and states as a diagram, not as svg: it is laid" +
  " out for you. Read the code or the schema first and draw only what is there, under its own names; more than" +
  " about 25 boxes cannot be read, so make several, one per part, and say what you left out. chart, diagram," +
  " svg and html are kept for the Canvas only:" +
  " no file is written to the repo. The same file, or the same title, again is a new version. Of a figure" +
  " made from data, name the script and the dataFiles: the human sees them, and a question about the" +
  " figure is answered from them. The human may change a figure by hand: the answer then says what, for you to keep.";

const SCHEMA = {
  type: "object",
  properties: {
    title: { type: "string", description: "a few words that name the figure" },
    file: { type: "string" },
    chart: { type: "object", description: "a Plotly figure: {data: [traces], layout: {...}}" },
    diagram: { type: "string", description: "Mermaid's source, starting with its kind" },
    svg: { type: "string" },
    html: { type: "string" },
    script: { type: "string", description: "the path of the script that made it" },
    dataFiles: {
      type: "array",
      items: { type: "string" },
      description: "the paths of the data files it was made from",
    },
  },
  required: ["title"],
  additionalProperties: false,
};

export function showFigureTool(shelf: FigureShelf, cwd: string): HarnessTool {
  return newHarnessTool({
    name: "show_figure",
    description: DESCRIPTION,
    schema: SCHEMA,
    handler: async (args: Record<string, unknown>): Promise<string> => {
      const figure: ShownFigure | string = figureOf(cwd, args);
      if (typeof figure === "string") return `error: ${figure}`;
      const { version, name, lostHand } = shelf.keep(figure);
      const lost: string = lostHand
        ? `The human had changed this figure by hand. If yours lacks it, put it in and show it again:\n${lostHand}\n\n`
        : "";
      return `${lost}on the Canvas: "${figure.title}", version ${version} (${name})`;
    },
  });
}
