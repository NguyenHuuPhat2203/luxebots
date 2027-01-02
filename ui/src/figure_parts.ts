import type { FigureMark, FigureVersion } from "../../src/core/wire.ts";
import type { Spot } from "./canvas_view.ts";
import type { ChartSpec, Pin } from "./chart.ts";
import { axisTitle, markText, nameOf } from "./chart_edits.ts";
import type { ChartPart, Sides } from "./chart_hit_test.ts";
import { edgeAt, edgesOf, type Flow } from "./mermaid_flowchart.ts";
import type { Pen } from "./picture_marks.ts";

export type FigureTool = Pen | "area" | "box" | "join";

export type FlowSelection = { kind: "node"; id: string } | { kind: "edge"; i: number };

export type OpenPart = { sides: Sides } & (
  | { kind: "chart"; part: ChartPart }
  | { kind: "flow"; part: FlowSelection }
  | { kind: "drawn"; i: number }
);

export type PartDescription = { label: string; words: string; pin: Pin | null; spot: Spot | null };

type NamedArrow = { readonly name: string };

export type StagePart = { kind: "mark" | "box" | "arrow"; id: string };

export const boxName = (id: string): string => `box:${id}`;
export const markName = (index: number): string => `mark:${index}`;

export function parsePartName(name: string): StagePart {
  const colon = name.indexOf(":");
  const kind = name.slice(0, colon);
  const id = name.slice(colon + 1);
  if (kind === "mark" || kind === "arrow") return { kind, id };
  return { kind: "box", id };
}

const namesOf = (arrows: readonly NamedArrow[]): string[] => arrows.map((arrow) => arrow.name);

export function flowPartName(
  part: FlowSelection,
  flow: Flow | null,
  arrows: readonly NamedArrow[] | undefined,
): string | null {
  if (part.kind === "node") return boxName(part.id);
  if (!flow || !arrows) return null;
  const position = edgeAt(flow, namesOf(arrows)).indexOf(part.i);
  return position < 0 ? null : `arrow:${arrows[position].name}`;
}

export function edgeOfArrow(flow: Flow, arrows: readonly NamedArrow[], name: string): number {
  const position = arrows.findIndex((arrow) => arrow.name === name);
  return edgeAt(flow, namesOf(arrows))[position] ?? -1;
}

const plain = (label: string, words: string): PartDescription => ({
  label,
  words,
  pin: null,
  spot: null,
});

function describeSeries(
  part: Extract<ChartPart, { kind: "trace" }>,
  spec: ChartSpec | null,
): PartDescription {
  if (part.point) return { ...part.point, spot: null };
  const name = part.slice?.name ?? (spec ? nameOf(spec, part.index) : "") ?? "";
  const what = part.slice ? "the slice" : "the series";
  return plain(name || `Series ${part.index + 1}`, `${what} "${name || part.index}"`);
}

function describeChartPart(part: ChartPart, spec: ChartSpec | null): PartDescription {
  if (part.kind === "trace") return describeSeries(part, spec);
  if (part.kind === "title") return plain("Title", "its title");
  if (part.kind === "axis") {
    const name = spec ? axisTitle(spec, part.axis) : "";
    const which = `${part.axis.replace("axis", "").toUpperCase()} axis`;
    return plain(which, `the ${which.toLowerCase()}${name && ` "${name}"`}`);
  }
  const text = spec ? markText(spec, part.mark).trim() : "";
  return plain("Drawn on it", `what is drawn there${text && `: "${text}"`}`);
}

type PartContext = {
  spec: ChartSpec | null;
  marks: readonly FigureMark[];
  flow: Flow | null;
  spot: Spot | null;
};

function describeFlowPart(
  part: FlowSelection,
  flow: Flow | null,
): { label: string; words: string } {
  const boxText = (id: string): string => flow?.nodes.get(id)?.text ?? id;
  if (part.kind === "node") return { label: "Box", words: `the box "${boxText(part.id)}"` };
  const edge = flow ? edgesOf(flow)[part.i] : undefined;
  const words = edge
    ? `the arrow from "${boxText(edge.from)}" to "${boxText(edge.target)}"`
    : "an arrow";
  return { label: "Arrow", words };
}

export function describePart(
  open: OpenPart,
  { spec, marks, flow, spot }: PartContext,
): PartDescription {
  if (open.kind === "chart") return describeChartPart(open.part, spec);
  if (open.kind === "flow") return { ...describeFlowPart(open.part, flow), pin: null, spot };
  const mark = marks[open.i];
  const written = mark?.k === "text" ? `: "${mark.t}"` : "";
  return { label: "Drawn on it", words: `what I drew there${written}`, pin: null, spot };
}

const HINTS: Record<FigureTool, string> = {
  text: "Click where the words should be.",
  arrow: "Drag from where the arrow starts to what it points at.",
  rect: "Drag to draw a box.",
  oval: "Drag to draw an oval.",
  pen: "Hold the button and draw. Press the pencil again when you are done.",
  area: "Drag over the points you want to ask about.",
  box: "Click a box, and the new one comes after it. Click an empty spot for one by itself.",
  join: "Click the box the arrow starts from, then the one it leads to.",
};

type HintContext = {
  tool: FigureTool | null;
  kind: FigureVersion["kind"];
  isEditable: boolean;
  isFlowchart: boolean;
};

export function hintFor({ tool, kind, isEditable, isFlowchart }: HintContext): string {
  if (tool) return HINTS[tool];
  if (kind === "chart")
    return isEditable
      ? "Click a line, an axis or a title to change it or to ask about it. Drag the legend and what you drew to move them."
      : "Click a point or a slice to ask about it. Explain asks about the whole chart.";
  if (kind === "pdf" || kind === "page") return "Ask about it, or write what to change.";
  return isFlowchart
    ? "Click a box or an arrow to change it or to ask about it. Drag to move the picture, scroll to zoom."
    : "Click the picture to ask about a spot or leave a note there. Drag to move it, scroll to zoom.";
}
