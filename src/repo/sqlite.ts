import { closeSync, existsSync, openSync, readSync, writeSync } from "node:fs";
import { stat } from "node:fs/promises";
import { createInterface } from "node:readline";
import { DatabaseSync, type SQLOutputValue, type StatementSync } from "node:sqlite";
import type { Readable } from "node:stream";
import { pathToFileURL } from "node:url";
import { errorText } from "../std/compat.ts";
import { launch, runToEnd, stopProcessTree, whenExited } from "../std/proc.ts";
import { endingIn, SQLITE_EXTENSIONS } from "./file_kinds.ts";

export const SQLITE_FILE: RegExp = endingIn(SQLITE_EXTENSIONS);

const READ_TIMEOUT_MS: number = 30_000;
const READ_ALL_TIMEOUT_MS: number = 5 * 60_000;
const BUSY_TIMEOUT_MS: number = 3_000;
const MAX_CELL_CHARS: number = 10_000;
const MAX_CACHED_COUNTS: number = 100;
const OUTPUT_CHUNK_CHARS: number = 1 << 16;
const SQLITE_HEADER: string = "SQLite format 3\0";
const HEADER_BYTES: number = 100;
const READ_VERSION_OFFSET: number = 18;
const WAL_READ_VERSION: number = 2;
const NO_TABLES: string = "This database has no tables.";
const OWN_TABLES_THEN_VIEWS: string =
  "SELECT name, type FROM pragma_table_list WHERE schema = 'main' AND type <> 'shadow'" +
  " AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY type = 'view', name";

interface Rows {
  columns: string[];
  rows: string[][];
  total: number;
  sheets: string[];
  sheet: string;
}

interface ColumnShape {
  readonly name: string;
  readonly type: string;
  readonly isPrimaryKey: boolean;
  readonly isRequired: boolean;
}

interface ForeignKey {
  readonly columns: string[];
  readonly table: string;
  readonly targetColumns: string[];
}

export interface TableShape {
  readonly name: string;
  readonly columns: readonly ColumnShape[];
  readonly uniqueColumnSets: readonly string[][];
  readonly foreignKeys: readonly ForeignKey[];
}

interface PageRequest {
  readonly path: string;
  readonly table: string;
  readonly from: number;
  readonly count: number;
  readonly knownTotal?: number;
}

type ReadRequest =
  | PageRequest
  | { readonly path: string; readonly shapeOnly: true }
  | { readonly path: string; readonly allRowsOf: string };

const rowCounts: Map<string, number> = new Map();

async function fileVersion(file: string): Promise<string> {
  return stat(file).then(
    ({ size, mtimeMs }) => `${size}-${mtimeMs}`,
    () => "absent",
  );
}

export interface SqliteSpan {
  readonly from: number;
  readonly count: number;
  readonly sheet: string;
}

export async function readSqlite(
  file: string,
  { from, count, sheet }: SqliteSpan,
): Promise<Rows | string> {
  const table: string = sheet;
  const versions: string[] = await Promise.all([fileVersion(file), fileVersion(`${file}-wal`)]);
  const key: string = [file, table, ...versions].join("\0");
  const answer: Rows | string = await readInChild<Rows>({
    path: file,
    table,
    from,
    count,
    knownTotal: rowCounts.get(key),
  });
  if (typeof answer === "string") return answer;
  rowCounts.delete(key);
  rowCounts.set(key, answer.total);
  const oldest: string | undefined = rowCounts.keys().next().value;
  if (rowCounts.size > MAX_CACHED_COUNTS && oldest !== undefined) rowCounts.delete(oldest);
  return answer;
}

export function shapeOf(file: string): Promise<TableShape[] | string> {
  return readInChild<TableShape[]>({ path: file, shapeOnly: true });
}

function printedRow(line: string): string[] | string {
  return JSON.parse(line) as string[] | string;
}

