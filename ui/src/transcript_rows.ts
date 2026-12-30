import type { Entry, FoldedCalls } from "./blocks.ts";

export type TranscriptLine = Entry | FoldedCalls;
export type Speaking = { role: string; at?: number };
export type PlannedRow = {
  key: string | number;
  line: TranscriptLine;
  heading: Speaking | null;
  isLast: boolean;
};
export type TranscriptPlan = { rows: PlannedRow[]; lastSpeaker: string };
export type HumanTick = { id: number; text: string };

type SpeakerChange = Speaking | "keeps" | "ends";

const SENTENCE_END: RegExp = /(?<=[.!?])\s|\n/;
const MAX_TICK_CHARS: number = 120;

function speakerOf(line: TranscriptLine): SpeakerChange {
  if ("rows" in line) return { role: line.role, at: line.rows[0]?.at };
  switch (line.type) {
    case "steps":
      return { role: line.role, at: line.at };
    case "tasks":
      return { role: line.blocks[0].row.role, at: line.blocks[0].at };
    case "block":
      return { role: line.row.role, at: line.at };
    case "trace":
      return line.kind === "text" || (line.kind === "delta" && !line.tool)
        ? { role: line.role, at: line.at }
        : "keeps";
    case "reads":
    case "thought":
      return "keeps";
    default:
      return "ends";
  }
}

function lineKey(line: TranscriptLine, index: number): string | number {
  if ("rows" in line) return line.key;
  switch (line.type) {
    case "steps":
    case "tasks":
    case "block":
    case "reads":
    case "thought":
      return line.key;
    case "trace":
      return line.id ?? `live${index}`;
    default:
      return "id" in line && line.id !== undefined ? line.id : index;
  }
}

export function planRows(lines: readonly TranscriptLine[]): TranscriptPlan {
  let lastSpeaker = "";
  const rows = lines.map((line, index): PlannedRow => {
    const change = speakerOf(line);
    let heading: Speaking | null = null;
    if (change === "ends") lastSpeaker = "";
    else if (change !== "keeps" && change.role !== lastSpeaker) {
      lastSpeaker = change.role;
      heading = change;
    }
    return { key: lineKey(line, index), line, heading, isLast: index === lines.length - 1 };
  });
  return { rows, lastSpeaker };
}

export function humanTicks(entries: readonly Entry[]): HumanTick[] {
  return entries.flatMap((entry): HumanTick[] => {
    if ("rows" in entry || entry.type !== "human" || entry.id === undefined) return [];
    const firstSentence = entry.text.trim().split(SENTENCE_END)[0].slice(0, MAX_TICK_CHARS);
    return [{ id: entry.id, text: firstSentence }];
  });
}
