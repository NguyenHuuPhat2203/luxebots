/**
 * SessionStore = Repository mapping (feature_id, role) → provider session id.
 *
 * Lets an agent resume its own conversation on the next webhook for the same feature.
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { Role } from "./domain.ts";

export abstract class SessionStore {
  abstract get(feature_id: string, role: Role): string | null;

  abstract set(feature_id: string, role: Role, session_id: string): void;

  /** Forget the session: the role starts a fresh conversation next turn. */
  abstract clear(feature_id: string, role: Role): void;

  /** Roles with an open session on this channel. */
  roles(feature_id: string): Role[] {
    return Object.values(Role).filter((r) => {
      const id = this.get(feature_id, r);
      return id !== null && id !== "";
    });
  }

  clearAll(feature_id: string): Role[] {
    const roles = this.roles(feature_id);
    for (const r of roles) this.clear(feature_id, r);
    return roles;
  }

  protected static key(feature_id: string, role: Role): string {
    return `${feature_id}:${role}`;
  }
}

export class InMemorySessionStore extends SessionStore {
  private readonly data = new Map<string, string>();

  get(feature_id: string, role: Role): string | null {
    return this.data.get(SessionStore.key(feature_id, role)) ?? null;
  }

  set(feature_id: string, role: Role, session_id: string): void {
    this.data.set(SessionStore.key(feature_id, role), session_id);
  }

  clear(feature_id: string, role: Role): void {
    this.data.delete(SessionStore.key(feature_id, role));
  }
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

  get(feature_id: string, role: Role): string | null {
    return this.load().get(SessionStore.key(feature_id, role)) ?? null;
  }

  set(feature_id: string, role: Role, session_id: string): void {
    const data = this.load();
    data.set(SessionStore.key(feature_id, role), session_id);
    this.save(data);
  }

  clear(feature_id: string, role: Role): void {
    const data = this.load();
    data.delete(SessionStore.key(feature_id, role));
    this.save(data);
  }

  private save(data: Map<string, string>): void {
    mkdirSync(path.dirname(this.path), { recursive: true });
    writeFileSync(this.path, JSON.stringify(Object.fromEntries(data), null, 2), "utf8");
  }

  private load(): Map<string, string> {
    let text: string;
    try {
      text = readFileSync(this.path, "utf8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return new Map();
      throw e;
    }
    return new Map(Object.entries(JSON.parse(text) as Record<string, string>));
  }
}
