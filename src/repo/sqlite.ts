/**
 * A SQLite file, read and never written: some rows of one of its tables or views, all of them (`eachRow`), or what its tables are (`shapeOf`). Each read is a process of its own (this file,
 * run by `exec`): `node:sqlite` cannot be interrupted, and a view can take any time to work out.
 */
import { closeSync, existsSync, openSync, readSync, writeSync } from "node:fs";
import { createInterface } from "node:readline";
import { DatabaseSync } from "node:sqlite";
import type { Readable } from "node:stream";
import { pathToFileURL } from "node:url";
import { errorText } from "../std/compat.ts";
import { launch, runToEnd, stopProcessTree, whenExited } from "../std/proc.ts";

/** What a SQLite file is called. A `.db` file may be another program's: its first bytes tell. */
export const SQLITE = /\.(db|sqlite3?)$/i;

/** Some rows of a table, and how many it has; `sheets`: the names of all tables and views, `sheet`: the one read. */
interface Rows {
  columns: string[];
  rows: string[][];
  total: number;
  sheets: string[];
  sheet: string;
}

/** What a table is, without its rows. */
export interface TableShape {
  readonly name: string;
  readonly columns: readonly { name: string; type: string; pk: boolean; required: boolean }[];
  /** the sets of columns that name one row, the primary key among them */
  readonly unique: readonly string[][];
  /** the foreign keys it declares: its columns, and the table and columns they name */
  readonly refs: readonly { columns: string[]; table: string; to: string[] }[];
}

type Ask =
  | { readonly at: string; readonly table: string; readonly from: number; readonly count: number }
  | { readonly at: string; readonly shape: true }
  | { readonly at: string; readonly all: string };

/** How long one read may take. */
const LIMIT_MS = 30_000;
/** How long all rows of a table may take. */
const ALL_MS = 5 * 60_000;
/** How long it waits for a program that writes the file just then. */
const BUSY_MS = 3_000;
/** The most of one value that is shown. */
const LONGEST = 10_000;
const MAGIC = "SQLite format 3\0";
const NONE = "This database has no tables.";

/** `count` rows of `table` ("" or one it has not: the first) from row `from` on. A string says why there are none. */
export const readSqlite = (
  at: string,
  table: string,
  from: number,
  count: number,
): Promise<Rows | string> => readInChild({ at, table, from, count });

/** The tables of the database, without its views. A string says why there are none. */
export const shapeOf = (at: string): Promise<TableShape[] | string> =>
  readInChild({ at, shape: true });

/** Each row of `table` (as `readSqlite` names it) as it is read, the columns' names first. A string says why there are none; a throw of `onRow` ends it. */
export async function eachRow(
  at: string,
  table: string,
  onRow: (row: string[]) => void,
): Promise<string | null> {
  const proc = await launch(process.execPath, argsOf({ at, all: table }), {
    env: envOf(),
    stdio: ["ignore", "pipe", "ignore"],
  });
  const limit = setTimeout(() => void stopProcessTree(proc), ALL_MS);
  let why: string | null = null;
  try {
    for await (const line of createInterface({ input: proc.stdout as Readable })) {
      const got = JSON.parse(line) as string[] | string;
      if (typeof got === "string") why = got;
      else onRow(got);
    }
    await whenExited(proc);
    return why ?? (proc.exitCode === 0 ? null : "This table could not be read to its end.");
  } finally {
    clearTimeout(limit);
    await stopProcessTree(proc);
  }
}

const argsOf = (ask: Ask) => [import.meta.filename, JSON.stringify(ask)];
/** The desktop app's own program is Electron. */
const envOf = () => ({ ...process.env, ELECTRON_RUN_AS_NODE: "1" });

async function readInChild<T>(ask: Ask): Promise<T | string> {
  try {
    const { output } = await runToEnd(process.execPath, argsOf(ask), {
      env: envOf(),
      ms: LIMIT_MS,
    });
    // a warning of Node's may stand before it
    return JSON.parse(output.trimEnd().split("\n").at(-1) ?? "") as T | string;
  } catch (e) {
    return e instanceof Error && e.name === "TimeoutError"
      ? `This took longer than ${LIMIT_MS / 1000} seconds to read. Ask the agent for the part you need.`
      : `This database could not be read: ${errorText(e)}`;
  }
}

/** Bytes 0 to 99 of the file: what SQLite says of it. */
function headOf(at: string): Buffer {
  const head = Buffer.alloc(100);
  const fd = openSync(at, "r");
  try {
    readSync(fd, head, 0, head.length, 0);
  } finally {
    closeSync(fd);
  }
  return head;
}

/**
 * The database, read only. One in WAL mode (byte 18) gets two files beside it from any program that opens it, a reader
 * too: while no log of its own is there, nobody has it open, and `immutable` reads it with no file made.
 */
