import { existsSync } from "node:fs";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { REJECTED_MARK, unixSeconds } from "./model.ts";
import { type SqlRow, textAt } from "./rows.ts";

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
CREATE TABLE IF NOT EXISTS search_ref (ref TEXT PRIMARY KEY, row INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS proposal (n INTEGER PRIMARY KEY, op TEXT NOT NULL, ids TEXT NOT NULL,
  text TEXT, why TEXT NOT NULL, at REAL NOT NULL);
CREATE INDEX IF NOT EXISTS about_entity ON about (entity, fact);
CREATE INDEX IF NOT EXISTS edge_dst ON edge (dst, rel);
CREATE INDEX IF NOT EXISTS fact_retiring ON fact (id) WHERE retiring IS NOT NULL;
CREATE INDEX IF NOT EXISTS fact_decision ON fact (id) WHERE kind = 'decision' AND state = 'kept';
`;

const BRIEF_COUNTER_COLUMNS: readonly string[] = ["briefed", "passed", "rejected"];

export type SqlParameter = string | number | null;

export interface RunResult {
  readonly changes: number;
  readonly lastRowId: number;
}

export class MemoryStore {
  readonly isNewFile: boolean;
  readonly now: () => number;
  private readonly database: DatabaseSync;
  private readonly statements: Map<string, StatementSync> = new Map();
  private transactionDepth: number = 0;

  constructor(file: string, now: () => number = unixSeconds) {
    this.now = now;
    this.isNewFile = file === ":memory:" || !existsSync(file);
    this.database = new DatabaseSync(file);
    this.database.exec(
      "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA secure_delete = ON",
    );
    const hasSearchRefs: boolean =
      this.get("SELECT 1 FROM sqlite_master WHERE name = 'search_ref'") !== undefined;
    this.database.exec(SCHEMA);
    if (!hasSearchRefs) {
      this.run("INSERT OR REPLACE INTO search_ref (ref, row) SELECT ref, rowid FROM search");
    }
    this.addVerdictColumn();
    this.addBriefCounterColumns();
  }

  private factColumns(): Set<string> {
    return new Set(this.all("PRAGMA table_info(fact)").map((row) => textAt(row, "name")));
  }

  private addVerdictColumn(): void {
    if (this.factColumns().has("verdict")) return;
    this.database.exec("ALTER TABLE fact ADD COLUMN verdict TEXT");
    this.run(
      "UPDATE fact SET verdict = CASE WHEN instr(text, ?) > 0 THEN 'rejected' " +
        "ELSE 'approved' END WHERE key LIKE 'decision:%'",
      REJECTED_MARK,
    );
  }

  private addBriefCounterColumns(): void {
    const columns: Set<string> = this.factColumns();
    for (const name of BRIEF_COUNTER_COLUMNS) {
      if (!columns.has(name)) {
        this.database.exec(`ALTER TABLE fact ADD COLUMN ${name} INTEGER NOT NULL DEFAULT 0`);
      }
    }
  }

  private prepared(sql: string): StatementSync {
    let statement: StatementSync | undefined = this.statements.get(sql);
    if (statement === undefined) {
      statement = this.database.prepare(sql);
      this.statements.set(sql, statement);
    }
    return statement;
  }

  all(sql: string, ...parameters: SqlParameter[]): SqlRow[] {
    return this.prepared(sql).all(...parameters);
  }

  get(sql: string, ...parameters: SqlParameter[]): SqlRow | undefined {
    return this.prepared(sql).get(...parameters);
  }

  getRequired(sql: string, ...parameters: SqlParameter[]): SqlRow {
    const row: SqlRow | undefined = this.get(sql, ...parameters);
    if (row === undefined) throw new Error(`no row: ${sql} [${parameters.join(", ")}]`);
    return row;
  }

  run(sql: string, ...parameters: SqlParameter[]): RunResult {
    const result = this.prepared(sql).run(...parameters);
    return { changes: Number(result.changes), lastRowId: Number(result.lastInsertRowid) };
  }

  transaction<T>(work: () => T): T {
    if (this.transactionDepth > 0) return work();
    this.transactionDepth++;
    this.database.exec("BEGIN");
    try {
      const result: T = work();
      this.database.exec("COMMIT");
      return result;
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    } finally {
      this.transactionDepth--;
    }
  }
}