export async function eachRow(
  file: string,
  table: string,
  onRow: (row: string[]) => void,
): Promise<string | null> {
  const child = await launch(process.execPath, childArguments({ path: file, allRowsOf: table }), {
    env: childEnv(),
    stdio: ["ignore", "pipe", "ignore"],
  });
  const limit: NodeJS.Timeout = setTimeout(() => void stopProcessTree(child), READ_ALL_TIMEOUT_MS);
  let refusal: string | null = null;
  try {
    for await (const line of createInterface({ input: child.stdout as Readable })) {
      const printed: string[] | string = printedRow(line);
      if (typeof printed === "string") refusal = printed;
      else onRow(printed);
    }
    await whenExited(child);
    return refusal ?? (child.exitCode === 0 ? null : "This table could not be read to its end.");
  } finally {
    clearTimeout(limit);
    await stopProcessTree(child);
  }
}

function childArguments(request: ReadRequest): string[] {
  return [import.meta.filename, JSON.stringify(request)];
}

function childEnv(): NodeJS.ProcessEnv {
  return { ...process.env, ELECTRON_RUN_AS_NODE: "1" };
}

function lastPrintedValue<T>(output: string): T | string {
  return JSON.parse(output.trimEnd().split("\n").at(-1) ?? "") as T | string;
}

async function readInChild<T>(request: ReadRequest): Promise<T | string> {
  try {
    const { output } = await runToEnd(process.execPath, childArguments(request), {
      env: childEnv(),
      timeoutMs: READ_TIMEOUT_MS,
    });
    return lastPrintedValue<T>(output);
  } catch (error) {
    return error instanceof Error && error.name === "TimeoutError"
      ? `This took longer than ${READ_TIMEOUT_MS / 1000} seconds to read. Ask the agent for the part you need.`
      : `This database could not be read: ${errorText(error)}`;
  }
}

function headerOf(file: string): Buffer {
  const header: Buffer = Buffer.alloc(HEADER_BYTES);
  const descriptor: number = openSync(file, "r");
  try {
    readSync(descriptor, header, 0, header.length, 0);
  } finally {
    closeSync(descriptor);
  }
  return header;
}

function openReadOnly(file: string, header: Buffer): DatabaseSync {
  const url: URL = pathToFileURL(file);
  const isClosedWalDatabase: boolean =
    header[READ_VERSION_OFFSET] === WAL_READ_VERSION &&
    !existsSync(`${file}-wal`) &&
    url.host === "";
  if (isClosedWalDatabase) url.searchParams.set("immutable", "1");
  return new DatabaseSync(isClosedWalDatabase ? url : file, {
    readOnly: true,
    timeout: BUSY_TIMEOUT_MS,
  });
}

function cellText(value: unknown): string {
  if (value === null) return "";
  if (value instanceof Uint8Array) return "(bytes)";
  const text: string = String(value);
  return text.length > MAX_CELL_CHARS ? `${text.slice(0, MAX_CELL_CHARS)}…` : text;
}

const quotedName = (name: string): string => `"${name.replaceAll('"', '""')}"`;

function read(request: ReadRequest): Rows | TableShape[] | string | null {
  const header: Buffer = headerOf(request.path);
  if (header.toString("latin1", 0, SQLITE_HEADER.length) !== SQLITE_HEADER) {
    return "This is not a SQLite database, or it is encrypted.";
  }
  const database: DatabaseSync = openReadOnly(request.path, header);
  const listed: Record<string, SQLOutputValue>[] = database.prepare(OWN_TABLES_THEN_VIEWS).all();
  if ("shapeOnly" in request) {
    const tables: string[] = listed
      .filter((entry) => entry.type === "table")
      .map((entry) => String(entry.name));
    return tables.length === 0 ? NO_TABLES : tables.map((name) => shapeOfTable(database, name));
  }
  const names: string[] = listed.map((entry) => String(entry.name));
  if (names.length === 0) return NO_TABLES;
  if ("allRowsOf" in request) return printAllRows(database, chosen(names, request.allRowsOf));
  return readPage(database, names, request);
}

function chosen(names: readonly string[], table: string): string {
  return names.includes(table) ? table : names[0];
}

