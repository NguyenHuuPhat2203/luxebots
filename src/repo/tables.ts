/**
 * A page of rows of a data file, as text: CSV and TSV (`std/csv.ts`), an Excel workbook's sheet (`std/xlsx.ts`), Parquet
 * (`hyparquet`) and a SQLite file's table (`sqlite.ts`). A file is read through and never held whole, so its size is no limit; a Parquet file is read only where
 * the page is.
 */
import { createReadStream } from "node:fs";
import { brotliDecompressSync, gunzipSync, zstdDecompressSync } from "node:zlib";
import type { Compressors, ParquetParsers } from "hyparquet";
import { errorText } from "../std/compat.ts";
import { CsvReader, separatorOf } from "../std/csv.ts";
import { type RowSink, Workbook, XlsxError } from "../std/xlsx.ts";
import { eachRow, readSqlite, SQLITE } from "./sqlite.ts";

/** What can be read as a table. */
export const TABLE = /\.(csv|tsv|xlsx|xlsm|parquet|db|sqlite3?)$/i;

/** Some rows of a table, and how many it has. */
export interface Table {
  columns: string[];
  rows: string[][];
  total: number;
  /** a workbook's sheets or a database's tables and views, and the one these rows are of */
  sheets?: string[];
  sheet?: string;
}

/** The most columns of a Parquet file whose values are read: what is drawn. */
const WIDE = 100;
/** The rows of a Parquet file held at once while all of them are read. */
const STEP = 50_000;

/** The rows from `from` on, `count` of them, of those handed to `add` one by one; the first is the columns' names. */
class PageCollector implements RowSink {
  readonly rows: string[][] = [];
  private names: string[] | null = null;
  private total = 0;
  private wide = 0;
  private readonly from: number;
  private readonly count: number;

  constructor(from: number, count: number) {
    this.from = from;
    this.count = count;
  }

  /** Whether the next row is one of the page, or the names. */
  wants(): boolean {
    return this.names === null || (this.total >= this.from && this.total < this.from + this.count);
  }

  add(row: string[]): void {
    const { names } = this;
    if (names === null) this.names = row;
    else if (this.wants()) this.rows.push(row);
    this.wide = Math.max(this.wide, row.length);
    if (names !== null) this.total++;
  }

  /** A row of `wide` columns that is not wanted. */
  pass(wide: number): void {
    this.wide = Math.max(this.wide, wide);
    this.total++;
  }

  /** Null: there was no row. A column past the last name (a title stands over the table) has an empty one. */
  table(): Table | null {
    const names = this.names;
    if (names === null) return null;
    const columns = Array.from({ length: this.wide }, (_, i) => names[i] ?? "");
    return { columns, rows: this.rows, total: this.total };
  }
}

/**
 * `count` rows of the table in the file `at` from row `from` on (0 is the first under the columns' names); `sheet`: which
 * one of a workbook, or which table of a database ("" or one it has not: the first). A string says why it is no table.
 * ponytail: a CSV and a sheet are read from their start for every page (a second or so for 100 MB); keep offsets if that is felt.
 */
export async function readTable(
  at: string,
  from: number,
  count: number,
  sheet = "",
): Promise<Table | string> {
  const page = new PageCollector(from, count);
  if (/\.parquet$/i.test(at)) return parquet(at, from, count);
  if (SQLITE.test(at)) return readSqlite(at, sheet, from, count);
  if (!/\.xls[xm]$/i.test(at))
    return (await csv(at, page)) ?? page.table() ?? "This file is empty.";
  try {
    return await Workbook.with(at, async (book) => {
      const { sheets } = book;
      const shown = sheets.includes(sheet) ? sheet : sheets[0];
      await book.rows(shown, page);
      return { ...(page.table() ?? { columns: [], rows: [], total: 0 }), sheets, sheet: shown };
    });
  } catch (e) {
    return e instanceof XlsxError ? e.message : `This workbook could not be read: ${errorText(e)}`;
  }
}

