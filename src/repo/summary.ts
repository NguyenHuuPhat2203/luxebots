import { stat } from "node:fs/promises";
import type { ColumnSummary, SummaryBody } from "../core/wire.ts";
import type { RowSink } from "../std/xlsx.ts";
import { readAll } from "./tables.ts";

const PLAIN_OR_GROUPED_NUMBER: RegExp =
  /^[-+]?(\d+|\d{1,3}(,\d{3})+)?(\.\d*)?([eE][-+]?\d+)?\s*%?$/;
const ISO_DATE: RegExp = /^\d{4}-\d\d-\d\d([ T]\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[-+]\d\d:?\d\d)?)?$/;
const TYPED_SHARE: number = 0.9;
const MAX_DISTINCT_TOTAL: number = 1_000_000;
const MAX_DISTINCT_PER_COLUMN: number = 100_000;
const MAX_TOP_CHARS: number = 200;
const MAX_CACHED_SUMMARIES: number = 20;

const numberIn = (text: string): number | null =>
  /\d/.test(text) && PLAIN_OR_GROUPED_NUMBER.test(text)
    ? Number(text.replace(/,|\s*%$/g, ""))
    : null;

interface Extreme<T> {
  readonly value: T;
  readonly text: string;
}

class ValueRange<T extends number | string> {
  count: number = 0;
  lowest: Extreme<T> | null = null;
  highest: Extreme<T> | null = null;

  add(value: T, text: string): void {
    this.count++;
    if (this.lowest === null || value < this.lowest.value) this.lowest = { value, text };
    if (this.highest === null || value > this.highest.value) this.highest = { value, text };
  }
}

class ColumnTally {
  private filled: number = 0;
  private readonly maxDistinct: number;
  private readonly seen: Map<string, number> = new Map();
  private isOverDistinct: boolean = false;
  private readonly numbers: ValueRange<number> = new ValueRange();
  private readonly dates: ValueRange<string> = new ValueRange();

  constructor(maxDistinct: number) {
    this.maxDistinct = maxDistinct;
  }

  add(raw: string): void {
    const text: string = raw.trim();
    if (text === "") return;
    this.filled++;
    this.countDistinct(text);
    const parsed: number | null = numberIn(text);
    if (parsed !== null) this.numbers.add(parsed, text);
    else if (ISO_DATE.test(text)) this.dates.add(text, text);
  }

  private countDistinct(text: string): void {
    const times: number | undefined = this.seen.get(text);
    if (times !== undefined) this.seen.set(text, times + 1);
    else if (this.seen.size < this.maxDistinct) this.seen.set(text, 1);
    else this.isOverDistinct = true;
  }

  private kind(): ColumnSummary["kind"] {
    if (this.filled === 0) return "empty";
    if (this.numbers.count >= this.filled * TYPED_SHARE) return "number";
    return this.dates.count >= this.filled * TYPED_SHARE ? "date" : "text";
  }

  private mostCommon(): string {
    let top: string = "";
    let most: number = 1;
    for (const [text, times] of this.seen) {
      if (times > most) {
        top = text;
        most = times;
      }
    }
    return top.slice(0, MAX_TOP_CHARS);
  }

  view(rows: number): ColumnSummary {
    const kind: ColumnSummary["kind"] = this.kind();
    const ranges: Partial<Record<ColumnSummary["kind"], ValueRange<number> | ValueRange<string>>> =
      { number: this.numbers, date: this.dates };
    const range = ranges[kind];
    return {
      kind,
      empty: rows - this.filled,
      unparsable: range === undefined ? 0 : this.filled - range.count,
      distinct: this.seen.size,
      hasMore: this.isOverDistinct,
      minimum: range?.lowest?.text ?? "",
      maximum: range?.highest?.text ?? "",
      mostCommon: kind === "text" && !this.isOverDistinct ? this.mostCommon() : "",
    };
  }
}

class TableSummary implements RowSink {
  private readonly signal: AbortSignal;
  private columns: ColumnTally[] | null = null;
  private rows: number = 0;
  private maxDistinct: number = 0;

  constructor(signal: AbortSignal) {
    this.signal = signal;
  }

  isWanted(): boolean {
    return true;
  }

  add(row: string[]): void {
    this.signal.throwIfAborted();
    if (this.columns === null) {
      this.maxDistinct = Math.min(
        MAX_DISTINCT_PER_COLUMN,
        Math.floor(MAX_DISTINCT_TOTAL / Math.max(row.length, 1)),
      );
      this.columns = row.map(() => new ColumnTally(this.maxDistinct));
      return;
    }
    this.rows++;
    for (let i = 0; i < row.length; i++) {
      this.columns[i] ??= new ColumnTally(this.maxDistinct);
      this.columns[i].add(row[i]);
    }
  }

  skip(): void {}

  view(): SummaryBody {
    return {
      rows: this.rows,
      columns: (this.columns ?? []).map((column) => column.view(this.rows)),
    };
  }
}

const summaries: Map<string, SummaryBody> = new Map();

function remember(key: string, body: SummaryBody): void {
  summaries.delete(key);
  summaries.set(key, body);
  const oldest: string | undefined = summaries.keys().next().value;
  if (summaries.size > MAX_CACHED_SUMMARIES && oldest !== undefined) summaries.delete(oldest);
}

export async function summaryOf(
  file: string,
  sheet: string,
  signal: AbortSignal,
): Promise<SummaryBody | string> {
  const { size, mtimeMs } = await stat(file);
  const key: string = `${file}|${sheet}|${size}|${mtimeMs}`;
  const cached: SummaryBody | undefined = summaries.get(key);
  if (cached) {
    remember(key, cached);
    return cached;
  }
  const summary: TableSummary = new TableSummary(signal);
  const refusal: string | null = await readAll(file, summary, sheet);
  if (refusal !== null) return refusal;
  const body: SummaryBody = summary.view();
  remember(key, body);
  return body;
}