function selectAsText(database: DatabaseSync, sql: string): StatementSync {
  const statement: StatementSync = database.prepare(sql);
  statement.setReadBigInts(true);
  statement.setReturnArrays(true);
  return statement;
}

function printAllRows(database: DatabaseSync, table: string): null {
  const statement: StatementSync = selectAsText(database, `SELECT * FROM ${quotedName(table)}`);
  let pending: string = `${JSON.stringify(statement.columns().map((column) => column.name))}\n`;
  for (const row of statement.iterate() as Iterable<unknown>) {
    pending += `${JSON.stringify((row as unknown[]).map(cellText))}\n`;
    if (pending.length < OUTPUT_CHUNK_CHARS) continue;
    writeSync(1, pending);
    pending = "";
  }
  writeSync(1, pending);
  return null;
}

function countRows(database: DatabaseSync, table: string): number {
  const counted = database.prepare(`SELECT count(*) AS total FROM ${quotedName(table)}`).get();
  return Number(counted?.total);
}

function readPage(database: DatabaseSync, names: string[], request: PageRequest): Rows {
  const sheet: string = chosen(names, request.table);
  const statement: StatementSync = selectAsText(
    database,
    `SELECT * FROM ${quotedName(sheet)} LIMIT ? OFFSET ?`,
  );
  const rows = statement.all(request.count, request.from) as unknown as unknown[][];
  return {
    columns: statement.columns().map((column) => column.name),
    rows: rows.map((row) => row.map(cellText)),
    total: request.knownTotal ?? countRows(database, sheet),
    sheets: names,
    sheet,
  };
}

function foreignKeysOf(database: DatabaseSync, table: string): ForeignKey[] {
  const keys: Map<unknown, ForeignKey> = new Map();
  const sql: string =
    'SELECT id, "table", "from", "to" FROM pragma_foreign_key_list(?) ORDER BY id, seq';
  for (const part of database.prepare(sql).all(table)) {
    const key: ForeignKey = keys.get(part.id) ?? {
      columns: [],
      table: String(part.table),
      targetColumns: [],
    };
    key.columns.push(String(part.from));
    if (part.to !== null) key.targetColumns.push(String(part.to));
    keys.set(part.id, key);
  }
  return [...keys.values()];
}

function namesFrom(database: DatabaseSync, sql: string, argument: string): string[] {
  return database
    .prepare(sql)
    .all(argument)
    .map((entry) => String(entry.name));
}

function shapeOfTable(database: DatabaseSync, name: string): TableShape {
  const columns = database
    .prepare('SELECT name, type, "notnull", pk FROM pragma_table_xinfo(?) WHERE hidden <> 1')
    .all(name);
  const primaryKey: string[] = columns
    .filter((column) => Number(column.pk) > 0)
    .map((column) => String(column.name));
  const uniqueIndexes: string[] = namesFrom(
    database,
    'SELECT name FROM pragma_index_list(?) WHERE "unique" AND NOT partial',
    name,
  );
  return {
    name,
    columns: columns.map((column) => ({
      name: String(column.name),
      type: String(column.type),
      isPrimaryKey: Number(column.pk) > 0,
      isRequired: Number(column.notnull) > 0 || Number(column.pk) > 0,
    })),
    uniqueColumnSets: [
      ...(primaryKey.length > 0 ? [primaryKey] : []),
      ...uniqueIndexes.map((index) =>
        namesFrom(database, "SELECT name FROM pragma_index_info(?)", index),
      ),
    ],
    foreignKeys: foreignKeysOf(database, name),
  };
}

function requestFromArgument(argument: string): ReadRequest {
  return JSON.parse(argument) as ReadRequest;
}

if (import.meta.main) {
  let answer: ReturnType<typeof read>;
  try {
    answer = read(requestFromArgument(process.argv[2]));
  } catch (error) {
    answer = `This database could not be read: ${errorText(error)}`;
  }
  if (answer !== null) process.stdout.write(`${JSON.stringify(answer)}\n`);
}
