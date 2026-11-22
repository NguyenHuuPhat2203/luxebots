/**
 * Persistence: the append-only event log state is replayed from and the UI log of what
 * humans saw (SQLite), and which chat each feature answers to (JSON).
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { type Json, pyDumps } from "../compat.ts";
import type { RunCost } from "../domain.ts";
import { asEventKind, type Event } from "./state.ts";

/**
 * Where a lobby chat lives: "web" (`""`, `web:<hex>`), "vscode" (`vscode:<hex>`),
 * "telegram" (`telegram:<chat>[-<topic>]`) or "discord" (`discord:<channel>`); null for a
 * feature's channel (a bare id).
 */
export function chatSource(channel: string): string | null {
  if (channel === "") return "web";
  const i = channel.indexOf(":");
  const head = channel.slice(0, i);
  return i >= 0 && ["web", "vscode", "telegram", "discord"].includes(head) ? head : null;
}

interface Link {
  chat: string;
  editor: boolean;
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
      const d = JSON.parse(readFileSync(file, "utf-8"));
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
      .prepare("SELECT COUNT(*), COALESCE(MAX(id), 0) FROM events WHERE feature_id = ?")
      .get(feature_id) as Record<string, number>;
    const [count, last] = Object.values(row);
    return [Number(count), Number(last)];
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

/** How a /search answer (a note) starts: never a hit itself, or the next search finds it first. */
export const SEARCH = "/search ";

/** A lobby chat in the sidebar: its first human line, when it last moved, what its runs cost. */
export interface Chat {
  id: string;
  title: string;
  updated: number;
  cost_usd: number;
  source: string | null;
}

/** A /search hit: the line's channel and place, and a snippet of its text. */
export interface Hit {
  channel: string;
  id: number;
  type: string | null;
  role: string | null;
  kind: string | null;
  text: string;
  at: number | null;
}

/** What humans saw per channel (traces, asks, notes). Never replayed into state. */
export class UiLog {
  private db: DatabaseSync;

  constructor(file = ":memory:") {
    this.db = new DatabaseSync(file);
    this.db.exec(
      "CREATE TABLE IF NOT EXISTS log (" +
        " id INTEGER PRIMARY KEY, feature_id TEXT NOT NULL, msg TEXT NOT NULL)",
    );
    this.db.exec("CREATE INDEX IF NOT EXISTS log_feature ON log(feature_id, id)");
  }

  append(feature_id: string, msg: Json): number {
    const r = this.db
      .prepare("INSERT INTO log(feature_id, msg) VALUES (?, ?)")
      .run(feature_id, pyDumps(msg));
    return Number(r.lastInsertRowid || 0);
  }

  load(feature_id: string): Json[] {
    const rows = this.db
      .prepare("SELECT id, msg FROM log WHERE feature_id = ? ORDER BY id")
      .all(feature_id) as { id: number; msg: string }[];
    return rows.map((r) => ({ ...JSON.parse(r.msg), id: Number(r.id) }));
  }

  /**
   * The words of the channel's last `limit` human messages, oldest first: what a
   * `said` fact may quote (notes and agent lines are not the human's words).
   */
  said(channel: string, limit = 200): string {
    const rows = this.db
      .prepare("SELECT msg FROM log WHERE feature_id = ? ORDER BY id DESC")
      .all(channel) as { msg: string }[];
    const texts: string[] = [];
    for (const { msg } of rows) {
      const m = JSON.parse(msg);
      if (m.type === "human") {
        texts.push(m.text ?? "");
        if (texts.length === limit) break;
      }
    }
    return texts.reverse().join("\n");
  }

  clear(feature_id: string): void {
    this.db.prepare("DELETE FROM log WHERE feature_id = ?").run(feature_id);
  }

  /**
   * Lobby chats (channel "" or with a ':' - features are bare hex), newest first:
   * title = first human line, updated = the `at` of its last line that has one (human
   * lines, inbox notes), cost = its results.
   * ponytail: scans every chat row; index a chats table when logs get big.
   */
  chats(): Chat[] {
    const out = new Map<string, Chat>();
    const rows = this.db
      .prepare(
        "SELECT feature_id, msg FROM log WHERE feature_id = '' OR feature_id LIKE '%:%' ORDER BY id",
      )
      .all() as { feature_id: string; msg: string }[];
    for (const { feature_id: chat, msg } of rows) {
      const m = JSON.parse(msg);
      let c = out.get(chat);
      if (c === undefined) {
        c = { id: chat, title: "", updated: 0, cost_usd: 0.0, source: chatSource(chat) };
        out.set(chat, c);
      }
      if (Object.hasOwn(m, "at")) c.updated = m.at;
      if (m.type === "human") {
        c.title = c.title || (m.text ?? "").slice(0, 120);
      } else if (m.kind === "result" && m.role !== "router") {
        const cost: Partial<RunCost> = m.input ?? {};
        c.cost_usd += cost.cost_usd ?? 0.0;
      }
    }
    return [...out.values()].sort((a, b) => b.updated - a.updated);
  }

  /**
   * Lines whose `text` holds `text` (any case, any script), newest first, at most
   * `limit`; each hit carries a snippet of ~160 characters around the first match.
   * Streaming deltas, quota lines and /search answers are not content.
   * ponytail: scans rows newest-first until `limit`; SQLite FTS5 when logs get big.
   */
  search(text: string, limit = 30): Hit[] {
    if (text === "") return [];
    const find = new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu"); // Unicode case folding
    const out: Hit[] = [];
    const rows = this.db
      .prepare("SELECT id, feature_id, msg FROM log ORDER BY id DESC")
      .iterate() as Iterable<{ id: number; feature_id: string; msg: string }>;
    for (const row of rows) {
      const m = JSON.parse(row.msg);
      const body = m.text;
      if (typeof body !== "string" || m.kind === "rate_limit" || m.kind === "delta") continue;
      if (m.type === "notify" && body.startsWith(SEARCH)) continue;
      const hit = find.exec(body);
      if (hit === null) continue;
      const start = Math.max(0, hit.index - 40);
      const snippet =
        (start ? "…" : "") +
        body.slice(start, start + 160) +
        (start + 160 < body.length ? "…" : "");
      out.push({
        channel: row.feature_id,
        id: Number(row.id),
        type: m.type ?? null,
        role: m.role ?? null,
        kind: m.kind ?? null,
        text: snippet,
        at: m.at ?? null,
      });
      if (out.length === limit) break;
    }
    return out;
  }
}
