import { DatabaseSync, type StatementSync } from "node:sqlite";
import { unixNow } from "../std/dates.ts";
import type { Json } from "../std/values.ts";
import { Role } from "./domain.ts";
import { gateKey } from "./flow.ts";
import type { ChannelMessage, ChatListing, SearchHit, SlipMessage } from "./wire.ts";

export function chatSource(channel: string, apps: Iterable<string>): string | null {
  if (channel === "") return "web";
  const separator = channel.indexOf(":");
  const source = channel.slice(0, separator);
  return separator >= 0 && ["web", "vscode", "tui", ...apps].includes(source) ? source : null;
}

const FORK_TITLE_PREFIX: string = "fork: ";

export const SEARCH: string = "/search ";

const TITLE_LENGTH: number = 120;
const DEFAULT_SAID_LIMIT: number = 200;
const DEFAULT_RECENT_LIMIT: number = 20;
const DEFAULT_SEARCH_LIMIT: number = 30;
const DEFAULT_FIND_LIMIT: number = 10;
const SEARCH_SNIPPET_LENGTH: number = 160;
const FIND_SNIPPET_LENGTH: number = 200;
const SNIPPET_LEAD_LENGTH: number = 40;
const BUSY_TIMEOUT_MS: number = 5000;

const LOBBY_CHANNELS: string = "(feature_id = '' OR feature_id LIKE '%:%')";

interface MessageRow {
  readonly id: number;
  readonly msg: string;
}

interface ChannelRow extends MessageRow {
  readonly channel: string;
}

function parseMessage(json: string, id?: number): ChannelMessage {
  const message = JSON.parse(json) as ChannelMessage;
  if (message.type === "ask") {
    message.kind ??= "gate";
    if (message.kind === "gate") message.key = gateKey(message.gate, message.taskId ?? null);
    else message.gate = null;
  }
  if (id !== undefined) message.id = id;
  return message;
}

function searchableText(message: ChannelMessage): string | null {
  if (!("text" in message)) return null;
  if (
    message.type === "trace" &&
    (message.kind === "rate_limit" || message.kind === "delta" || message.input?.thinking === true)
  ) {
    return null;
  }
  const text: unknown = message.text;
  if (typeof text !== "string") return null;
  return message.type === "notify" && text.startsWith(SEARCH) ? null : text;
}

interface SnippetWindow {
  readonly matchIndex: number;
  readonly length: number;
}

function snippet(text: string, { matchIndex, length }: SnippetWindow): string {
  const start = Math.max(0, matchIndex - SNIPPET_LEAD_LENGTH);
  const lead = start ? "…" : "";
  const tail = start + length < text.length ? "…" : "";
  return lead + text.slice(start, start + length) + tail;
}

function titleOf(message: ChannelMessage): string | null {
  if (message.type === "fork") return message.title;
  if (message.type === "human") return (message.text ?? "").slice(0, TITLE_LENGTH);
  return null;
}

function forkTitle(lines: readonly ChannelMessage[]): string {
  const first = lines.find((line) => line.type === "fork" || line.type === "human");
  let original = "";
  if (first?.type === "fork") original = first.title;
  else if (first?.type === "human") original = first.text;
  if (original.startsWith(FORK_TITLE_PREFIX)) return original;
  return `${FORK_TITLE_PREFIX}${original}`.slice(0, TITLE_LENGTH);
}

interface ChatSummary {
  title: string;
  attachment: string;
  updatedAt: number;
  costUsd: number;
}

function attachmentOf(message: ChannelMessage): string {
  if (message.type !== "human") return "";
  const pdf = message.pdfs?.[0];
  if (pdf !== undefined) return pdf;
  if (!message.images) return "";
  return `${message.images} image${message.images === 1 ? "" : "s"}`;
}

function costOf(message: ChannelMessage): number {
  if (message.type !== "trace" || message.kind !== "result" || message.role === Role.ROUTER) {
    return 0;
  }
  return message.input?.costUsd ?? 0;
}

function summarise(
  summaries: Map<string, ChatSummary>,
  chat: string,
  message: ChannelMessage,
): void {
  if ((chat !== "" && !chat.includes(":")) || message.type === "project") return;
  let summary = summaries.get(chat);
  if (summary === undefined) {
    summary = { title: "", attachment: "", updatedAt: 0, costUsd: 0 };
    summaries.set(chat, summary);
  }
  if ("at" in message && message.at !== undefined) {
    summary.updatedAt = Math.max(summary.updatedAt, message.at);
  }
  if (message.type === "fork") summary.title = message.title;
  else if (message.type === "human") summary.title ||= titleOf(message) ?? "";
  summary.attachment ||= attachmentOf(message);
  summary.costUsd += costOf(message);
}

