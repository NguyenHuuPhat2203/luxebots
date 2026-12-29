/**
 * A SQLite file, read and never written: some rows of one of its tables or views. Each read is a process of its own (this file,
 * run by `exec`): `node:sqlite` cannot be interrupted, and a view can take any time to work out.
 */
import { closeSync, existsSync, openSync, readSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { pathToFileURL } from "node:url";
import { errorText } from "../std/compat.ts";
import { exec } from "../std/proc.ts";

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

interface Ask {
  readonly at: string;
  readonly table: string;
  readonly from: number;
  readonly count: number;
}

/** How long one read may take. */
const LIMIT_MS = 30_000;
/** How long it waits for a program that writes the file just then. */
const BUSY_MS = 3_000;
/** The most of one value that is shown. */
const LONGEST = 10_000;
const MAGIC = "SQLite format 3\0";

/** `count` rows of `table` ("" or one it has not: the first) from row `from` on. A string says why there are none. */
export async function readSqlite(
  at: string,
  table: string,
  from: number,
  count: number,
): Promise<Rows | string> {
  const ask: Ask = { at, table, from, count };
  try {
    const { output } = await exec(process.execPath, [import.meta.filename, JSON.stringify(ask)], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" }, // the desktop app's own program is Electron
      ms: LIMIT_MS,
    });
    // a warning of Node's may stand before it
    return JSON.parse(output.trimEnd().split("\n").at(-1) ?? "") as Rows | string;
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

function read({ at, table, from, count }: Ask): Rows | string {
  const head = headOf(at);
  if (head.toString("latin1", 0, 16) !== MAGIC)
    return "This is not a SQLite database, or it is encrypted.";
  const db = open(at, head);
  const names = db
    .prepare(
      "SELECT name FROM pragma_table_list WHERE schema = 'main' AND type <> 'shadow'" +
        " AND name NOT LIKE 'sqlite\\_%' ESCAPE '\\' ORDER BY type = 'view', name",
    )
    .all()
    .map((r) => String(r.name));
  if (names.length === 0) return "This database has no tables.";
  const sheet = names.includes(table) ? table : names[0];
  const page = db.prepare(`SELECT * FROM ${quoted(sheet)} LIMIT ? OFFSET ?`);
  page.setReadBigInts(true); // a whole number past 2^53 is an error otherwise
  page.setReturnArrays(true); // two columns of a view may have one name
  // ponytail: a page far down, and the count, walk the table each time; keep the count if that is felt
  const rows = page.all(count, from) as unknown as unknown[][];
  const total = db.prepare(`SELECT count(*) AS n FROM ${quoted(sheet)}`).get()?.n;
  return {
    columns: page.columns().map((c) => c.name),
    rows: rows.map((r) => r.map(cellOf)),
    total: Number(total),
    sheets: names,
    sheet,
  };
}

if (import.meta.main) {
  let said: Rows | string;
  try {
    said = read(JSON.parse(process.argv[2]) as Ask);
  } catch (e) {
    said = `This database could not be read: ${errorText(e)}`;
  }
  process.stdout.write(`${JSON.stringify(said)}\n`);
}
