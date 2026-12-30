import type { ChangeBody, ChannelMessage, SlipMessage } from "../../src/core/wire.ts";
import { Latest } from "./api.ts";
import type { DiffLine } from "./blocks.ts";
import { count } from "./format.ts";

export type Change = NonNullable<ChangeBody["change"]>;

export function touches(message: ChannelMessage, chat: string): boolean {
  if (message.channel !== chat) return false;
  switch (message.type) {
    case "turn":
      return true;
    case "ask":
    case "decision":
      return message.kind === "change";
    case "trace":
      return message.kind === "diff";
    default:
      return false;
  }
}

export const totals = (files: Change["files"]): { added: number; removed: number } =>
  files.reduce(
    (sum, file) => ({ added: sum.added + file.added, removed: sum.removed + file.removed }),
    { added: 0, removed: 0 },
  );

export function fileNotes(file: {
  endings?: number;
  edited?: boolean;
}): { word: string; title: string }[] {
  const notes: { word: string; title: string }[] = [];
  const changedEndings: number = file.endings ?? 0;
  if (changedEndings > 0)
    notes.push({
      word: "line endings",
      title: `The line endings of ${count(changedEndings, "line")} changed`,
    });
  if (file.edited)
    notes.push({
      word: "edited since",
      title: "You changed this file after the turn: a Reject leaves it as it is now",
    });
  return notes;
}

export const changeSlip = (slips: readonly SlipMessage[], chat: string): SlipMessage | undefined =>
  slips.find((slip: SlipMessage): boolean => slip.kind === "change" && slip.channel === chat);

export type Row = DiffLine & { side: "now" | "old"; lineNumber: number };

export function numbered(lines: readonly DiffLine[]): Row[] {
  let oldNumber: number = 0;
  let newNumber: number = 0;
  return lines.map((line: DiffLine): Row => {
    if (line.kind === "hunk") {
      const head: RegExpExecArray | null = /^@@ -(\d+)(?:,\d+)? \+(\d+)/.exec(line.text);
      oldNumber = Number(head?.[1] ?? 0);
      newNumber = Number(head?.[2] ?? 0);
      return { ...line, side: "now", lineNumber: 0 };
    }
    if (line.kind === "removed") return { ...line, side: "old", lineNumber: oldNumber++ };
    if (line.kind === "context") oldNumber++;
    return { ...line, side: "now", lineNumber: newNumber++ };
  });
}

export type LineNote = {
  id: string;
  file: string;
  side: Row["side"];
  lineNumber: number;
  rowIndex: number;
  quote: string;
  text: string;
  gone?: boolean;
};

export const spotOf = (line: Pick<Row, "side" | "lineNumber">): string =>
  `${line.side}:${line.lineNumber}`;

export function hasNoteBeyondFold(
  fold: number,
  rows: readonly Row[],
  notes: readonly LineNote[],
  file: string,
): boolean {
  const spots = new Set(notes.filter((note) => note.file === file && !note.gone).map(spotOf));
  return spots.size > 0 && rows.slice(fold).some((row) => spots.has(spotOf(row)));
}

function nearestRow(note: LineNote, rows: readonly Row[]): number {
  let best: number = -1;
  for (const [index, row] of rows.entries()) {
    if (row.lineNumber === 0 || row.side !== note.side || row.text.slice(1) !== note.quote)
      continue;
    if (
      best < 0 ||
      Math.abs(row.lineNumber - note.lineNumber) < Math.abs(rows[best].lineNumber - note.lineNumber)
    )
      best = index;
  }
  return best;
}

export function follow(notes: readonly LineNote[], file: string, rows: readonly Row[]): LineNote[] {
  return notes.map((note: LineNote): LineNote => {
    if (note.file !== file) return note;
    const best: number = nearestRow(note, rows);
    return best < 0
      ? { ...note, gone: true }
      : { ...note, lineNumber: rows[best].lineNumber, rowIndex: best, gone: false };
  });
}

export function inOrder(notes: readonly LineNote[], files: readonly string[]): LineNote[] {
  const fileRank = (note: LineNote): number =>
    files.includes(note.file) ? files.indexOf(note.file) : files.length;
  return [...notes].sort(
    (left: LineNote, right: LineNote): number =>
      fileRank(left) - fileRank(right) || left.rowIndex - right.rowIndex,
  );
}

const MAX_QUOTED_CHARS: number = 200;

function noteText(note: LineNote, index: number): string {
  const line: string =
    note.side === "old" ? `the removed line ${note.lineNumber}` : `line ${note.lineNumber}`;
  const quote: string = note.quote.trim().slice(0, MAX_QUOTED_CHARS);
  return [
    `${index + 1}. ${note.file}, ${line}`,
    ...(quote ? [`> ${quote}`] : []),
    ...note.text.trim().split("\n"),
  ].join("\n   ");
}

export function lineNotesText(
  notes: readonly LineNote[],
  subject = "the lines of your change",
): string {
  return `My notes on ${subject}:\n\n${notes.map(noteText).join("\n\n")}`;
}

export const COOLDOWN: number = 500;

export class Loader<T> {
  private readonly latest: Latest = new Latest();
  private cooling: ReturnType<typeof setTimeout> | undefined;
  private again: boolean = false;
  private done: boolean = false;
  private readonly get: () => Promise<T>;
  private readonly put: (value: T) => void;
  private readonly fail: (why: string) => void;
  private readonly cooldownMs: number;

  constructor(
    get: () => Promise<T>,
    put: (value: T) => void,
    fail: (why: string) => void,
    cooldownMs: number = COOLDOWN,
  ) {
    this.get = get;
    this.put = put;
    this.fail = fail;
    this.cooldownMs = cooldownMs;
  }

  poke(): void {
    if (this.done) return;
    if (this.cooling !== undefined) {
      this.again = true;
      return;
    }
    void this.ask();
    this.cooling = setTimeout((): void => {
      this.cooling = undefined;
      if (this.again) {
        this.again = false;
        this.poke();
      }
    }, this.cooldownMs);
  }

  stop(): void {
    this.done = true;
    clearTimeout(this.cooling);
    this.cooling = undefined;
  }

  private async ask(): Promise<void> {
    const isLatest: () => boolean = this.latest.start();
    let value: T;
    try {
      value = await this.get();
    } catch (error) {
      if (!this.done && isLatest())
        this.fail(error instanceof Error ? error.message : String(error));
      return;
    }
    if (!this.done && isLatest()) this.put(value);
  }
}
