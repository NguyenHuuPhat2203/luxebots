import { statSync } from "node:fs";
import { readJson, writeJson } from "../std/compat.ts";

export abstract class SessionStore {
  abstract get(channel: string, who: string): string | null;

  abstract set(channel: string, who: string, sessionId: string): void;

  abstract clear(channel: string, who: string): void;

  protected abstract entries(): ReadonlyMap<string, string>;

  openRoles(channel: string): string[] {
    return SessionStore.opened(this.entries(), channel);
  }

  clearAll(channel: string): string[] {
    const open: string[] = this.openRoles(channel);
    for (const who of open) this.clear(channel, who);
    return open;
  }

  protected static opened(entries: ReadonlyMap<string, string>, channel: string): string[] {
    const head: string = SessionStore.key(channel, "");
    return [...entries]
      .filter(([key, sessionId]) => key.startsWith(head) && sessionId)
      .map(([key]) => key.slice(head.length));
  }

  protected static key(channel: string, who: string): string {
    return `${channel}:${who}`;
  }
}

export class InMemorySessionStore extends SessionStore {
  private readonly sessions: Map<string, string> = new Map();

  get(channel: string, who: string): string | null {
    return this.sessions.get(SessionStore.key(channel, who)) ?? null;
  }

  set(channel: string, who: string, sessionId: string): void {
    this.sessions.set(SessionStore.key(channel, who), sessionId);
  }

  clear(channel: string, who: string): void {
    this.sessions.delete(SessionStore.key(channel, who));
  }

  protected entries(): ReadonlyMap<string, string> {
    return this.sessions;
  }
}

export function migratedSessionKey(key: string): string {
  const legacy: RegExpExecArray | null = /^department:([^:]+)(?::(.*))?:tech-lead$/s.exec(key);
  return legacy === null ? key : `${legacy[2] ?? ""}:department:${legacy[1]}`;
}

export function isClaudeSession(id: string): boolean {
  return !id.includes(":");
}

function fileStamp(file: string): string {
  const stats: ReturnType<typeof statSync> = statSync(file, { throwIfNoEntry: false });
  return stats ? `${stats.mtimeMs}:${stats.size}` : "absent";
}

function readSessions(file: string): Map<string, string> {
  const held: unknown = readJson<unknown>(file, {});
  const sessions: Map<string, string> = new Map();
  if (typeof held !== "object" || held === null) return sessions;
  for (const [key, sessionId] of Object.entries(held)) {
    if (typeof sessionId === "string") sessions.set(migratedSessionKey(key), sessionId);
  }
  return sessions;
}

interface CachedSessions {
  readonly stamp: string;
  readonly sessions: Map<string, string>;
}

export class JsonSessionStore extends SessionStore {
  private readonly file: string;
  private cached: CachedSessions | null = null;

  constructor(file: string) {
    super();
    this.file = file;
  }

  get(channel: string, who: string): string | null {
    return this.load().get(SessionStore.key(channel, who)) ?? null;
  }

  set(channel: string, who: string, sessionId: string): void {
    const sessions: Map<string, string> = this.load();
    sessions.set(SessionStore.key(channel, who), sessionId);
    this.save(sessions);
  }

  clear(channel: string, who: string): void {
    const sessions: Map<string, string> = this.load();
    sessions.delete(SessionStore.key(channel, who));
    this.save(sessions);
  }

  override clearAll(channel: string): string[] {
    const sessions: Map<string, string> = this.load();
    const open: string[] = SessionStore.opened(sessions, channel);
    for (const who of open) sessions.delete(SessionStore.key(channel, who));
    if (open.length > 0) this.save(sessions);
    return open;
  }

  protected entries(): ReadonlyMap<string, string> {
    return this.load();
  }

  private save(sessions: Map<string, string>): void {
    this.cached = null;
    writeJson(this.file, Object.fromEntries(sessions));
    this.cached = { stamp: fileStamp(this.file), sessions };
  }

  private load(): Map<string, string> {
    const stamp: string = fileStamp(this.file);
    if (this.cached?.stamp !== stamp) this.cached = { stamp, sessions: readSessions(this.file) };
    return this.cached.sessions;
  }
}
