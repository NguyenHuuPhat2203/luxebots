/** The inbox's store: the mail kept in `inbox.db` (each with its mailbox), the summaries, each mailbox's cursor and the digest marks. */
import { DatabaseSync } from "node:sqlite";
import type { MailboxKind } from "../core/wire.ts";
import type { Mail } from "./source.ts";

/** A row of `mail`. `n` is its rowid: the number a human names a mail by. */
export interface MailRow {
  n: number;
  id: string;
  thread: string;
  subject: string;
  sender: string;
  received: string;
  body: string;
  sent_to: string;
  seen: string;
  pending: number;
  summary: string | null;
  needs_reply: number;
  story: string;
  /** the mailbox it came from (the `box` column) */
  kind: MailboxKind;
}

/**
 * `pending`: arrived and not yet summed up. A mail with no summary and not pending was only
 * looked up as the history of a conversation.
 */
export class MailStore {
  private readonly db: DatabaseSync;

  constructor(file: string) {
    this.db = new DatabaseSync(file);
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS mail (id TEXT PRIMARY KEY, thread TEXT NOT NULL," +
        " subject TEXT NOT NULL, sender TEXT NOT NULL, received TEXT NOT NULL," +
        " body TEXT NOT NULL, sent_to TEXT NOT NULL, seen TEXT NOT NULL," +
        " pending INTEGER NOT NULL," +
        " summary TEXT, needs_reply INTEGER NOT NULL DEFAULT 0, story TEXT NOT NULL DEFAULT ''," +
        " box TEXT NOT NULL DEFAULT '')",
    );
    // a store of the single-mailbox inbox has no `box`
    if (!this.query<{ name: string }>("PRAGMA table_info(mail)").some((c) => c.name === "box")) {
      this.db.exec("ALTER TABLE mail ADD COLUMN box TEXT NOT NULL DEFAULT ''");
    }
    this.db.exec("CREATE INDEX IF NOT EXISTS mail_thread ON mail(thread, received)");
    this.db.exec("CREATE TABLE IF NOT EXISTS state (key TEXT PRIMARY KEY, value TEXT)");
  }

  private tx<T>(fn: () => T): T {
    this.db.exec("BEGIN");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  get(key: string): string | null {
    return (
      this.query<{ value: string }>("SELECT value FROM state WHERE key = ?", key)[0]?.value ?? null
    );
  }

  set(key: string, value: string): void {
    this.tx(() => this.db.prepare("INSERT OR REPLACE INTO state VALUES (?, ?)").run(key, value));
  }

  /**
   * What a store of the single-mailbox inbox left (mails with no `box`, the `cursor` key) is the
   * only mailbox's; with several it is not known whose it was, and the mails are dropped.
   */
  adopt(kinds: MailboxKind[]): void {
    const cursor = this.get("cursor");
    this.tx(() => {
      if (kinds.length === 1) {
        this.db.prepare("UPDATE mail SET box = ? WHERE box = ''").run(kinds[0] as string);
        if (cursor !== null) {
          this.db
            .prepare("INSERT OR REPLACE INTO state VALUES (?, ?)")
            .run(`cursor:${kinds[0]}`, cursor);
        }
      } else {
        this.db.exec("DELETE FROM mail WHERE box = ''");
      }
      this.db.exec("DELETE FROM state WHERE key = 'cursor'");
    });
  }

  /** Forgets a mailbox's mails and where its fetch stood; the rest of the state stays. */
  clearBox(kind: MailboxKind): void {
    this.tx(() => {
      this.db.prepare("DELETE FROM mail WHERE box = ?").run(kind);
      this.db.prepare("DELETE FROM state WHERE key = ?").run(`cursor:${kind}`);
    });
  }

  /** Drops the mails fetched before `before`. */
  forget(before: string): void {
    this.tx(() => this.db.prepare("DELETE FROM mail WHERE seen < ?").run(before));
  }

  drop(ids: Iterable<string>): void {
    this.tx(() => {
      const del = this.db.prepare("DELETE FROM mail WHERE id = ?");
      for (const i of ids) del.run(i);
    });
  }

  /** Keeps the mails of `kind` it has not seen; returns those. */
  add(mails: Iterable<Mail>, seen: string, pending: boolean, kind: MailboxKind): Mail[] {
    const fresh: Mail[] = [];
    this.tx(() => {
      const sql =
        "INSERT OR IGNORE INTO mail" +
        " (id, thread, subject, sender, received, body, sent_to, seen, pending, box)" +
        " VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)";
      const ins = this.db.prepare(sql);
      for (const m of mails) {
        const r = ins.run(
          m.id, m.thread, m.subject, m.sender, m.received, m.body, m.to, seen, pending ? 1 : 0, kind,
        ); // biome-ignore format: one row of columns
        if (Number(r.changes)) fresh.push(m);
      }
    });
    return fresh;
  }

  done(id: string, summary: string, needsReply: boolean, story: string): void {
    this.tx(() =>
      this.db
        .prepare(
          "UPDATE mail SET pending = 0, summary = ?, needs_reply = ?, story = ? WHERE id = ?",
        )
        .run(summary, needsReply ? 1 : 0, story, id),
    );
  }

  /** The rows of `sql` as `T`: the one cast of this store's SQLite rows. */
  private query<T>(sql: string, ...args: (string | number)[]): T[] {
    return this.db.prepare(sql).all(...args) as unknown as T[];
  }

  private rows(where: string, ...args: (string | number)[]): MailRow[] {
    return this.query<MailRow>(
      `SELECT rowid AS n, *, box AS kind FROM mail WHERE ${where} ORDER BY received, id`,
      ...args,
    );
  }

  all(): MailRow[] {
    return this.rows("1");
  }

  /** Arrived and not yet summed up. */
  pending(): MailRow[] {
    return this.rows("pending = 1");
  }

  /** The summed-up mails among `ids`. */
  byIds(ids: string[]): MailRow[] {
    const marks = ids.map(() => "?").join(",");
    return this.rows(`summary IS NOT NULL AND (id IN (${marks}))`, ...ids);
  }

  /** The summed-up mails fetched after `since` (UTC, ISO 8601; "" = all). */
  seenSince(since: string): MailRow[] {
    return this.rows("summary IS NOT NULL AND (seen > ?)", since);
  }

  /** The summed-up mails received after `since` (UTC, ISO 8601). */
  receivedSince(since: string): MailRow[] {
    return this.rows("summary IS NOT NULL AND (received > ?)", since);
  }

  /** The mail a human names by `n`, as typed; null when there is none. */
  byNumber(n: string): MailRow | null {
    return (/^[0-9]+$/.test(n) ? this.rows("rowid = ?", n)[0] : undefined) ?? null;
  }

  /** The conversations stored for `kind`. */
  threads(kind: MailboxKind): Set<string> {
    return new Set(
      this.query<{ thread: string }>("SELECT DISTINCT thread FROM mail WHERE box = ?", kind).map(
        (r) => r.thread,
      ),
    );
  }

  /** The mails of its conversation that came before it, oldest first. */
  earlier(row: MailRow): MailRow[] {
    return this.rows("thread = ? AND box = ? AND received < ?", row.thread, row.kind, row.received);
  }
}
