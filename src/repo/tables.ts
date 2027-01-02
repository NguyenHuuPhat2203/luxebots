import { createReadStream } from "node:fs";
import { brotliDecompressSync, gunzipSync, zstdDecompressSync } from "node:zlib";
import type { Compressors, ParquetParsers } from "hyparquet";
import { CsvReader, separatorOf } from "../std/csv.ts";
import { errorText } from "../std/errors.ts";
import { type RowSink, Workbook, XlsxError } from "../std/xlsx.ts";
import {
  DELIMITED_EXTENSIONS,
  endingIn,
  PARQUET_EXTENSIONS,
  WORKBOOK_EXTENSIONS,
} from "./file_kinds.ts";
import { eachRow, readSqlite, SQLITE_FILE } from "./sqlite.ts";

export interface Table {
  columns: string[];
  rows: string[][];
  total: number;
  sheets?: string[];
  sheet?: string;
}

interface PageSpan {
  readonly from: number;
  readonly count: number;
  readonly sheet: string;
}

export interface TableRequest {
  readonly from: number;
  readonly count: number;
  readonly sheet?: string;
}

interface TableKind {
  readonly extensions: RegExp;
  readonly readPage: (file: string, span: PageSpan) => Promise<Table | string>;
  readonly readAll: (file: string, rows: RowSink, sheet: string) => Promise<string | null>;
}

const MAX_PARQUET_COLUMNS: number = 100;
const MAX_PARQUET_PAGE_BYTES: number = 256 * 1024 * 1024;
const PARQUET_BATCH_ROWS: number = 50_000;
const CSV_CHUNK_BYTES: number = 1 << 20;
const MS_PER_DAY: bigint = 86_400_000n;
const US_PER_MS: bigint = 1000n;
const NS_PER_MS: bigint = 1_000_000n;
const TIME_TEXT_CHARS: number = 9;

class PageCollector implements RowSink {
  readonly rows: string[][] = [];
  private names: string[] | null = null;
  private total: number = 0;
  private widest: number = 0;
  private readonly span: PageSpan;

  constructor(span: PageSpan) {
    this.span = span;
  }

  isWanted(): boolean {
    const { from, count } = this.span;
    return this.names === null || (this.total >= from && this.total < from + count);
  }

  add(row: string[]): void {
    const { names } = this;
    if (names === null) this.names = row;
    else if (this.isWanted()) this.rows.push(row);
    this.widest = Math.max(this.widest, row.length);
    if (names !== null) this.total++;
  }

  skip(width: number): void {
    this.widest = Math.max(this.widest, width);
    this.total++;
  }

  table(): Table | null {
    const names: string[] | null = this.names;
    if (names === null) return null;
    const columns: string[] = Array.from({ length: this.widest }, (_, i) => names[i] ?? "");
    return { columns, rows: this.rows, total: this.total };
  }
}

async function readDelimited(file: string, rows: Pick<RowSink, "add">): Promise<string | null> {
  let reader: CsvReader | null = null;
  const chunks: AsyncIterable<string> = createReadStream(file, {
    encoding: "utf-8",
    highWaterMark: CSV_CHUNK_BYTES,
  });
  for await (const chunk of chunks) {
    let text: string = chunk;
    if (reader === null) {
      if (text.includes("\0")) return "This file is not UTF-8 text.";
      if (text.startsWith("\uFEFF")) text = text.slice(1);
      reader = new CsvReader(separatorOf(text), (row) => rows.add(row));
    }
    reader.push(text);
  }
  reader?.finish();
  return null;
}

async function delimitedPage(file: string, span: PageSpan): Promise<Table | string> {
  const page: PageCollector = new PageCollector(span);
  return (await readDelimited(file, page)) ?? page.table() ?? "This file is empty.";
}

const shownSheet = (sheets: readonly string[], sheet: string): string =>
  sheets.includes(sheet) ? sheet : sheets[0];

async function workbookPage(file: string, span: PageSpan): Promise<Table | string> {
  const page: PageCollector = new PageCollector(span);
  try {
    return await Workbook.use(file, async (book) => {
      const { sheets } = book;
      const sheet: string = shownSheet(sheets, span.sheet);
      await book.rows(sheet, page);
      return { ...(page.table() ?? { columns: [], rows: [], total: 0 }), sheets, sheet };
    });
  } catch (error) {
    return error instanceof XlsxError
      ? error.message
      : `This workbook could not be read: ${errorText(error)}`;
  }
}

async function readWholeSheet(file: string, rows: RowSink, sheet: string): Promise<string | null> {
  try {
    await Workbook.use(file, (book) => book.rows(shownSheet(book.sheets, sheet), rows));
    return null;
  } catch (error) {
    if (!(error instanceof XlsxError)) throw error;
    return error.message;
  }
}

const atMost = (declaredBytes: number): { maxOutputLength: number } => ({
  maxOutputLength: Math.min(Math.max(declaredBytes, 1), MAX_PARQUET_PAGE_BYTES),
});

export const PARQUET_COMPRESSORS: Compressors = {
  GZIP: (bytes: Uint8Array, length: number) => gunzipSync(bytes, atMost(length)),
  BROTLI: (bytes: Uint8Array, length: number) => brotliDecompressSync(bytes, atMost(length)),
  ZSTD: (bytes: Uint8Array, length: number) => zstdDecompressSync(bytes, atMost(length)),
};

