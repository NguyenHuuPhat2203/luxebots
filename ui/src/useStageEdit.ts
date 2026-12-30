import { type RefObject, useCallback } from "react";
import type { FigureMark, FigureVersion } from "../../src/core/wire.ts";
import type { ChartPart, Sides } from "./chart_hit_test.ts";
import type { ChartEdit } from "./components/Chart.tsx";
import type { MarkEdit } from "./components/MarkedPicture.tsx";
import {
  boxName,
  edgeOfArrow,
  type FigureTool,
  flowPartName,
  markName,
  parsePartName,
} from "./figure_parts.ts";
import { added, type Flow, joined, writeFlow } from "./mermaid_flowchart.ts";
import { type Pen, PENS } from "./picture_marks.ts";
import type { FigureContent } from "./useFigureContent.ts";
import type { FigureTools } from "./useFigureTools.ts";

const NEW_BOX_TEXT = "New step";

const isPen = (tool: FigureTool | null): tool is Pen => tool !== null && tool in PENS;

type StageArguments = {
  figure: FigureVersion;
  content: FigureContent;
  tools: FigureTools;
  root: RefObject<HTMLDivElement | null>;
};

export type StageEdits = {
  chartEdit: ChartEdit | undefined;
  stageEdit: MarkEdit | undefined;
  putFlow: (next: Flow, group?: string) => void;
};

type Wiring = StageArguments & {
  putFlow: StageEdits["putFlow"];
  newBox: (after: string | null, sides: Sides) => void;
};

function chartEditOf({ content, tools }: StageArguments): ChartEdit | undefined {
  const { isEditable, base, edits } = content;
  const { tool, setTool, setOpenPart } = tools;
  if (!isEditable || base === null || tool === "area") return undefined;
  return {
    pen: isPen(tool) ? tool : null,
    onSpec: edits.put,
    onPart: (part: ChartPart, sides: Sides): void => setOpenPart({ k: "chart", part, at: sides }),
    onDrawn: (): void => {
      if (tool !== "pen") setTool(null);
    },
  };
}

function pickBox(wiring: Wiring, box: string, sides: Sides): void {
  const { content, tools, putFlow, newBox } = wiring;
  const { tool, setTool, setOpenPart, joinFrom, setJoinFrom } = tools;
  if (tool === "box") newBox(box, sides);
  else if (tool !== "join") setOpenPart({ k: "flow", part: { k: "node", id: box }, at: sides });
  else if (joinFrom === null) setJoinFrom(box);
  else {
    if (content.flow && joinFrom !== box) putFlow(joined(content.flow, joinFrom, box));
    setJoinFrom(null);
    setTool(null);
  }
}

function pickPart(wiring: Wiring, name: string, sides: Sides): void {
  const { content, tools } = wiring;
  const { kind, id } = parsePartName(name);
  if (kind === "mark") {
    tools.setOpenPart({ k: "drawn", i: Number(id), at: sides });
    return;
  }
  const arrows = content.drawing.drawn?.arrows;
  if (!content.flow || !arrows) return;
  if (kind !== "arrow") {
    pickBox(wiring, id, sides);
    return;
  }
  const edge = edgeOfArrow(content.flow, arrows, id);
  if (edge >= 0 && tools.tool === null)
    tools.setOpenPart({ k: "flow", part: { k: "edge", i: edge }, at: sides });
}

function selectedNameOf({ content, tools }: StageArguments): string | null {
  const { openPart, joinFrom } = tools;
  if (joinFrom !== null) return boxName(joinFrom);
  if (openPart?.k === "drawn") return markName(openPart.i);
  if (openPart?.k !== "flow") return null;
  return flowPartName(openPart.part, content.flow, content.drawing.drawn?.arrows);
}

function stageEditOf(wiring: Wiring): MarkEdit | undefined {
  const { figure, content, tools, root, newBox } = wiring;
  const { isEditable, marks, flow, drawing, words, edits } = content;
  const { tool, setTool } = tools;
  if (!isEditable) return undefined;
  const isDrawnFromWords = flow !== null && drawing.of === words;
  return {
    pen: figure.kind === "image" && isPen(tool) ? tool : null,
    marks,
    onMarks: (next: FigureMark[], group?: string): void => {
      edits.put(next, group);
      if (tool !== "pen") setTool(null);
    },
    drawn: isDrawnFromWords ? drawing.drawn : null,
    on: selectedNameOf(wiring),
    onPart: (name: string, sides: Sides): void => pickPart(wiring, name, sides),
    onSpot:
      tool === "box"
        ? (): void =>
            newBox(
              null,
              root.current?.querySelector(".canvas-stage")?.getBoundingClientRect() ??
                new DOMRect(),
            )
        : null,
  };
}

export function useStageEdit(args: StageArguments): StageEdits {
  const { content, tools } = args;
  const { put } = content.edits;
  const putFlow = useCallback(
    (next: Flow, group?: string): void => put(writeFlow(next), group),
    [put],
  );
  const newBox = (after: string | null, sides: Sides): void => {
    if (!content.flow) return;
    const { flow: next, id } = added(content.flow, after, NEW_BOX_TEXT);
    putFlow(next, `node ${id}`);
    tools.setTool(null);
    tools.setOpenPart({ k: "flow", part: { k: "node", id }, at: sides });
  };
  const wiring: Wiring = { ...args, putFlow, newBox };
  return { chartEdit: chartEditOf(args), stageEdit: stageEditOf(wiring), putFlow };
}
