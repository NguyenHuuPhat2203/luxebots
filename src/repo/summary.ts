/** What each column of a data file holds, counted over all of its rows by the app itself: no model reads them. */
import { statSync } from "node:fs";
import type { ColumnSummary, SummaryBody } from "../core/wire.ts";
import type { RowSink } from "../std/xlsx.ts";
import { readAll } from "./tables.ts";

/** A number as data files write one: `-1.5`, `1e6`, `12,480`, `3%`. `1,5` is not one: it may be 1.5 or 15. */
const NUMBER = /^[-+]?(\d+|\d{1,3}(,\d{3})+)?(\.\d*)?([eE][-+]?\d+)?\s*%?$/;
const DATE = /^\d{4}-\d\d-\d\d([ T]\d\d:\d\d(:\d\d(\.\d+)?)?(Z|[-+]\d\d:?\d\d)?)?$/;
/** How much of a column's cells must be numbers (or dates) for the rest to be the odd ones. */
const MOSTLY = 0.9;
/** The most different values counted, over all columns together and in one. */
const DIFFERENT = 1_000_000;
const DIFFERENT_IN_ONE = 100_000;

const numberIn = (text: string): number | null =>
  /\d/.test(text) && NUMBER.test(text) ? Number(text.replace(/,|\s*%$/g, "")) : null;

/** The lowest and the highest of what it is handed, with the text each was written as. */
class Range<T extends number | string> {
  count = 0;
  low: { v: T; text: string } | null = null;
  high: { v: T; text: string } | null = null;

  add(v: T, text: string): void {
    this.count++;
    if (this.low === null || v < this.low.v) this.low = { v, text };
    if (this.high === null || v > this.high.v) this.high = { v, text };
  }
}

class Column {
  filled = 0;
  private readonly most: number;
  private readonly seen = new Map<string, number>();
  private over = false;
  private readonly numbers = new Range<number>();
  private readonly dates = new Range<string>();

  constructor(most: number) {
    this.most = most;
  }

  add(raw: string): void {
    const text = raw.trim();
    if (text === "") return;
    this.filled++;
    const had = this.seen.get(text);
    if (had !== undefined) this.seen.set(text, had + 1);
    else if (this.seen.size < this.most) this.seen.set(text, 1);
    else this.over = true;
    const n = numberIn(text);
    if (n !== null) this.numbers.add(n, text);
    else if (DATE.test(text)) this.dates.add(text, text);
  }

  view(rows: number): ColumnSummary {
    const { filled, numbers, dates } = this;
    const kind =
      filled === 0
        ? "empty"
        : numbers.count >= filled * MOSTLY
          ? "number"
          : dates.count >= filled * MOSTLY
            ? "date"
            : "text";
    const range = kind === "number" ? numbers : kind === "date" ? dates : null;
    let top = "";
    let times = 0;
    if (kind === "text" && !this.over)
      for (const [text, n] of this.seen) if (n > times) [top, times] = [text, n];
    return {
      kind,
      empty: rows - filled,
      odd: range === null ? 0 : filled - range.count,
      distinct: this.seen.size,
      more: this.over,
      low: range?.low?.text ?? "",
      high: range?.high?.text ?? "",
      // a column whose values are all different has no most common one
      top: times > 1 ? top.slice(0, 200) : "",
    };
  }
}

/** Takes a table's rows one by one, the columns' names first; `signal` ends the reading, from inside it. */
class Summary implements RowSink {
  private readonly signal: AbortSignal;
  private columns: Column[] | null = null;
  private rows = 0;
  private most = 0;

  constructor(signal: AbortSignal) {
    this.signal = signal;
  }

  wants(): boolean {
    return true;
  }

  add(row: string[]): void {
    this.signal.throwIfAborted();
    if (this.columns === null) {
      this.most = Math.min(DIFFERENT_IN_ONE, Math.floor(DIFFERENT / Math.max(row.length, 1)));
      this.columns = row.map(() => new Column(this.most));
      return;
    }
    this.rows++;
    for (let i = 0; i < row.length; i++) {
      this.columns[i] ??= new Column(this.most); // past the last name
      this.columns[i].add(row[i]);
    }
  }

  pass(): void {}

  view(): SummaryBody {
    return { rows: this.rows, columns: (this.columns ?? []).map((c) => c.view(this.rows)) };
  }
}

/** The last ones worked out, by file, sheet, size and date: a tab picked again is not read again. */
const known = new Map<string, SummaryBody>();
const KEPT = 20;

/**
 * What the columns of the table in the file `at` hold (`sheet` as `readTable` takes it). A string says why it is not known.
 * `signal`: nobody waits for it any more.
 */
export async function summaryOf(
  at: string,
  sheet: string,
  signal: AbortSignal,
): Promise<SummaryBody | string> {
  const { size, mtimeMs } = statSync(at);
  const key = `${at}|${sheet}|${size}|${mtimeMs}`;
  const had = known.get(key);
  if (had) return had;
  const summary = new Summary(signal);
  const why = await readAll(at, summary, sheet);
  if (why !== null) return why;
  const body = summary.view();
  known.set(key, body);
  if (known.size > KEPT) known.delete(known.keys().next().value as string);
  return body;
}
