import { billed, clipText } from "../brains/brain.ts";
import type { TraceEvent } from "../core/domain.ts";

export interface ClipLimits {
  lines: number;
  bytes: number;
}

const CALL_LIMITS: ClipLimits = { lines: 3, bytes: 300 };

export const clip = (text: string, end: "head" | "tail", { lines, bytes }: ClipLimits): string =>
  clipText(text, end, lines, bytes).text;

export function printedEntry(event: Pick<TraceEvent, "kind" | "tool" | "text">): string | null {
  if (event.kind === "tool_use") {
    return `ran ${event.tool ?? "a tool"}: ${clip(event.text, "head", CALL_LIMITS)}`;
  }
  return event.kind === "tool_result" ? `it printed:\n${event.text}` : null;
}

export class TraceTail {
  private readonly keptChars: number;
  private entries: string[] = [];
  private chars: number = 0;

  constructor(shownBytes: number) {
    this.keptChars = 2 * shownBytes;
  }

  push(entry: string): void {
    const kept: string = entry.slice(-this.keptChars);
    this.entries.push(kept);
    this.chars += kept.length;
    let oldest: string | undefined = this.entries[0];
    while (oldest !== undefined && this.chars - oldest.length >= this.keptChars) {
      this.entries.shift();
      this.chars -= oldest.length;
      oldest = this.entries[0];
    }
  }

  clear(): void {
    this.entries = [];
    this.chars = 0;
  }

  text(): string {
    return this.entries.join("\n");
  }
}

export interface TurnReader {
  see(event: TraceEvent): void;
  billed(event: TraceEvent): TraceEvent;
  readonly cost: number;
}

export class ReaderBill {
  private billedUsd: number = 0;
  private spentUsd: number = 0;

  get cost(): number {
    return this.spentUsd;
  }

  add(costUsd: number): void {
    this.spentUsd += costUsd;
  }

  billed(event: TraceEvent): TraceEvent {
    const withCost: TraceEvent = billed(event, this.spentUsd - this.billedUsd);
    if (withCost !== event) this.billedUsd = this.spentUsd;
    return withCost;
  }
}
