/**
 * The memory's one SQLite file: the schema, the statements kept prepared, and a re-entrant
 * transaction. Used from one thread only, like `EventStore`; the parts of the memory share one
 * `Store`, so a transaction one opens holds for what the others do inside it.
 */
import { existsSync } from "node:fs";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { unixSeconds as clock } from "./model.ts";

const SCHEMA = `
CREATE TABLE IF NOT EXISTS entity (id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL,
  aliases TEXT NOT NULL DEFAULT '[]', body TEXT NOT NULL DEFAULT '', mtime REAL);
CREATE TABLE IF NOT EXISTS fact (id INTEGER PRIMARY KEY, key TEXT UNIQUE, text TEXT NOT NULL,
  kind TEXT NOT NULL, source TEXT NOT NULL, quote TEXT, role TEXT NOT NULL DEFAULT '',
  feature TEXT NOT NULL DEFAULT '', task TEXT, chat TEXT NOT NULL DEFAULT '', at REAL NOT NULL,
  state TEXT NOT NULL, until REAL, replaced_by INTEGER, why TEXT, retiring TEXT, verdict TEXT,
  confirmed INTEGER NOT NULL DEFAULT 0, used INTEGER NOT NULL DEFAULT 0, used_at REAL,
  briefed INTEGER NOT NULL DEFAULT 0, passed INTEGER NOT NULL DEFAULT 0,
  rejected INTEGER NOT NULL DEFAULT 0);
CREATE TABLE IF NOT EXISTS about (fact INTEGER NOT NULL, entity TEXT NOT NULL, line INTEGER,
  sha TEXT, PRIMARY KEY (fact, entity));
CREATE TABLE IF NOT EXISTS edge (src TEXT NOT NULL, rel TEXT NOT NULL, dst TEXT NOT NULL,
  PRIMARY KEY (src, rel, dst));
CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(ref UNINDEXED, body,
  tokenize = 'unicode61 remove_diacritics 2');
CREATE TABLE IF NOT EXISTS proposal (n INTEGER PRIMARY KEY, op TEXT NOT NULL, ids TEXT NOT NULL,
  text TEXT, why TEXT NOT NULL, at REAL NOT NULL);
`;

type Param = string | number | null;

export class MemoryStore {
  /** The file is new, so the event log may be replayed into it once (later, what the human deleted must stay deleted). */
  readonly fresh: boolean;
  private readonly db: DatabaseSync;
  private readonly stmts = new Map<string, StatementSync>();
  private depth = 0;
  /** The clock every part stamps its rows with: unix seconds. */
  readonly now: () => number;

  constructor(file: string, now: () => number = clock) {
    this.now = now;
    this.fresh = file === ":memory:" || !existsSync(file);
    this.db = new DatabaseSync(file);
    this.db.exec(SCHEMA);
    this.addVerdict();
    this.addBriefCounts();
  }

  /**
   * A file made before `fact.verdict` has no such column: add it, and fill it once from the text
   * of the decisions a gate wrote (`HarnessMemory.decided`: "<gate> gate: approved|rejected ...").
   */
  private addVerdict(): void {
    const cols = this.all<{ name: string }>("PRAGMA table_info(fact)");
    if (cols.some((c) => c.name === "verdict")) return;
    this.db.exec("ALTER TABLE fact ADD COLUMN verdict TEXT");
    this.db.exec(
      "UPDATE fact SET verdict = CASE WHEN instr(text, ': rejected') > 0 " +
        "THEN 'rejected' ELSE 'approved' END WHERE key LIKE 'decision:%'",
    );
  }

  /** A file made before the brief counters (`fact.briefed`, `passed`, `rejected`) has no such columns: add them, at 0. */
  private addBriefCounts(): void {
    const cols = this.all<{ name: string }>("PRAGMA table_info(fact)");
    for (const name of ["briefed", "passed", "rejected"]) {
      if (!cols.some((c) => c.name === name)) {
        this.db.exec(`ALTER TABLE fact ADD COLUMN ${name} INTEGER NOT NULL DEFAULT 0`);
      }
    }
  }

  private st(sql: string): StatementSync {
    let s = this.stmts.get(sql);
    if (s === undefined) {
      s = this.db.prepare(sql);
      this.stmts.set(sql, s);
    }
    return s;
  }

  /** The rows of a query, each read by column name as `T` says (the caller names what its SQL selects). */
  all<T>(sql: string, ...p: Param[]): T[] {
    return this.st(sql).all(...p) as unknown as T[];
  }

  get<T>(sql: string, ...p: Param[]): T | undefined {
    return this.st(sql).get(...p) as T | undefined;
  }

  /** The row of a query that must have one (its key was just read, or written): an Error when it has none. */
  one<T>(sql: string, ...p: Param[]): T {
    const row = this.get<T>(sql, ...p);
    if (row === undefined) throw new Error(`no row: ${sql} [${p.join(", ")}]`);
    return row;
  }

  run(sql: string, ...p: Param[]): { changes: number; id: number } {
    const r = this.st(sql).run(...p);
    return { changes: Number(r.changes), id: Number(r.lastInsertRowid) };
  }

  /** A transaction: commit when `fn` returns, roll back when it throws; inside one, `fn` just runs. */
  tx<T>(fn: () => T): T {
    if (this.depth > 0) return fn();
    this.depth++;
    this.db.exec("BEGIN");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    } finally {
      this.depth--;
    }
  }
}
