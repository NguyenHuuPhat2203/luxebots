import type { ChannelMessage, PdfSpot, QueueView } from "../../src/core/wire.ts";
import type { Box, Piece } from "./pdf_layout.ts";
import { searchableText } from "./pdf_words.ts";

export type Asked = {
  id: string;
  ask: string;
  answer: string;
  state: "queued" | "works" | "done";
  note: string;
};
export type Thread = { spot: PdfSpot; asked: Asked[] };

type TraceStep = Extract<ChannelMessage, { type: "trace" }>;
type HumanLine = Extract<ChannelMessage, { type: "human" }>;

const isThinking = (input: unknown): boolean =>
  typeof input === "object" && input !== null && "thinking" in input && Boolean(input.thinking);

class ThreadReader {
  readonly threads = new Map<string, Thread>();
  private current: Asked | null = null;
  private interim = "";
  private readonly file: string;

  constructor(file: string) {
    this.file = file;
  }

  put(spot: PdfSpot, asked: Asked): void {
    const thread = this.threads.get(spot.thread);
    if (thread) thread.asked.push(asked);
    else this.threads.set(spot.thread, { spot, asked: [asked] });
  }

  read(message: ChannelMessage): void {
    if (message.type === "human") this.readHuman(message);
    else if (!this.current) return;
    else if (message.type === "notify") this.note(this.current, message.text);
    else if (message.type === "trace" && !message.parent) this.readStep(this.current, message);
  }

  endTurn(): void {
    if (this.current) {
      this.current.answer ||= this.interim;
      this.current.state = "done";
    }
    this.current = null;
    this.interim = "";
  }

  private readHuman(line: HumanLine): void {
    if (line.told && !line.about) return;
    this.endTurn();
    if (line.about?.file !== this.file) return;
    this.current = { id: line.client ?? "", ask: line.text, answer: "", state: "works", note: "" };
    this.put(line.about, this.current);
  }

  private note(asked: Asked, text: string): void {
    asked.note = text;
    this.interim = asked.answer || this.interim;
    asked.answer = "";
  }

  private readStep(asked: Asked, step: TraceStep): void {
    const { kind } = step;
    if (kind === "tool_use" || (kind === "delta" && step.tool)) {
      this.interim = asked.answer || this.interim;
      asked.answer = "";
    } else if ((kind === "text" || kind === "delta") && !isThinking(step.input))
      asked.answer = [asked.answer, step.text.trim()].filter(Boolean).join("\n\n");
    else if (kind === "result" && step.role !== "router") this.endTurn();
  }
}

export type ThreadSource = {
  lines: readonly ChannelMessage[];
  queue: QueueView | undefined;
  file: string;
  isRunning: boolean;
};

export function threadsOf({ lines, queue, file, isRunning }: ThreadSource): Thread[] {
  const reader = new ThreadReader(file);
  for (const message of lines) reader.read(message);
  if (!isRunning) reader.endTurn();
  for (const card of queue?.cards ?? [])
    if (card.about?.file === file)
      reader.put(card.about, {
        id: card.id,
        ask: card.text,
        answer: "",
        state: "queued",
        note: "",
      });
  return [...reader.threads.values()];
}

type PieceSpan = { piece: Piece; from: number; end: number };

function coveredBox(span: PieceSpan, start: number, end: number): Box {
  const { piece } = span;
  if (!piece.flat) return piece;
  const length = span.end - span.from;
  const before = Math.max(0, start - span.from) / length;
  const after = Math.min(1, (end - span.from) / length);
  return {
    x: piece.x + piece.width * before,
    y: piece.y,
    width: piece.width * (after - before),
    height: piece.height,
  };
}

export function findIn(pieces: readonly Piece[], words: string): Box[][] {
  const wanted = searchableText(words);
  if (wanted === "") return [];
  let text = "";
  const spans: PieceSpan[] = [];
  for (const piece of pieces) {
    const from = text.length;
    text += searchableText(piece.text);
    spans.push({ piece, from, end: text.length });
  }
  const found: Box[][] = [];
  for (let i = text.indexOf(wanted); i >= 0; i = text.indexOf(wanted, i + wanted.length)) {
    const end = i + wanted.length;
    const covering = spans.filter((span) => span.end > i && span.from < end);
    found.push(covering.map((span) => coveredBox(span, i, end)));
  }
  return found;
}

const LABEL_MAX_CHARACTERS = 60;

export const labelOf = (label: string, text: string, page: number): string =>
  label ||
  (text.length > LABEL_MAX_CHARACTERS
    ? `${text.slice(0, LABEL_MAX_CHARACTERS).trimEnd()}…`
    : text.trim()) ||
  `Part of page ${page}`;