function open(at: string, head: Buffer): DatabaseSync {
  const url = pathToFileURL(at);
  const still = head[18] === 2 && !existsSync(`${at}-wal`) && url.host === "";
  if (still) url.searchParams.set("immutable", "1");
  return new DatabaseSync(still ? url : at, { readOnly: true, timeout: BUSY_MS });
}

function cellOf(v: unknown): string {
  if (v === null) return "";
  if (v instanceof Uint8Array) return "(bytes)";
  const text = String(v);
  return text.length > LONGEST ? `${text.slice(0, LONGEST)}…` : text;
}

/** A name as SQL writes it, whatever is in it. */
const quoted = (name: string): string => `"${name.replaceAll('"', '""')}"`;

/** The database's own tables, and its views last: not SQLite's, nor those behind a text search. */
const NAMES =
  "SELECT name, type FROM pragma_table_list WHERE schema = 'main' AND type <> 'shadow'" +
  " AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY type = 'view', name";

function read(ask: Ask): Rows | TableShape[] | string | null {
  const head = headOf(ask.at);
  if (head.toString("latin1", 0, 16) !== MAGIC)
    return "This is not a SQLite database, or it is encrypted.";
  const db = open(ask.at, head);
  const all = db.prepare(NAMES).all();
  if ("shape" in ask) {
    const tables = all.filter((r) => r.type === "table");
    return tables.length === 0 ? NONE : tables.map((r) => shape(db, String(r.name)));
  }
  const names = all.map((r) => String(r.name));
  if (names.length === 0) return NONE;
  if ("all" in ask) return printed(db, names, ask.all);
  return page(db, names, ask);
}

/** All rows of a table go out, a line each. */
function printed(db: DatabaseSync, names: string[], table: string): null {
  const rows = db.prepare(`SELECT * FROM ${quoted(names.includes(table) ? table : names[0])}`);
  rows.setReadBigInts(true);
  rows.setReturnArrays(true);
  let out = `${JSON.stringify(rows.columns().map((c) => c.name))}\n`;
  for (const row of rows.iterate() as Iterable<unknown>) {
    out += `${JSON.stringify((row as unknown[]).map(cellOf))}\n`;
    if (out.length < 1 << 16) continue;
    writeSync(1, out); // in step with who reads it: `process.stdout` would hold what waits
    out = "";
  }
  writeSync(1, out);
  return null;
}

function page(db: DatabaseSync, names: string[], ask: Extract<Ask, { table: string }>): Rows {
  const { table, from, count } = ask;
  const sheet = names.includes(table) ? table : names[0];
  const rows = db.prepare(`SELECT * FROM ${quoted(sheet)} LIMIT ? OFFSET ?`);
  rows.setReadBigInts(true); // a whole number past 2^53 is an error otherwise
  rows.setReturnArrays(true); // two columns of a view may have one name
  // ponytail: a page far down, and the count, walk the table each time; keep the count if that is felt
  const got = rows.all(count, from) as unknown as unknown[][];
  const total = db.prepare(`SELECT count(*) AS n FROM ${quoted(sheet)}`).get()?.n;
  return {
    columns: rows.columns().map((c) => c.name),
    rows: got.map((r) => r.map(cellOf)),
    total: Number(total),
    sheets: names,
    sheet,
  };
}

function shape(db: DatabaseSync, name: string): TableShape {
  const all = (sql: string, of = name) => db.prepare(sql).all(of);
  const columns = all(
    'SELECT name, type, "notnull", pk FROM pragma_table_xinfo(?) WHERE hidden <> 1',
  );
  const key = columns.filter((c) => Number(c.pk) > 0).map((c) => String(c.name));
  const indexes = all('SELECT name FROM pragma_index_list(?) WHERE "unique" AND NOT partial');
  const refs = new Map<unknown, { columns: string[]; table: string; to: string[] }>();
  for (const r of all(
    'SELECT id, "table", "from", "to" FROM pragma_foreign_key_list(?) ORDER BY id, seq',
  )) {
    const ref = refs.get(r.id) ?? { columns: [], table: String(r.table), to: [] };
    ref.columns.push(String(r.from));
    if (r.to !== null) ref.to.push(String(r.to)); // none named: the primary key
    refs.set(r.id, ref);
  }
  return {
    name,
    columns: columns.map((c) => ({
      name: String(c.name),
      type: String(c.type),
      pk: Number(c.pk) > 0,
      required: Number(c.notnull) > 0 || Number(c.pk) > 0,
    })),
    unique: [
      ...(key.length > 0 ? [key] : []),
      ...indexes.map((x) =>
        all("SELECT name FROM pragma_index_info(?)", String(x.name)).map((c) => String(c.name)),
      ),
    ],
    refs: [...refs.values()],
  };
}

if (import.meta.main) {
  let said: ReturnType<typeof read>;
  try {
    said = read(JSON.parse(process.argv[2]) as Ask);
  } catch (e) {
    said = `This database could not be read: ${errorText(e)}`;
  }
  if (said !== null) process.stdout.write(`${JSON.stringify(said)}\n`);
}
