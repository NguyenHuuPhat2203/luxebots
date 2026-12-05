/**
 * SessionStore = Repository mapping (channel, who) → provider session id. A channel is a
 * feature's id or a lobby chat's; `who` names the conversation kept in it: a role
 * (`software-engineer` is a feature's coder and a chat's developer), or `department:<name>`
 * for a custom department and the inbox's desk.
 *
 * Lets an agent resume its own conversation the next time it runs in the same channel.
 */
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { readJson } from "../std/compat.ts";

export abstract class SessionStore {
  abstract get(channel: string, who: string): string | null;

  abstract set(channel: string, who: string, session_id: string): void;

  /** Forget the session: `who` starts a fresh conversation next turn. */
  abstract clear(channel: string, who: string): void;

  /** Every key the store holds (`key`). */
  protected abstract keys(): string[];

  /** Who has an open session on this channel. */
  open(channel: string): string[] {
    const head = SessionStore.key(channel, "");
    return this.keys()
      .filter((k) => k.startsWith(head))
      .map((k) => k.slice(head.length))
      .filter((who) => this.get(channel, who));
  }

  clearAll(channel: string): string[] {
    const open = this.open(channel);
    for (const who of open) this.clear(channel, who);
    return open;
  }

  protected static key(channel: string, who: string): string {
    return `${channel}:${who}`;
  }
}

export class InMemorySessionStore extends SessionStore {
  private readonly data = new Map<string, string>();

  get(channel: string, who: string): string | null {
    return this.data.get(SessionStore.key(channel, who)) ?? null;
  }

  set(channel: string, who: string, session_id: string): void {
    this.data.set(SessionStore.key(channel, who), session_id);
  }

  clear(channel: string, who: string): void {
    this.data.delete(SessionStore.key(channel, who));
  }

  protected keys(): string[] {
    return [...this.data.keys()];
  }
}

/**
 * A key as the file holds it, read as today's. A build from before sessions had names kept a
 * department's (and the desk's) conversation on a channel of its own, `department:<name>[:<chat>]`,
 * under the tech-lead's role: it is the chat's `department:<name>`.
 */
export function currentKey(key: string): string {
  const m = /^department:([^:]+)(?::(.*))?:tech-lead$/s.exec(key);
  return m === null ? key : `${m[2] ?? ""}:department:${m[1]}`;
}

/** Whether `id` is a Claude Code session: another provider's carries its prefix (`openai:`, `google:`). */
export function isClaudeSession(id: string): boolean {
  return !id.includes(":");
}

/**
 * Single JSON file; survives host restarts.
 *
 * ponytail: whole-file rewrite per set, no locking. Move to SQLite when several
 * orchestrator processes write concurrently or features exceed a few thousand.
 */
export class JsonSessionStore extends SessionStore {
  private readonly path: string;

  constructor(file: string) {
    super();
    this.path = file;
  }

  get(channel: string, who: string): string | null {
    return this.load().get(SessionStore.key(channel, who)) ?? null;
  }

  set(channel: string, who: string, session_id: string): void {
    const data = this.load();
    data.set(SessionStore.key(channel, who), session_id);
    this.save(data);
  }

  clear(channel: string, who: string): void {
    const data = this.load();
    data.delete(SessionStore.key(channel, who));
    this.save(data);
  }

  protected keys(): string[] {
    return [...this.load().keys()];
  }

  private save(data: Map<string, string>): void {
    mkdirSync(path.dirname(this.path), { recursive: true });
    writeFileSync(this.path, JSON.stringify(Object.fromEntries(data), null, 2), "utf8");
  }

  private load(): Map<string, string> {
    const held = readJson<Record<string, string>>(this.path, {});
    return new Map(Object.entries(held).map(([k, id]) => [currentKey(k), id]));
  }
}
