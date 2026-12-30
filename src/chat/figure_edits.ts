import { readFileSync } from "node:fs";
import type { FigureEdit, FigureMark } from "../core/wire.ts";
import { diagramProblem, type FigureKind, isChart, marksIn, NO_CHART } from "./figure_formats.ts";

export interface DrawnOver {
  marks: FigureMark[];
  under: string;
}

export interface EditedFigure {
  bytes: Buffer;
  from: string;
  hand: string;
  drawn?: DrawnOver;
}

export interface EditSubject {
  name: string;
  hand?: string;
  drawn?: DrawnOver;
}

export interface Edit {
  subject: EditSubject;
  change: FigureEdit;
  pathOf: (name: string) => string | null;
}

type Editor = (edit: Edit) => EditedFigure | string;

const MAX_HAND_CHARS = 6000;

const textOf = (value: unknown): string => (typeof value === "string" ? value : "");

function handEdited(subject: EditSubject, source: string, hand: string): EditedFigure {
  return {
    bytes: Buffer.from(source, "utf-8"),
    from: subject.name,
    hand: hand.slice(-MAX_HAND_CHARS),
  };
}

const editChart: Editor = ({ subject, change }: Edit) => {
  const source: string = textOf(change.source);
  if (!isChart(source)) return `the chart ${NO_CHART}`;
  const hand: string = [subject.hand, textOf(change.said)].filter(Boolean).join("\n");
  return handEdited(subject, source, hand);
};

const editDiagram: Editor = ({ subject, change }: Edit) => {
  const source: string = textOf(change.source);
  const problem: string | null = diagramProblem(source);
  return problem === null ? handEdited(subject, source, source) : `the diagram ${problem}`;
};

const editImage: Editor = ({ subject, change, pathOf }: Edit) => {
  const marks: FigureMark[] | null = marksIn(change.marks);
  if (marks === null) return "the marks cannot be read";
  const under: string = subject.drawn?.under ?? subject.name;
  if (marks.length === 0) {
    const file: string | null = pathOf(under);
    return file === null
      ? "the picture is gone"
      : { bytes: readFileSync(file), from: under, hand: "" };
  }
  const type = change.picture?.mediaType;
  const data: unknown = change.picture?.data;
  if ((type !== "image/png" && type !== "image/jpeg") || typeof data !== "string") {
    return "the picture is missing";
  }
  return {
    bytes: Buffer.from(data, "base64"),
    from: type === "image/png" ? "drawn.png" : "drawn.jpg",
    hand: "",
    drawn: { marks, under },
  };
};

export const EDITORS: Partial<Record<FigureKind, Editor>> = {
  chart: editChart,
  diagram: editDiagram,
  image: editImage,
};
