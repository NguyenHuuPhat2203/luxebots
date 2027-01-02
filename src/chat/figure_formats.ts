import path from "node:path";
import type { FigureMark, FigureVersion } from "../core/wire.ts";

export type FigureKind = FigureVersion["kind"];

export const KINDS: Readonly<Record<string, FigureKind>> = {
  ".png": "image",
  ".jpg": "image",
  ".jpeg": "image",
  ".gif": "image",
  ".webp": "image",
  ".svg": "image",
  ".json": "chart",
  ".mmd": "diagram",
  ".pdf": "pdf",
  ".html": "page",
};

export const MAX_FIGURE_BYTES = 20 * 1024 * 1024;
const MAX_MARKS = 500;
const MAX_PEN_POINTS = 5000;
const MAX_MARK_TEXT = 1000;
const MARK_REACH = 10;
const MARK_COLOUR = /^#[0-9a-f]{6}$/i;
const SHAPES: readonly string[] = ["arrow", "rect", "oval"];
const DIAGRAM_SETTINGS = /^\s*---|%%\{/;
const DIAGRAM_KIND = /^\s*[a-z]/i;
const PICTURE_TAG: RegExp =
  /<(?:img|image)\b|<[a-z][^<>]*[\s/"'](?:src|srcset|poster|background|xlink:href)\s*=/i;
const STYLE_STATEMENT: RegExp =
  /(?:^|;)[ \t]*(?:style|classDef|linkStyle|UpdateElementStyle|UpdateRelStyle|UpdateBoundaryStyle)\b/i;
const URL_CALL: RegExp = /url\s*\(/i;
const COLOURED_BLOCK: RegExp = /(?:^|;)[ \t]*(?:rect|box)[ \t]+url\s*\(/i;
const PICTURE_IN_ATTRIBUTES: RegExp = /\bimg\b|\\[xuU\r\n]/i;

const MAX_DIAGRAM_CHARS: number = 500_000;
function namesAPicture(source: string): boolean {
  if (PICTURE_TAG.test(source)) return true;
  const attributes: number = source.indexOf("@{");
  if (attributes !== -1 && PICTURE_IN_ATTRIBUTES.test(source.slice(attributes + 2))) return true;
  return source
    .split(/[\r\n]/)
    .some(
      (line) => COLOURED_BLOCK.test(line) || (STYLE_STATEMENT.test(line) && URL_CALL.test(line)),
    );
}

export const NO_CHART =
  "is not a Plotly figure: JSON with its traces in the array data (NaN is not JSON: use null)";

export const kindOf = (file: string): FigureKind | undefined =>
  KINDS[path.extname(file).toLowerCase()];

export function isChart(source: string): boolean {
  try {
    const figure = JSON.parse(source) as { data?: unknown } | null;
    return (
      Array.isArray(figure?.data) &&
      figure.data.every((trace) => typeof trace === "object" && trace !== null)
    );
  } catch (error) {
    if (error instanceof SyntaxError) return false;
    throw error;
  }
}

export function diagramProblem(source: string): string | null {
  if (source.length > MAX_DIAGRAM_CHARS) {
    return `is too long to draw: a diagram has at most ${MAX_DIAGRAM_CHARS} characters`;
  }
  if (DIAGRAM_SETTINGS.test(source)) {
    return "takes no settings: leave out %%{init}%% and the --- block";
  }
  if (namesAPicture(source)) {
    return "takes no pictures: leave out img: in @{…}, <img> and url()";
  }
  const first: string | undefined = source
    .split("\n")
    .find((line) => line.trim() !== "" && !line.trim().startsWith("%%"));
  return DIAGRAM_KIND.test(first ?? "")
    ? null
    : "is not Mermaid: it starts with its kind, such as classDiagram";
}

export function asPicture(svg: string): string {
  return svg.replace(/<svg\b[^>]*>/, (tag) => {
    const box = /\sviewBox=["'][-\d.]+[\s,]+[-\d.]+[\s,]+([\d.]+)[\s,]+([\d.]+)["']/.exec(tag);
    const size = box && !/\swidth=/.test(tag) ? ` width="${box[1]}" height="${box[2]}"` : "";
    const namespace = /\sxmlns=/.test(tag) ? "" : ' xmlns="http://www.w3.org/2000/svg"';
    return `<svg${namespace}${size}${tag.slice("<svg".length)}`;
  });
}

type RawMark = Partial<Record<string, unknown>> | null;

const isShare = (value: unknown): boolean =>
  typeof value === "number" && Math.abs(value) <= MARK_REACH;

const isPoint = (point: unknown): boolean =>
  Array.isArray(point) && point.length === 2 && point.every(isShare);

function isMark(mark: RawMark): boolean {
  if (typeof mark?.c !== "string" || !MARK_COLOUR.test(mark.c)) return false;
  if (mark.k === "pen") {
    return Array.isArray(mark.p) && mark.p.length <= MAX_PEN_POINTS && mark.p.every(isPoint);
  }
  if (!isShare(mark.x) || !isShare(mark.y)) return false;
  if (mark.k === "text") return typeof mark.t === "string" && mark.t.length <= MAX_MARK_TEXT;
  return SHAPES.includes(String(mark.k)) && isShare(mark.x2) && isShare(mark.y2);
}

export function marksIn(value: unknown): FigureMark[] | null {
  if (!Array.isArray(value) || value.length > MAX_MARKS) return null;
  return value.every(isMark) ? (value as FigureMark[]) : null;
}
