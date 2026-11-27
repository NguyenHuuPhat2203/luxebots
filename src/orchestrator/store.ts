/**
 * Persistence: the append-only event log state is replayed from, and which chat each
 * feature answers to (JSON).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { pyDumps } from "../std/compat.ts";
import { asEventKind, type Event } from "./state.ts";

interface Link {
  chat: string;
  editor: boolean;
}

/** What `links.json` holds. */
interface LinksFile {
  order: string[];
  of: Record<string, Link>;
}

/**
 * Which chat a feature answers to, on disk so a restart forgets neither: the chat
 * that last started or decided it (whose "ok" means its gate, whose stream follows it),
 * and whether that request came from an editor (its tools for the feature's agents).
 */
export class Links {
  private path: string | null;
  private order: string[] = []; // features, latest touched first
  private of = new Map<string, Link>(); // feature -> {"chat": str, "editor": bool}

  /** No path: in memory. */
  constructor(file: string | null = null) {
    this.path = file;
    if (file && existsSync(file)) {
      const d = JSON.parse(readFileSync(file, "utf-8")) as LinksFile; // the file's one reader
      this.order = d.order;
      this.of = new Map(Object.entries(d.of));
    }
  }

  /** `chat` started or decided `fid`; `editor`: from an editor that lends its tools. */
  touch(chat: string, fid: string, editor: boolean): void {
    const i = this.order.indexOf(fid);
    if (i >= 0) this.order.splice(i, 1);
    this.order.unshift(fid);
    this.of.set(fid, { chat, editor });
    this.save();
  }

  /** Decided on the web card: its next agents use built-ins; its chat keeps it. */
  web(fid: string): void {
    const o = this.of.get(fid);
    if (o) {
      o.editor = false;
      this.save();
    }
  }

  /** The chat's features, latest touched first. */
  features(chat: string): string[] {
    return this.order.filter((f) => this.of.get(f)?.chat === chat);
  }

  chat(fid: string): string | null {
    return this.of.get(fid)?.chat ?? null;
  }

  /** The editor chat whose tools the feature's agents use; null = built-ins. */
  editor(fid: string): string | null {
    const o = this.of.get(fid);
    return o?.editor ? o.chat : null;
  }

  private save(): void {
    if (this.path) {
      mkdirSync(path.dirname(this.path), { recursive: true });
      writeFileSync(this.path, pyDumps({ order: this.order, of: this.of }), "utf-8");
    }
  }
}

export class EventStore {
  private db: DatabaseSync;

  constructor(file = ":memory:") {
    this.db = new DatabaseSync(file);
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS events (" +
        " id INTEGER PRIMARY KEY, feature_id TEXT NOT NULL, kind TEXT NOT NULL," +
        " payload TEXT NOT NULL," +
        " at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')))",
    );
    this.db.exec("CREATE INDEX IF NOT EXISTS events_feature ON events(feature_id, id)");
  }

  append(event: Event): void {
    this.db
      .prepare("INSERT INTO events(feature_id, kind, payload) VALUES (?, ?, ?)")
      .run(event.feature_id, event.kind, pyDumps(event.payload));
  }

  load(feature_id: string): Event[] {
    const rows = this.db
      .prepare("SELECT kind, payload FROM events WHERE feature_id = ? ORDER BY id")
      .all(feature_id) as { kind: string; payload: string }[];
    return rows.map((r) => ({
      feature_id,
      kind: asEventKind(r.kind),
      payload: JSON.parse(r.payload),
    }));
  }

  featureIds(): string[] {
    const rows = this.db
      .prepare("SELECT feature_id FROM events GROUP BY 1 ORDER BY MIN(id)")
      .all() as { feature_id: string }[];
    return rows.map((r) => r.feature_id);
  }

  /** (how many events, the last one's id): changes with every append or delete. */
  mark(feature_id: string): [number, number] {
    const row = this.db
      .prepare(
        "SELECT COUNT(*) AS n, COALESCE(MAX(id), 0) AS last FROM events WHERE feature_id = ?",
      )
      .get(feature_id) as { n: number; last: number };
    return [Number(row.n), Number(row.last)];
  }

  /** Feature -> when its first and its last event were logged (epoch seconds). */
  spans(): Map<string, [number, number]> {
    const rows = this.db
      .prepare(
        "SELECT feature_id, MIN(strftime('%s', at)) AS a, MAX(strftime('%s', at)) AS b" +
          " FROM events GROUP BY 1",
      )
      .all() as { feature_id: string; a: string; b: string }[];
    return new Map(rows.map((r) => [r.feature_id, [Number(r.a), Number(r.b)]]));
  }

  delete(feature_id: string): void {
    this.db.prepare("DELETE FROM events WHERE feature_id = ?").run(feature_id);
  }
}