export interface ChatHit {
  chat: string;
  title: string;
  type: "human" | "trace" | "notify";
  role: string | null;
  sentAt: number | null;
  text: string;
}

interface FindOptions {
  readonly since?: number;
  readonly until?: number;
  readonly except?: string;
  readonly limit?: number;
}

type TimeRange = Pick<FindOptions, "since" | "until">;

function isWithin(time: number | undefined, { since, until }: TimeRange): boolean {
  if (since === undefined && until === undefined) return true;
  if (time === undefined) return false;
  return time >= (since ?? time) && time <= (until ?? time);
}

function isConversation(message: ChannelMessage): boolean {
  if (message.type === "human") return message.seat === undefined;
  if (message.type === "trace") return message.kind === "text";
  return message.type === "notify";
}

type FoundLine = Omit<ChatHit, "chat" | "title">;

function matchedLine(
  message: ChannelMessage,
  words: readonly string[],
  range: TimeRange,
): FoundLine | null {
  const text = isConversation(message) ? searchableText(message) : null;
  if (text === null) return null;
  const time = "at" in message ? message.at : undefined;
  if (!isWithin(time, range)) return null;
  const lowered = text.toLowerCase();
  if (!words.every((word) => lowered.includes(word))) return null;
  return {
    type: message.type as ChatHit["type"],
    role: message.type === "trace" ? message.role : null,
    sentAt: time ?? null,
    text: snippet(text, {
      matchIndex: lowered.indexOf(words[0] ?? ""),
      length: FIND_SNIPPET_LENGTH,
    }),
  };
}

function searchHit(row: ChannelRow, pattern: RegExp): SearchHit | null {
  const message = parseMessage(row.msg);
  const text = searchableText(message);
  const match = text === null ? null : pattern.exec(text);
  if (text === null || match === null) return null;
  const trace = message.type === "trace" ? message : null;
  return {
    channel: row.channel,
    id: row.id,
    type: message.type ?? null,
    role: trace?.role ?? null,
    kind: trace?.kind ?? null,
    text: snippet(text, { matchIndex: match.index, length: SEARCH_SNIPPET_LENGTH }),
    at: "at" in message ? (message.at ?? null) : null,
  };
}

export class UiLog {
  private readonly database: DatabaseSync;
  private readonly insertLine: StatementSync;
  private readonly newestFirst: StatementSync;
  private readonly oldestFirst: StatementSync;
  private summaries: Map<string, ChatSummary> | null = null;

  constructor(file: string = ":memory:") {
    this.database = new DatabaseSync(file, { timeout: BUSY_TIMEOUT_MS });
    this.database.exec(
      "PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA secure_delete = ON",
    );
    this.database.exec(
      "CREATE TABLE IF NOT EXISTS log (" +
        " id INTEGER PRIMARY KEY, feature_id TEXT NOT NULL, msg TEXT NOT NULL)",
    );
    this.database.exec("CREATE INDEX IF NOT EXISTS log_feature ON log(feature_id, id)");
    this.insertLine = this.database.prepare("INSERT INTO log(feature_id, msg) VALUES (?, ?)");
    this.oldestFirst = this.database.prepare(
      "SELECT id, msg FROM log WHERE feature_id = ? ORDER BY id",
    );
    this.newestFirst = this.database.prepare(
      "SELECT id, msg FROM log WHERE feature_id = ? ORDER BY id DESC",
    );
  }

  append(channel: string, message: Json, json: string = JSON.stringify(message)): number {
    const inserted = this.insertLine.run(channel, json);
    if (this.summaries !== null)
      summarise(this.summaries, channel, message as unknown as ChannelMessage);
    return Number(inserted.lastInsertRowid || 0);
  }

  load(channel: string): ChannelMessage[] {
    const rows = this.oldestFirst.all(channel) as unknown as MessageRow[];
    return rows.map((row) => parseMessage(row.msg, row.id));
  }

  messageAt(channel: string, id: number): ChannelMessage | null {
    const row = this.database
      .prepare("SELECT msg FROM log WHERE feature_id = ? AND id = ?")
      .get(channel, id) as { msg: string } | undefined;
    return row === undefined ? null : parseMessage(row.msg, id);
  }

  lastSlip(channel: string, key: string): SlipMessage | null {
    for (const message of this.latestFirst(channel)) {
      if (message.type === "ask" && message.key === key) return message;
    }
    return null;
  }

  said(channel: string, limit: number = DEFAULT_SAID_LIMIT): string {
    const texts: string[] = [];
    for (const message of this.latestFirst(channel)) {
      if (message.type !== "human" || message.seat !== undefined) continue;
      texts.push(message.text ?? "");
      if (texts.length === limit) break;
    }
    return texts.reverse().join("\n");
  }