function utcText(milliseconds: bigint, finerDigits: string): string {
  const moment: Date = new Date(Number(milliseconds));
  if (Number.isNaN(moment.getTime())) return `${milliseconds} ms`;
  const [day, time] = moment.toISOString().slice(0, -1).split("T");
  return `${day} ${(time + finerDigits).replace(/\.0+$/, "")}`;
}

function finerThanMilliseconds(value: bigint, perMillisecond: bigint, digits: number): string {
  const rest: bigint = ((value % perMillisecond) + perMillisecond) % perMillisecond;
  return utcText((value - rest) / perMillisecond, String(rest).padStart(digits, "0"));
}

const PARQUET_PARSERS: Partial<ParquetParsers> = {
  dateFromDays: (days: number) => utcText(BigInt(days) * MS_PER_DAY, "").slice(0, -TIME_TEXT_CHARS),
  timestampFromMilliseconds: (milliseconds: bigint) => utcText(milliseconds, ""),
  timestampFromMicroseconds: (microseconds: bigint) =>
    finerThanMilliseconds(microseconds, US_PER_MS, 3),
  timestampFromNanoseconds: (nanoseconds: bigint) =>
    finerThanMilliseconds(nanoseconds, NS_PER_MS, 6),
};

function cellText(value: unknown): string {
  if (value === null || value === undefined) return "";
  if (value instanceof Date) return value.toISOString();
  if (value instanceof Uint8Array || (typeof value === "string" && value.includes("\0"))) {
    return "(bytes)";
  }
  if (typeof value !== "object") return String(value);
  return JSON.stringify(value, (_, nested) =>
    typeof nested === "bigint" ? String(nested) : nested,
  );
}

function parquetRefusal(error: unknown): string {
  const why: string = errorText(error);
  const codec: string | undefined = /unsupported compression codec: (\w+)/.exec(why)?.[1];
  return codec
    ? `This Parquet file is compressed with ${codec}, which cannot be read here. The agent can save a copy with snappy.`
    : `This Parquet file could not be read: ${why}`;
}

async function parquetPage(file: string, { from, count }: PageSpan): Promise<Table | string> {
  const { asyncBufferFromFile, parquetMetadataAsync, parquetReadObjects, parquetSchema } =
    await import("hyparquet");
  try {
    const buffer = await asyncBufferFromFile(file);
    const metadata = await parquetMetadataAsync(buffer);
    const columns: string[] = parquetSchema(metadata).children.map((child) => child.element.name);
    const total: number = Number(metadata.num_rows);
    const read: string[] = columns.slice(0, MAX_PARQUET_COLUMNS);
    const rows: Record<string, unknown>[] =
      from >= total || columns.length === 0
        ? []
        : await parquetReadObjects({
            file: buffer,
            metadata,
            columns: read,
            rowStart: from,
            rowEnd: Math.min(from + count, total),
            compressors: PARQUET_COMPRESSORS,
            parsers: PARQUET_PARSERS,
            useOffsetIndex: true,
          });
    return { columns, rows: rows.map((row) => read.map((name) => cellText(row[name]))), total };
  } catch (error) {
    return parquetRefusal(error);
  }
}

async function readWholeParquet(file: string, rows: RowSink): Promise<string | null> {
  let total: number = 1;
  for (let from = 0; from < total; from += PARQUET_BATCH_ROWS) {
    const page: Table | string = await parquetPage(file, {
      from,
      count: PARQUET_BATCH_ROWS,
      sheet: "",
    });
    if (typeof page === "string") return page;
    if (from === 0) rows.add(page.columns.slice(0, MAX_PARQUET_COLUMNS));
    for (const row of page.rows) rows.add(row);
    total = page.total;
  }
  return null;
}

const DELIMITED: TableKind = {
  extensions: endingIn(DELIMITED_EXTENSIONS),
  readPage: delimitedPage,
  readAll: readDelimited,
};

const TABLE_KINDS: readonly TableKind[] = [
  DELIMITED,
  { extensions: endingIn(WORKBOOK_EXTENSIONS), readPage: workbookPage, readAll: readWholeSheet },
  { extensions: endingIn(PARQUET_EXTENSIONS), readPage: parquetPage, readAll: readWholeParquet },
  {
    extensions: SQLITE_FILE,
    readPage: readSqlite,
    readAll: (file: string, rows: RowSink, sheet: string) =>
      eachRow(file, sheet, (row) => rows.add(row)),
  },
];

export const TABLE_FILE: RegExp = new RegExp(
  TABLE_KINDS.map((kind) => kind.extensions.source).join("|"),
  "i",
);

function kindOf(file: string): TableKind {
  return TABLE_KINDS.find((kind) => kind.extensions.test(file)) ?? DELIMITED;
}

export function readTable(
  file: string,
  { from, count, sheet = "" }: TableRequest,
): Promise<Table | string> {
  return kindOf(file).readPage(file, { from, count, sheet });
}

export function readAll(file: string, rows: RowSink, sheet: string = ""): Promise<string | null> {
  return kindOf(file).readAll(file, rows, sheet);
}
