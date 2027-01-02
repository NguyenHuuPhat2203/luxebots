import type { Entry, FoldedCalls } from "./blocks.ts";

export type TranscriptLine = Entry | FoldedCalls;
export type Speaking = { role: string; sentAt?: number };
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
  if (line.type === "run") return { role: line.role, sentAt: line.rows[0]?.at };
  switch (line.type) {
    case "steps":
      return { role: line.role, sentAt: line.startedAt };
    case "tasks":
      return { role: line.blocks[0].row.role, sentAt: line.blocks[0].startedAt };
    case "block":
      return { role: line.row.role, sentAt: line.startedAt };
    case "trace":
      return line.kind === "text" || (line.kind === "delta" && !line.tool)
        ? { role: line.role, sentAt: line.at }
        : "keeps";
    case "reads":
    case "thought":
      return "keeps";
    default:
      return "ends";
  }
}

function lineKey(line: TranscriptLine, index: number): string | number {
  if (line.type === "run") return line.key;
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
    if (entry.type !== "human" || entry.id === undefined) return [];
    const firstSentence = entry.text.trim().split(SENTENCE_END)[0].slice(0, MAX_TICK_CHARS);
    return [{ id: entry.id, text: firstSentence }];
  });
}