  recent(channel: string, limit: number = DEFAULT_RECENT_LIMIT): string {
    const lines: string[] = [];
    for (const message of this.latestFirst(channel)) {
      if (message.type === "human") lines.push(`Human: ${message.text ?? ""}`);
      else if (
        message.type === "trace" &&
        message.kind === "text" &&
        message.role === Role.SOFTWARE_ENGINEER &&
        !message.input?.thinking
      ) {
        lines.push(`Developer: ${message.text}`);
      }
      if (lines.length === limit) break;
    }
    return lines.reverse().join("\n\n");
  }

  clear(channel: string): void {
    this.database.prepare("DELETE FROM log WHERE feature_id = ?").run(channel);
    this.summaries?.delete(channel);
  }

  fork(from: string, fork: string, before: number): ChannelMessage[] {
    const lines = this.load(from);
    const kept = lines.filter(
      (line) => (line.id ?? 0) < before && line.type !== "ask" && line.type !== "fork",
    );
    const title = forkTitle(lines);
    this.inTransaction(() => {
      this.append(fork, { type: "fork", channel: fork, from, title, at: unixNow() });
      for (const { id: _sourceRow, ...line } of kept) this.append(fork, { ...line, channel: fork });
    });
    return kept;
  }

  chats(apps: Iterable<string>): ChatListing[] {
    const names = [...apps];
    this.summaries ??= this.summariseAll();
    return [...this.summaries]
      .map(([chat, summary]) => ({
        id: chat,
        title: summary.title || summary.attachment,
        updatedAt: summary.updatedAt,
        costUsd: summary.costUsd,
        source: chatSource(chat, names),
        running: false,
      }))
      .sort((first, second) => second.updatedAt - first.updatedAt);
  }

  search(text: string, limit: number = DEFAULT_SEARCH_LIMIT): SearchHit[] {
    if (text === "") return [];
    const pattern = new RegExp(text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "iu");
    const hits: SearchHit[] = [];
    const rows = this.database
      .prepare("SELECT id, feature_id AS channel, msg FROM log ORDER BY id DESC")
      .iterate() as unknown as Iterable<ChannelRow>;
    for (const row of rows) {
      const hit = searchHit(row, pattern);
      if (hit === null) continue;
      hits.push(hit);
      if (hits.length === limit) break;
    }
    return hits;
  }

  find(words: readonly string[], options: FindOptions = {}): ChatHit[] {
    const { except, limit = DEFAULT_FIND_LIMIT } = options;
    const wanted = words.map((word) => word.toLowerCase()).filter((word) => word !== "");
    if (wanted.length === 0) return [];
    const hits: ChatHit[] = [];
    const titles = new Map<string, string>();
    const rows = this.database
      .prepare(
        `SELECT id, feature_id AS channel, msg FROM log WHERE ${LOBBY_CHANNELS} ORDER BY id DESC`,
      )
      .iterate() as unknown as Iterable<ChannelRow>;
    for (const { channel, msg } of rows) {
      if (channel === except) continue;
      const line = matchedLine(parseMessage(msg), wanted, options);
      if (line === null) continue;
      const title = titles.get(channel) ?? this.title(channel);
      titles.set(channel, title);
      hits.push({ chat: channel, title, ...line });
      if (hits.length === limit) break;
    }
    return hits;
  }

  title(channel: string): string {
    const rows = this.database
      .prepare("SELECT msg FROM log WHERE feature_id = ? ORDER BY id")
      .iterate(channel) as unknown as Iterable<{ msg: string }>;
    for (const { msg } of rows) {
      const title = titleOf(parseMessage(msg));
      if (title !== null) return title;
    }
    return "";
  }

  private *latestFirst(channel: string): Generator<ChannelMessage> {
    const rows = this.newestFirst.iterate(channel) as unknown as Iterable<MessageRow>;
    for (const row of rows) yield parseMessage(row.msg, row.id);
  }

  private summariseAll(): Map<string, ChatSummary> {
    const summaries = new Map<string, ChatSummary>();
    const rows = this.database
      .prepare(`SELECT id, feature_id AS channel, msg FROM log WHERE ${LOBBY_CHANNELS} ORDER BY id`)
      .iterate() as unknown as Iterable<ChannelRow>;
    for (const { channel, msg } of rows) summarise(summaries, channel, parseMessage(msg));
    return summaries;
  }

  private inTransaction(work: () => void): void {
    this.database.exec("BEGIN");
    try {
      work();
      this.database.exec("COMMIT");
    } catch (error) {
      this.database.exec("ROLLBACK");
      this.summaries = null;
      throw error;
    }
  }
}
