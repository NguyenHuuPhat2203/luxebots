import { DatabaseSync, type SQLOutputValue, type StatementSync } from "node:sqlite";
import type { SessionFork } from "../core/domain.ts";

export interface Point {
  readonly who: string;
  readonly session: string | null;
  readonly messageId: string | null;
}

interface SessionPosition {
  session: string | null;
  messageId: string | null;
}

type SqlRow = Record<string, SQLOutputValue>;

const TABLES = ["rewind_tail", "rewind_point", "rewind_copy"] as const;

export class Rewinds {
  private readonly database: DatabaseSync;
  private readonly selectCopy: StatementSync;
  private readonly insertCopy: StatementSync;
  private readonly selectTail: StatementSync;
  private readonly insertTail: StatementSync;
  private readonly deleteTail: StatementSync;
  private readonly selectPoint: StatementSync;
  private readonly insertPoint: StatementSync;
  private readonly deleteCopy: StatementSync;
  private readonly deleteAll: StatementSync[];

  constructor(file: string = ":memory:") {
    this.database = new DatabaseSync(file);
    this.database.exec("PRAGMA secure_delete = ON");
    this.createTables();
    this.selectCopy = this.database.prepare(
      "SELECT session, at FROM rewind_copy WHERE channel = ? AND who = ?",
    );
    this.insertCopy = this.database.prepare(
      "INSERT OR REPLACE INTO rewind_copy(channel, who, session, at) VALUES (?, ?, ?, ?)",
    );
    this.selectTail = this.database.prepare(
      "SELECT session, at FROM rewind_tail WHERE channel = ? AND who = ?",
    );
    this.insertTail = this.database.prepare(
      "INSERT OR REPLACE INTO rewind_tail(channel, who, session, at) VALUES (?, ?, ?, ?)",
    );
    this.deleteTail = this.database.prepare(
      "DELETE FROM rewind_tail WHERE channel = ? AND who = ?",
    );
    this.selectPoint = this.database.prepare(
      "SELECT who, session, at FROM rewind_point WHERE channel = ? AND client = ?",
    );
    this.insertPoint = this.database.prepare(
      "INSERT OR REPLACE INTO rewind_point(channel, client, who, session, at)" +
        " VALUES (?, ?, ?, ?, ?)",
    );
    this.deleteCopy = this.database.prepare("DELETE FROM rewind_copy WHERE channel = ?");
    this.deleteAll = TABLES.map((table) =>
      this.database.prepare(`DELETE FROM ${table} WHERE channel = ?`),
    );
  }

  private createTables(): void {
    this.database.exec(
      "CREATE TABLE IF NOT EXISTS rewind_tail (" +
        " channel TEXT NOT NULL, who TEXT NOT NULL, session TEXT NOT NULL, at TEXT," +
        " PRIMARY KEY (channel, who))",
    );
    this.database.exec(
      "CREATE TABLE IF NOT EXISTS rewind_point (" +
        " channel TEXT NOT NULL, client TEXT NOT NULL, who TEXT NOT NULL, session TEXT, at TEXT," +
        " PRIMARY KEY (channel, client))",
    );
    this.database.exec(
      "CREATE TABLE IF NOT EXISTS rewind_copy (" +
        " channel TEXT NOT NULL, who TEXT NOT NULL, session TEXT NOT NULL, at TEXT," +
        " PRIMARY KEY (channel, who))",
    );
  }

  copyOf(chat: string, who: string): SessionFork | null {
    const row: SqlRow | undefined = this.selectCopy.get(chat, who);
    if (row === undefined) return null;
    const { session, messageId } = positionOf(row);
    return session === null ? null : { session, messageId };
  }

  fork(chat: string, who: string, copy: SessionFork): void {
    this.insertCopy.run(chat, who, copy.session, copy.messageId);
  }

  settle(chat: string, who: string, session: string, tail: string | null): void {
    this.insertTail.run(chat, who, session, tail);
  }

  mark(chat: string, client: string, who: string, own: string | null): void {
    const tailRow: SqlRow | undefined = this.selectTail.get(chat, who);
    this.deleteTail.run(chat, who);
    if (client === "") return;
    const before: SessionPosition | null = this.positionBefore(
      { chat, who, own },
      tailRow === undefined ? null : positionOf(tailRow),
    );
    if (before === null) return;
    this.insertPoint.run(chat, client, who, before.session, before.messageId);
  }

  point(chat: string, client: string): Point | null {
    const row: SqlRow | undefined = this.selectPoint.get(chat, client);
    return row === undefined ? null : { who: String(row.who), ...positionOf(row) };
  }

  inherit(from: string, target: string, clients: readonly string[]): void {
    for (const client of clients) {
      const point: Point | null = this.point(from, client);
      if (point === null) continue;
      this.insertPoint.run(target, client, point.who, point.session, point.messageId);
    }
  }

  unfork(chat: string): void {
    this.deleteCopy.run(chat);
  }

  drop(chat: string): void {
    for (const statement of this.deleteAll) statement.run(chat);
  }

  private positionBefore(
    run: { chat: string; who: string; own: string | null },
    tail: SessionPosition | null,
  ): SessionPosition | null {
    if (run.own !== null) {
      return tail?.session === run.own ? { session: run.own, messageId: tail.messageId } : null;
    }
    return this.copyOf(run.chat, run.who) ?? { session: null, messageId: null };
  }
}

function positionOf(row: SqlRow): SessionPosition {
  return { session: textOrNull(row.session), messageId: textOrNull(row.at) };
}

function textOrNull(value: SQLOutputValue | undefined): string | null {
  return value === null || value === undefined ? null : String(value);
}