/** Every row of a table goes to `rows`, the columns' names first (`sheet` as `readTable` takes it); a string says why they could not. */
export async function readAll(at: string, rows: RowSink, sheet = ""): Promise<string | null> {
  if (SQLITE.test(at)) return eachRow(at, sheet, (row) => rows.add(row));
  if (/\.parquet$/i.test(at)) {
    for (let from = 0, total = 1; from < total; from += STEP) {
      const got = await parquet(at, from, STEP);
      if (typeof got === "string") return got;
      if (from === 0) rows.add(got.columns.slice(0, WIDE));
      for (const row of got.rows) rows.add(row);
      total = got.total;
    }
    return null;
  }
  if (!/\.xls[xm]$/i.test(at)) return csv(at, rows);
  try {
    await Workbook.with(at, (book) =>
      book.rows(book.sheets.includes(sheet) ? sheet : book.sheets[0], rows),
    );
    return null;
  } catch (e) {
    if (!(e instanceof XlsxError)) throw e;
    return e.message;
  }
}

/** The rows of a CSV or TSV file go to `page`; a string says why they could not. */
async function csv(at: string, page: Pick<RowSink, "add">): Promise<string | null> {
  let reader: CsvReader | null = null;
  for await (const chunk of createReadStream(at, { encoding: "utf-8", highWaterMark: 1 << 20 })) {
    let text = chunk as string;
    if (reader === null) {
      if (text.includes("\0")) return "This file is not UTF-8 text.";
      if (text.startsWith("\uFEFF")) text = text.slice(1);
      reader = new CsvReader(separatorOf(text), (row) => page.add(row));
    }
    reader.push(text);
  }
  reader?.finish();
  return null;
}

/** How the pages of a Parquet file may be packed, beside Snappy, which `hyparquet` unpacks itself. */
const PACKED: Compressors = {
  GZIP: (b) => gunzipSync(b),
  BROTLI: (b) => brotliDecompressSync(b),
  ZSTD: (b) => zstdDecompressSync(b),
};

/** A moment (UTC) as text; `rest`: the digits after its milliseconds. */
function moment(ms: bigint, rest: string): string {
  const d = new Date(Number(ms));
  if (Number.isNaN(d.getTime())) return `${ms} ms`;
  const [day, time] = d.toISOString().slice(0, -1).split("T");
  return `${day} ${(time + rest).replace(/\.0+$/, "")}`;
}
/** `n` split into whole `by`s, rounded down, and what is left. */
const split = (n: bigint, by: bigint): [bigint, bigint] => {
  const left = ((n % by) + by) % by;
  return [(n - left) / by, left];
};
const AS_TEXT: Partial<ParquetParsers> = {
  dateFromDays: (days) => moment(BigInt(days) * 86_400_000n, "").slice(0, -9),
  timestampFromMilliseconds: (ms) => moment(ms, ""),
  timestampFromMicroseconds: (us) => {
    const [ms, left] = split(us, 1000n);
    return moment(ms, String(left).padStart(3, "0"));
  },
  timestampFromNanoseconds: (ns) => {
    const [ms, left] = split(ns, 1_000_000n);
    return moment(ms, String(left).padStart(6, "0"));
  },
};

/** A value of a Parquet file as a cell's text. */
function cellOf(v: unknown): string {
  if (v === null || v === undefined) return "";
  if (v instanceof Date) return v.toISOString();
  if (v instanceof Uint8Array || (typeof v === "string" && v.includes("\0"))) return "(bytes)";
  if (typeof v !== "object") return String(v);
  return JSON.stringify(v, (_, x) => (typeof x === "bigint" ? String(x) : x));
}

async function parquet(at: string, from: number, count: number): Promise<Table | string> {
  const { asyncBufferFromFile, parquetMetadataAsync, parquetReadObjects, parquetSchema } =
    await import("hyparquet"); // only a Parquet file needs it
  try {
    const file = await asyncBufferFromFile(at);
    const metadata = await parquetMetadataAsync(file);
    const columns = parquetSchema(metadata).children.map((c) => c.element.name);
    const total = Number(metadata.num_rows);
    const read = columns.slice(0, WIDE);
    const rows =
      from >= total || columns.length === 0
        ? []
        : await parquetReadObjects({
            file,
            metadata,
            columns: read,
            rowStart: from,
            rowEnd: Math.min(from + count, total),
            compressors: PACKED,
            parsers: AS_TEXT,
            useOffsetIndex: true,
          });
    return { columns, rows: rows.map((r) => read.map((c) => cellOf(r[c]))), total };
  } catch (e) {
    const why = errorText(e);
    const packed = /unsupported compression codec: (\w+)/.exec(why)?.[1];
    return packed
      ? `This Parquet file is compressed with ${packed}, which cannot be read here. The agent can save a copy with snappy.`
      : `This Parquet file could not be read: ${why}`;
  }
}
