/**
 * Where a chat's developer stood just before each message its human typed, so a new chat can be
 * forked from an earlier message: the session and the message of it to continue a copy from
 * (`Copy`). Three small tables of the project's one SQLite file: the session's last message after
 * each finished run (`tail`), the point before each message that began a run (`point`), and the
 * copy a forked chat's developer has not started yet (`copy`).
 */
import { DatabaseSync } from "node:sqlite";
import type { SessionFork } from "../core/domain.ts";

/**
 * Where the conversation of `who` (its name in the `SessionStore`) stood just before a message:
 * `session` null = it had none yet, so a fork starts fresh; `at` null with a session = the engine
 * keeps no message to copy at (another provider's).
 */
export interface Point {
  readonly who: string;
  readonly session: string | null;
  readonly at: string | null;
}

interface Row {
  who?: string;
  session: string | null;
  at: string | null;
}

export class Rewinds {
  private readonly db: DatabaseSync;

  constructor(file = ":memory:") {
    this.db = new DatabaseSync(file);
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS rewind_tail (" +
        " channel TEXT NOT NULL, who TEXT NOT NULL, session TEXT NOT NULL, at TEXT," +
        " PRIMARY KEY (channel, who))",
    );
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS rewind_point (" +
        " channel TEXT NOT NULL, client TEXT NOT NULL, who TEXT NOT NULL, session TEXT, at TEXT," +
        " PRIMARY KEY (channel, client))",
    );
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS rewind_copy (" +
        " channel TEXT NOT NULL, who TEXT NOT NULL, session TEXT NOT NULL, at TEXT," +
        " PRIMARY KEY (channel, who))",
    );
  }

  /**
   * What `who` is to continue as a copy while it has no session of its own: a forked chat's first
   * run. Null: nothing (it is not a fork, or it has run since).
   */
  copyOf(chat: string, who: string): SessionFork | null {
    const r = this.db
      .prepare("SELECT session, at FROM rewind_copy WHERE channel = ? AND who = ?")
      .get(chat, who) as unknown as Row | undefined;
    return r === undefined || r.session === null ? null : { session: r.session, at: r.at };
  }

  /** `who` of `chat` starts from `copy` at its next run (the chat is a fork). */
  fork(chat: string, who: string, copy: SessionFork): void {
    this.db
      .prepare("INSERT OR REPLACE INTO rewind_copy(channel, who, session, at) VALUES (?, ?, ?, ?)")
      .run(chat, who, copy.session, copy.at);
  }

  /**
   * `who` finished a run in `session`: its last message is `tail` (null: an engine that has none).
   * Only a finished run says where the session stands: a stopped one leaves it unknown.
   */
  settle(chat: string, who: string, session: string, tail: string | null): void {
    this.db
      .prepare("INSERT OR REPLACE INTO rewind_tail(channel, who, session, at) VALUES (?, ?, ?, ?)")
      .run(chat, who, session, tail);
  }

  /**
   * A run of `who` in `chat` begins, in the session `own` (null: it has none). The message `client`
   * (`""`: none that the human typed) gets the point just before it, when that is known: a fresh
   * session, a copy not started yet, or a session whose last message a finished run settled. The
   * run moves the session on, so what `settle` said of it is dropped until the run ends.
   */
  mark(chat: string, client: string, who: string, own: string | null): void {
    const tail = this.db
      .prepare("SELECT session, at FROM rewind_tail WHERE channel = ? AND who = ?")
      .get(chat, who) as unknown as Row | undefined;
    this.db.prepare("DELETE FROM rewind_tail WHERE channel = ? AND who = ?").run(chat, who);
    if (client === "") return;
    const copy = own === null ? this.copyOf(chat, who) : null;
    let point: Row | null;
    if (own !== null) point = tail?.session === own ? { session: own, at: tail.at } : null;
    else point = copy ?? { session: null, at: null };
    if (point === null) return;
    this.db
      .prepare(
        "INSERT OR REPLACE INTO rewind_point(channel, client, who, session, at)" +
          " VALUES (?, ?, ?, ?, ?)",
      )
      .run(chat, client, who, point.session, point.at);
  }

  /** The point before the message `client` typed in `chat`; null: none was kept for it. */
  point(chat: string, client: string): Point | null {
    const r = this.db
      .prepare("SELECT who, session, at FROM rewind_point WHERE channel = ? AND client = ?")
      .get(chat, client) as unknown as Row | undefined;
    return r === undefined ? null : { who: r.who ?? "", session: r.session, at: r.at };
  }

  /** The points of the messages `clients` of `from`, for the chat `to` that carries copies of them. */
  inherit(from: string, to: string, clients: readonly string[]): void {
    for (const client of clients) {
      const p = this.point(from, client);
      if (p === null) continue;
      this.db
        .prepare(
          "INSERT OR REPLACE INTO rewind_point(channel, client, who, session, at)" +
            " VALUES (?, ?, ?, ?, ?)",
        )
        .run(to, client, p.who, p.session, p.at);
    }
  }

  /** `chat` starts fresh (`/new`): a copy it had not started from is dropped. */
  unfork(chat: string): void {
    this.db.prepare("DELETE FROM rewind_copy WHERE channel = ?").run(chat);
  }

  /** `chat`'s history is gone (`/clear`): nothing of it can be forked. */
  drop(chat: string): void {
    for (const table of ["rewind_tail", "rewind_point", "rewind_copy"]) {
      this.db.prepare(`DELETE FROM ${table} WHERE channel = ?`).run(chat);
    }
  }
}
