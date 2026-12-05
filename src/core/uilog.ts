/**
 * What humans saw: per channel (a chat or a feature), the traces, asks and notes of the
 * UI log, which `/search` and the Chats pane read. Never replayed into state.
 */
import { DatabaseSync } from "node:sqlite";
import { type Json, pyDumps, unixNow } from "../std/compat.ts";
import { Role } from "./domain.ts";
import { gateKey } from "./flow.ts";
import type { ChannelMsg, Chat, Hit, SlipMsg } from "./wire.ts";

/**
 * Where a lobby chat lives: "web" (`""`, `web:<hex>`), "vscode" (`vscode:<hex>`), "tui" (`tui:<hex>`,
 * `luxebots chat`) or a chat app in `apps` (`<app>:<chat>`, such as `telegram:<chat>[-<topic>]`);
 * null for a feature's channel (a bare id).
 */
export function chatSource(channel: string, apps: Iterable<string>): string | null {
  if (channel === "") return "web";
  const i = channel.indexOf(":");
  const head = channel.slice(0, i);
  return i >= 0 && ["web", "vscode", "tui", ...apps].includes(head) ? head : null;
}

/** What a forked chat's title starts with: the original's title follows. */
const FORK = "fork: ";

/** How a /search answer (a note) starts: never a hit itself, or the next search finds it first. */
export const SEARCH = "/search ";

/** A message as the log holds it: a build from before `channel` had that name wrote it as `feature_id`. */
type Stored = ChannelMsg & { feature_id?: string };

/**
 * A log row's message: what `Channels.push` wrote, given the row's `id` when it is known.
 * An `ask` logged before slips had kinds is a gate's (`kind` missing); a gate's `key` is built
 * from its gate and task, and a chat's slip has no gate, so a row from before keys named their
 * kind reads like a new one.
 */
function row(msg: string, id?: number): ChannelMsg {
  const m = JSON.parse(msg) as Stored; // the one cast: the log only holds what `push` wrote
  if (m.feature_id !== undefined) {
    m.channel = m.feature_id;
    delete m.feature_id;
  }
  if (m.type === "ask") {
    m.kind ??= "gate";
    if (m.kind === "gate") m.key = gateKey(m.gate, m.task_id ?? null);
    else m.gate = null;
  }
  return id === undefined ? m : { ...m, id };
}

