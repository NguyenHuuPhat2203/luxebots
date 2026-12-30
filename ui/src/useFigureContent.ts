import { useMemo, useState } from "react";
import type { FigureMark, FigureVersion } from "../../src/core/wire.ts";
import type { ChartSpec } from "./chart.ts";
import { useChartSpec } from "./components/Chart.tsx";
import { useDrawing, useSource } from "./mermaid.ts";
import { type Flow, readFlow } from "./mermaid_flowchart.ts";
import { type Edited, type Edits, useEdits } from "./useEdits.ts";

const NO_MARKS: FigureMark[] = [];

export const chartSpecOf = (edited: Edited | null): ChartSpec | null =>
  edited !== null && typeof edited !== "string" && !Array.isArray(edited) ? edited : null;
export const wordsOf = (edited: Edited | null): string | null =>
  typeof edited === "string" ? edited : null;
export const marksIn = (edited: Edited | null): FigureMark[] =>
  Array.isArray(edited) ? edited : NO_MARKS;

export type FigureContent = {
  edits: Edits;
  base: Edited | null;
  isEditable: boolean;
  spec: ChartSpec | null;
  words: string | null;
  flow: Flow | null;
  drawing: ReturnType<typeof useDrawing>;
  marks: FigureMark[];
  src: string | null;
  chartRefusal: string;
  sourceRefusal: string;
};

function baseOf(
  figure: FigureVersion,
  chart: ChartSpec | null,
  diagram: string | null,
): Edited | null {
  if (figure.kind === "chart") return chart;
  if (figure.kind === "diagram") return diagram;
  return figure.drawn?.marks ?? NO_MARKS;
}

function useShownSpec(isChart: boolean, current: ChartSpec | null): ChartSpec | null {
  const [lastSpec, setLastSpec] = useState<ChartSpec | null>(null);
  if (isChart && current !== null && current !== lastSpec) setLastSpec(current);
  return isChart ? (current ?? lastSpec) : null;
}

export function useFigureContent(figure: FigureVersion, isCanvas: boolean): FigureContent {
  const chart = useChartSpec(figure.kind === "chart" ? figure.url : null, {
    isFromCanvas: true,
  });
  const source = useSource(figure.kind === "diagram" ? figure.url : null);
  const base = baseOf(figure, chart.spec, source.text);
  const edits = useEdits<Edited>(figure.url, base);
  const isSaved = figure.id !== null && figure.kind !== "pdf" && figure.kind !== "page";
  const isEditable = isCanvas && isSaved;
  const spec = useShownSpec(figure.kind === "chart", chartSpecOf(edits.now));
  const words = figure.kind === "diagram" ? wordsOf(edits.now) : null;
  const drawing = useDrawing(words);
  const flow = useMemo(
    (): Flow | null => (isEditable && words !== null ? readFlow(words) : null),
    [isEditable, words],
  );
  const picture = figure.kind === "image" ? (figure.drawn?.under ?? figure.url) : null;
  return {
    edits,
    base,
    isEditable,
    spec,
    words,
    flow,
    drawing,
    marks: figure.kind === "image" ? marksIn(edits.now) : NO_MARKS,
    src: figure.kind === "image" ? picture : (drawing.drawn?.src ?? null),
    chartRefusal: chart.why,
    sourceRefusal: source.why,
  };
}
