import { DatabaseSync, type SQLOutputValue, type StatementSync } from "node:sqlite";
import type { MailboxKind } from "../core/wire.ts";
import type { Mail } from "./source.ts";

export interface MailRow {
  readonly number: number;
  readonly id: string;
  readonly thread: string;
  readonly subject: string;
  readonly sender: string;
  readonly received: string;
  readonly body: string;
  readonly sentTo: string;
  readonly seen: string;
  readonly isPending: boolean;
  readonly summary: string | null;
  readonly needsReply: boolean;
  readonly story: string;
  readonly kind: MailboxKind;
}

export interface MailSummary {
  readonly id: string;
  readonly summary: string;
  readonly needsReply: boolean;
  readonly story: string;
}

export interface MailArrival {
  readonly seen: string;
  readonly isPending: boolean;
  readonly kind: MailboxKind;
}

const COLUMNS: string =
  "rowid AS number, id, thread, subject, sender, received, body, sent_to AS sentTo, seen," +
  " pending AS isPending, summary, needs_reply AS needsReply, story, box AS kind";

function toMailRow(row: Record<string, SQLOutputValue>): MailRow {
  return {
    number: Number(row.number),
    id: String(row.id),
    thread: String(row.thread),
    subject: String(row.subject),
    sender: String(row.sender),
    received: String(row.received),
    body: String(row.body),
    sentTo: String(row.sentTo),
    seen: String(row.seen),
    isPending: Boolean(row.isPending),
    summary: row.summary === null ? null : String(row.summary),
    needsReply: Boolean(row.needsReply),
    story: String(row.story),
    kind: row.kind === "gmail" || row.kind === "mock" ? row.kind : "outlook",
  };
}

export class MailStore {
  private readonly database: DatabaseSync;
  private readonly statements: Map<string, StatementSync> = new Map();

  constructor(file: string) {
    this.database = new DatabaseSync(file);
    this.database.exec("PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL");
    this.database.exec(
      "CREATE TABLE IF NOT EXISTS mail (id TEXT PRIMARY KEY, thread TEXT NOT NULL," +
        " subject TEXT NOT NULL, sender TEXT NOT NULL, received TEXT NOT NULL," +
        " body TEXT NOT NULL, sent_to TEXT NOT NULL, seen TEXT NOT NULL," +
        " pending INTEGER NOT NULL," +
        " summary TEXT, needs_reply INTEGER NOT NULL DEFAULT 0, story TEXT NOT NULL DEFAULT ''," +
        " box TEXT NOT NULL DEFAULT '')",
    );
    this.addMissingBoxColumn();
    this.database.exec("CREATE INDEX IF NOT EXISTS mail_thread ON mail(thread, received)");
    this.database.exec("CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT)");
  }

  private addMissingBoxColumn(): void {
    const columns: Record<string, SQLOutputValue>[] =
      this.prepared("PRAGMA table_info(mail)").all();
    if (!columns.some((column) => column.name === "box")) {
      this.database.exec("ALTER TABLE mail ADD COLUMN box TEXT NOT NULL DEFAULT ''");
    }
  }

  private prepared(sql: string): StatementSync {
    let statement: StatementSync | undefined = this.statements.get(sql);
    if (!statement) {
      statement = this.database.prepare(sql);
      this.statements.set(sql, statement);
    }
    return statement;
  }

  private transaction<T>(work: () => T): T {
    this.database.exec("BEGIN");
    try {
      const result: T = work();
      this.database.exec("COMMIT");
      return result;
    } catch (error) {
      this.database.exec("ROLLBACK");
      throw error;
    }
  }

  getState(key: string): string | null {
    const row: Record<string, SQLOutputValue> | undefined = this.prepared(
      "SELECT value FROM state WHERE key = ?",
    ).get(key);
    return row ? String(row.value) : null;
  }

  setState(key: string, value: string): void {
    this.prepared("INSERT OR REPLACE INTO state VALUES (?, ?)").run(key, value);
  }

  adoptSingleMailboxRows(kinds: readonly MailboxKind[]): void {
    const cursor: string | null = this.getState("cursor");
    const [only] = kinds;
    this.transaction(() => {
      if (only && kinds.length === 1) {
        this.prepared("UPDATE mail SET box = ? WHERE box = ''").run(only);
        if (cursor !== null) this.setState(`cursor:${only}`, cursor);
      } else {
        this.prepared("DELETE FROM mail WHERE box = ''").run();
      }
      this.prepared("DELETE FROM state WHERE key = 'cursor'").run();
    });
  }