/**
 * What humans saw per channel (traces, asks, notes). Never replayed into state. The table's
 * column is still called `feature_id`, the channel's first name: an older build goes on reading the file.
 */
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

  append(channel: string, msg: Json): number {
    const r = this.db
      .prepare("INSERT INTO log(feature_id, msg) VALUES (?, ?)")
      .run(channel, pyDumps(msg));
    return Number(r.lastInsertRowid || 0);
  }

  load(channel: string): ChannelMsg[] {
    const rows = this.db
      .prepare("SELECT id, msg FROM log WHERE feature_id = ? ORDER BY id")
      .all(channel) as { id: number; msg: string }[];
    return rows.map((r) => row(r.msg, Number(r.id)));
  }

  /** The message of `channel` at log row `id`, or null. */
  at(channel: string, id: number): ChannelMsg | null {
    const r = this.db
      .prepare("SELECT msg FROM log WHERE feature_id = ? AND id = ?")
      .get(channel, id) as { msg: string } | undefined;
    return r === undefined ? null : row(r.msg, id);
  }

  /** The slip `key` of the channel as it was last put to a human, or null: what a card shows. */
  lastSlip(channel: string, key: string): SlipMsg | null {
    const rows = this.db
      .prepare("SELECT id, msg FROM log WHERE feature_id = ? ORDER BY id DESC")
      .iterate(channel) as Iterable<{ id: number; msg: string }>;
    for (const r of rows) {
      const m = row(r.msg, Number(r.id));
      if (m.type === "ask" && m.key === key) return m;
    }
    return null;
  }

  /**
   * The words of the channel's last `limit` messages its owner typed, oldest first: what a
   * `said` fact may quote, and the addresses a page may be opened at. Notes and agent lines
   * are not the human's words, and a line someone else typed (`seat`: a chat app's member or
   * guest) is not the owner's.
   */
  said(channel: string, limit = 200): string {
    const rows = this.db
      .prepare("SELECT msg FROM log WHERE feature_id = ? ORDER BY id DESC")
      .all(channel) as { msg: string }[];
    const texts: string[] = [];
    for (const { msg } of rows) {
      const m = row(msg);
      if (m.type === "human" && m.seat === undefined) {
        texts.push(m.text ?? "");
        if (texts.length === limit) break;
      }
    }
    return texts.reverse().join("\n");
  }

  /**
   * What the human and the chat's developer last said, oldest first, `limit` lines: a side question
   * that has no session of the developer's to ask reads it. Tool calls and notes are left out.
   */
  recent(channel: string, limit = 20): string {
    const rows = this.db
      .prepare("SELECT msg FROM log WHERE feature_id = ? ORDER BY id DESC")
      .all(channel) as { msg: string }[];
    const lines: string[] = [];
    for (const { msg } of rows) {
      const m = row(msg);
      if (m.type === "human") lines.push(`Human: ${m.text ?? ""}`);
      else if (m.type === "trace" && m.kind === "text" && m.role === Role.SOFTWARE_ENGINEER) {
        if (!m.input?.thinking) lines.push(`Developer: ${m.text}`);
      }
      if (lines.length === limit) break;
    }
    return lines.reverse().join("\n\n");
  }

  clear(channel: string): void {
    this.db.prepare("DELETE FROM log WHERE feature_id = ?").run(channel);
  }

  /**
   * The chat `to` as a fork of `from` before its log row `before`: a first line that says so (its
   * `title` is the original's, marked), then a copy of every earlier line but the slips (a card
   * waits in the chat it was put to). Returns the copied lines. `from` is not changed.
   * ponytail: the copied results keep their cost, so the Chats pane's cost of a fork counts what
   * it inherited; a flag on the copy when that matters.
   */
  fork(from: string, to: string, before: number): ChannelMsg[] {
    const rows = this.load(from);
    const first = rows.find((m) => m.type === "fork" || m.type === "human");
    const was = first?.type === "fork" ? first.title : first?.type === "human" ? first.text : "";
    const kept = rows.filter((m) => (m.id ?? 0) < before && m.type !== "ask" && m.type !== "fork");
    const title = was.startsWith(FORK) ? was : `${FORK}${was}`.slice(0, 120);
    this.append(to, { type: "fork", channel: to, from, title, at: unixNow() });
    for (const { id: _row, ...m } of kept) this.append(to, { ...m, channel: to });
    return kept;
  }

  /**
   * Lobby chats (channel "" or with a ':' - features are bare hex), newest first:
   * title = first human line, updated = the `at` of its last line that has one (human
   * lines, inbox notes), cost = its results.
   * ponytail: scans every chat row; index a chats table when logs get big.
   */
  chats(apps: Iterable<string>): Chat[] {
    const names = [...apps];
    const out = new Map<string, Chat>();
    const rows = this.db
      .prepare(
        "SELECT feature_id, msg FROM log WHERE feature_id = '' OR feature_id LIKE '%:%' ORDER BY id",
      )
      .all() as { feature_id: string; msg: string }[];
    const pics = new Map<string, number>(); // the images of a chat's first human line, for a chat with no words
    for (const { feature_id: chat, msg } of rows) {
      const m = row(msg);
      let c = out.get(chat);
      if (c === undefined) {
        c = {
          id: chat,
          title: "",
          updated: 0,
          cost_usd: 0.0,
          source: chatSource(chat, names),
          running: false, // the route fills it from the lobby
        };
        out.set(chat, c);
      }
      if ("at" in m && m.at !== undefined) c.updated = Math.max(c.updated, m.at); // a fork's copied lines are older than its first
      if (m.type === "fork") c.title = m.title;
      else if (m.type === "human") {
        c.title = c.title || (m.text ?? "").slice(0, 120);
        if (m.images && !pics.has(chat)) pics.set(chat, m.images);
      } else if (m.type === "trace" && m.kind === "result" && m.role !== "router") {
        c.cost_usd += m.input?.cost_usd ?? 0.0;
      }
    }
    for (const [chat, n] of pics) {
      const c = out.get(chat);
      if (c && c.title === "") c.title = `${n} ${n === 1 ? "image" : "images"}`;
    }
    return [...out.values()].sort((a, b) => b.updated - a.updated);
  }

  /**
   * Lines whose `text` holds `text` (any case, any script), newest first, at most
   * `limit`; each hit carries a snippet of ~160 characters around the first match.
   * Streaming deltas, the model's thinking, quota lines and /search answers are not content.
   * ponytail: scans rows newest-first until `limit`; SQLite FTS5 when logs get big.
   */
  search(text: string, limit = 30): Hit[] {
    if (text === "") return [];
    const find = new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu"); // Unicode case folding
    const out: Hit[] = [];
    const rows = this.db
      .prepare("SELECT id, feature_id, msg FROM log ORDER BY id DESC")
      .iterate() as Iterable<{ id: number; feature_id: string; msg: string }>;
    for (const r of rows) {
      const m = row(r.msg);
      if (
        !("text" in m) ||
        (m.type === "trace" &&
          (m.kind === "rate_limit" || m.kind === "delta" || m.input?.thinking === true))
      ) {
        continue;
      }
      const body = m.text;
      if (typeof body !== "string") continue; // a line an older log or another tool wrote
      if (m.type === "notify" && body.startsWith(SEARCH)) continue;
      const hit = find.exec(body);
      if (hit === null) continue;
      const start = Math.max(0, hit.index - 40);
      const snippet =
        (start ? "…" : "") +
        body.slice(start, start + 160) +
        (start + 160 < body.length ? "…" : "");
      out.push({
        channel: r.feature_id,
        id: Number(r.id),
        type: m.type ?? null,
        role: m.type === "trace" ? m.role : null,
        kind: m.type === "trace" ? m.kind : null,
        text: snippet,
        at: "at" in m ? (m.at ?? null) : null,
      });
      if (out.length === limit) break;
    }
    return out;
  }
}
