import { DatabaseSync, type SQLOutputValue, type StatementSync } from "node:sqlite";
import type { CheckResult } from "../core/flow.ts";

export type ChangeState = "open" | "approved" | "rejected" | "auto";
export type ChangeCloser = "human" | "checks";

export interface Round {
  at: number;
  results: CheckResult[];
}

export interface ChangedFile {
  file: string;
  removed: number;
  added: number;
  endings?: number;
}

export interface ChatChange {
  id: number;
  chat: string;
  state: ChangeState;
  closedBy: ChangeCloser | null;
  reason: string;
  openedAt: number;
  closedAt: number | null;
  files: ChangedFile[];
  held: string[];
  hints: string[];
  rounds: Round[];
  costUsd: number;
  turns: number;
}

export interface StoredOpenChange {
  record: ChatChange;
  isSealed: boolean;
}

type SqlRow = Record<string, SQLOutputValue>;

const STATES: readonly ChangeState[] = ["open", "approved", "rejected", "auto"];

export class ChangeStore {
  private readonly database: DatabaseSync;
  private readonly selectAll: StatementSync;
  private readonly selectOpen: StatementSync;
  private readonly insertOpen: StatementSync;
  private readonly updateRecord: StatementSync;
  private readonly updateSealed: StatementSync;
  private readonly deleteRecord: StatementSync;

  constructor(databaseFile: string) {
    this.database = new DatabaseSync(databaseFile);
    this.database.exec("PRAGMA secure_delete = ON");
    this.createTable();
    this.selectAll = this.database.prepare("SELECT * FROM changes ORDER BY id");
    this.selectOpen = this.database.prepare(
      "SELECT * FROM changes WHERE state = 'open' ORDER BY id",
    );
    this.insertOpen = this.database.prepare(
      "INSERT INTO changes(chat, state, opened_at) VALUES (?, 'open', ?)",
    );
    this.updateRecord = this.database.prepare(
      "UPDATE changes SET state = ?, closed_by = ?, reason = ?, closed_at = ?, files = ?," +
        " held = ?, hints = ?, rounds = ?, cost_usd = ?, turns = ? WHERE id = ?",
    );
    this.updateSealed = this.database.prepare("UPDATE changes SET sealed = ? WHERE id = ?");
    this.deleteRecord = this.database.prepare("DELETE FROM changes WHERE id = ?");
  }

  private createTable(): void {
    this.database.exec(
      "CREATE TABLE IF NOT EXISTS changes (" +
        " id INTEGER PRIMARY KEY AUTOINCREMENT, chat TEXT NOT NULL, state TEXT NOT NULL," +
        " closed_by TEXT, reason TEXT NOT NULL DEFAULT '', opened_at INTEGER NOT NULL," +
        " closed_at INTEGER, files TEXT NOT NULL DEFAULT '[]', held TEXT NOT NULL DEFAULT '[]'," +
        " hints TEXT NOT NULL DEFAULT '[]', rounds TEXT NOT NULL DEFAULT '[]'," +
        " cost_usd REAL NOT NULL DEFAULT 0, turns INTEGER NOT NULL DEFAULT 0," +
        " sealed INTEGER NOT NULL DEFAULT 1)",
    );
    const columns: SqlRow[] = this.database.prepare("PRAGMA table_info(changes)").all();
    if (!columns.some((column) => column.name === "sealed")) {
      this.database.exec("ALTER TABLE changes ADD COLUMN sealed INTEGER NOT NULL DEFAULT 1");
    }
  }

  all(): ChatChange[] {
    return this.selectAll.all().map(changeOf);
  }

  openChanges(): StoredOpenChange[] {
    return this.selectOpen
      .all()
      .map((row) => ({ record: changeOf(row), isSealed: Number(row.sealed) === 1 }));
  }

  insert(chat: string, openedAtUnixS: number): ChatChange {
    const inserted = this.insertOpen.run(chat, openedAtUnixS);
    return {
      id: Number(inserted.lastInsertRowid),
      chat,
      state: "open",
      closedBy: null,
      reason: "",
      openedAt: openedAtUnixS,
      closedAt: null,
      files: [],
      held: [],
      hints: [],
      rounds: [],
      costUsd: 0,
      turns: 0,
    };
  }

  save(record: ChatChange): void {
    this.updateRecord.run(
      record.state,
      record.closedBy,
      record.reason,
      record.closedAt,
      JSON.stringify(record.files),
      JSON.stringify(record.held),
      JSON.stringify(record.hints),
      JSON.stringify(record.rounds),
      record.costUsd,
      record.turns,
      record.id,
    );
  }

  setSealed(id: number, isSealed: boolean): void {
    this.updateSealed.run(isSealed ? 1 : 0, id);
  }

  delete(id: number): void {
    this.deleteRecord.run(id);
  }
}

function changeOf(row: SqlRow): ChatChange {
  return {
    id: Number(row.id),
    chat: String(row.chat),
    state: stateOf(row.state),
    closedBy: row.closed_by === "human" || row.closed_by === "checks" ? row.closed_by : null,
    reason: String(row.reason),
    openedAt: Number(row.opened_at),
    closedAt: row.closed_at === null ? null : Number(row.closed_at),
    files: jsonList<ChangedFile>(row.files),
    held: jsonList<string>(row.held),
    hints: jsonList<string>(row.hints),
    rounds: jsonList<Round>(row.rounds),
    costUsd: Number(row.cost_usd),
    turns: Number(row.turns),
  };
}

function stateOf(value: SQLOutputValue | undefined): ChangeState {
  const state: ChangeState | undefined = STATES.find((known) => known === value);
  if (state === undefined) throw new Error(`unknown state of a change: ${String(value)}`);
  return state;
}

function jsonList<Item>(value: SQLOutputValue | undefined): Item[] {
  const parsed: unknown = JSON.parse(String(value));
  if (!Array.isArray(parsed)) throw new Error(`not a list in the changes table: ${String(value)}`);
  return parsed as Item[];
}