  clearMailbox(kind: MailboxKind): void {
    this.transaction(() => {
      this.prepared("DELETE FROM mail WHERE box = ?").run(kind);
      this.prepared("DELETE FROM state WHERE key = ?").run(`cursor:${kind}`);
    });
  }

  deleteFetchedBefore(before: string): void {
    this.prepared("DELETE FROM mail WHERE seen < ?").run(before);
  }

  deleteMails(ids: readonly string[]): void {
    this.prepared("DELETE FROM mail WHERE id IN (SELECT value FROM json_each(?))").run(
      JSON.stringify(ids),
    );
  }

  keepNew(mails: readonly Mail[], { seen, isPending, kind }: MailArrival): Mail[] {
    const insert: StatementSync = this.prepared(
      "INSERT OR IGNORE INTO mail" +
        " (id, thread, subject, sender, received, body, sent_to, seen, pending, box)" +
        " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
    );
    const pending: number = isPending ? 1 : 0;
    return this.transaction(() =>
      mails.filter((mail) => {
        const { changes } = insert.run(
          mail.id,
          mail.thread,
          mail.subject,
          mail.sender,
          mail.received,
          mail.body,
          mail.recipients,
          seen,
          pending,
          kind,
        );
        return Number(changes) > 0;
      }),
    );
  }

  saveSummaries(summaries: readonly MailSummary[]): void {
    const update: StatementSync = this.prepared(
      "UPDATE mail SET pending = 0, summary = ?, needs_reply = ?, story = ? WHERE id = ?",
    );
    this.transaction(() => {
      for (const { id, summary, needsReply, story } of summaries) {
        update.run(summary, needsReply ? 1 : 0, story, id);
      }
    });
  }

  private rows(where: string, ...values: (string | number)[]): MailRow[] {
    return this.prepared(`SELECT ${COLUMNS} FROM mail WHERE ${where} ORDER BY received, id`)
      .all(...values)
      .map(toMailRow);
  }

  senders(): { id: string; sender: string }[] {
    return this.prepared("SELECT id, sender FROM mail")
      .all()
      .map((row) => ({ id: String(row.id), sender: String(row.sender) }));
  }

  pending(): MailRow[] {
    return this.rows("pending = 1");
  }

  summedByIds(ids: readonly string[]): MailRow[] {
    return this.rows(
      "summary IS NOT NULL AND id IN (SELECT value FROM json_each(?))",
      JSON.stringify(ids),
    );
  }

  seenSince(since: string): MailRow[] {
    return this.rows("summary IS NOT NULL AND (seen > ?)", since);
  }

  countSeenSince(since: string): number {
    const row: Record<string, SQLOutputValue> | undefined = this.prepared(
      "SELECT COUNT(*) AS count FROM mail WHERE summary IS NOT NULL AND (seen > ?)",
    ).get(since);
    return Number(row?.count ?? 0);
  }

  receivedSince(since: string): MailRow[] {
    return this.rows("summary IS NOT NULL AND (received > ?)", since);
  }

  byNumber(typed: string): MailRow | null {
    return (/^[0-9]+$/.test(typed) ? this.rows("rowid = ?", typed)[0] : undefined) ?? null;
  }

  threads(kind: MailboxKind): Set<string> {
    return new Set(
      this.prepared("SELECT DISTINCT thread FROM mail WHERE box = ?")
        .all(kind)
        .map((row) => String(row.thread)),
    );
  }

  earlierThan(mails: readonly MailRow[]): (mail: MailRow) => MailRow[] {
    const threads: string[] = [...new Set(mails.map((mail) => mail.thread))];
    const conversations: Map<string, MailRow[]> = Map.groupBy(
      this.rows("thread IN (SELECT value FROM json_each(?))", JSON.stringify(threads)),
      (row) => row.thread,
    );
    return (mail: MailRow): MailRow[] =>
      (conversations.get(mail.thread) ?? []).filter(
        (other) => other.kind === mail.kind && other.received < mail.received,
      );
  }
}
