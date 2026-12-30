import { readJson, writeJson } from "../std/compat.ts";
import { fileStamp, isJsonObject } from "../std/stored_files.ts";

export abstract class SessionStore {
  abstract get(channel: string, role: string): string | null;

  abstract set(channel: string, role: string, sessionId: string): void;

  abstract clear(channel: string, role: string): void;

  protected abstract entries(): ReadonlyMap<string, string>;

  snapshot(): (channel: string, role: string) => string | null {
    const entries: ReadonlyMap<string, string> = this.entries();
    return (channel: string, role: string): string | null =>
      entries.get(SessionStore.key(channel, role)) ?? null;
  }

  openRoles(channel: string): string[] {
    return SessionStore.opened(this.entries(), channel);
  }

  clearAll(channel: string): string[] {
    const open: string[] = this.openRoles(channel);
    for (const role of open) this.clear(channel, role);
    return open;
  }

  protected static opened(entries: ReadonlyMap<string, string>, channel: string): string[] {
    const head: string = SessionStore.key(channel, "");
    return [...entries]
      .filter(([key, sessionId]) => key.startsWith(head) && sessionId)
      .map(([key]) => key.slice(head.length));
  }

  protected static key(channel: string, role: string): string {
    return `${channel}:${role}`;
  }
}

export class InMemorySessionStore extends SessionStore {
  private readonly sessions: Map<string, string> = new Map();

  get(channel: string, role: string): string | null {
    return this.sessions.get(SessionStore.key(channel, role)) ?? null;
  }

  set(channel: string, role: string, sessionId: string): void {
    this.sessions.set(SessionStore.key(channel, role), sessionId);
  }

  clear(channel: string, role: string): void {
    this.sessions.delete(SessionStore.key(channel, role));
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

function readSessions(file: string): Map<string, string> {
  const held: unknown = readJson<unknown>(file, {});
  const sessions: Map<string, string> = new Map();
  if (!isJsonObject(held)) return sessions;
  for (const [key, sessionId] of Object.entries(held)) {
    if (typeof sessionId === "string") sessions.set(migratedSessionKey(key), sessionId);
  }
  return sessions;
}

interface CachedSessions {
  readonly stamp: string | null;
  readonly sessions: Map<string, string>;
}

export class JsonSessionStore extends SessionStore {
  private readonly file: string;
  private cached: CachedSessions | null = null;

  constructor(file: string) {
    super();
    this.file = file;
  }

  get(channel: string, role: string): string | null {
    return this.load().get(SessionStore.key(channel, role)) ?? null;
  }

  set(channel: string, role: string, sessionId: string): void {
    const sessions: Map<string, string> = this.load();
    sessions.set(SessionStore.key(channel, role), sessionId);
    this.save(sessions);
  }

  clear(channel: string, role: string): void {
    const sessions: Map<string, string> = this.load();
    sessions.delete(SessionStore.key(channel, role));
    this.save(sessions);
  }

  override clearAll(channel: string): string[] {
    const sessions: Map<string, string> = this.load();
    const open: string[] = SessionStore.opened(sessions, channel);
    for (const role of open) sessions.delete(SessionStore.key(channel, role));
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
    const stamp: string | null = fileStamp(this.file);
    if (this.cached?.stamp !== stamp) this.cached = { stamp, sessions: readSessions(this.file) };
    return this.cached.sessions;
  }
}
