/**
 * Who may use a company server (`luxebots serve`): one personal key per person, issued by
 * the admin (`luxebots user add <name>`), shown once and kept only as a SHA-256 hash. The key
 * is random (256 bits), so a plain hash is enough: there is no password to guess.
 */
import { randomBytes, timingSafeEqual } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";
import { byCodePoint, sha256Hex, ValueError } from "../std/compat.ts";

const NAME = /^[a-z0-9][a-z0-9._-]{0,31}$/; // also a folder name: <home>/users/<name>

export interface User {
  readonly name: string;
  readonly admin: boolean;
}

export const LOCAL: User = { name: "", admin: true }; // the one person at a personal install: no key, every command

type Data = Record<string, { hash: string; admin: boolean }>;

export class Users {
  private readonly path: string;

  constructor(file: string) {
    this.path = file;
  }

  // ponytail: read on every request, so `user add/remove` needs no restart; cache on
  // mtime if it ever shows up in a profile.
  private load(): Data {
    return existsSync(this.path) ? JSON.parse(readFileSync(this.path, "utf-8")) : {};
  }

  private save(data: Data): void {
    mkdirSync(path.dirname(this.path), { recursive: true });
    const tmp = `${this.path}.tmp`;
    writeFileSync(tmp, JSON.stringify(data, null, 1), "utf-8");
    renameSync(tmp, this.path); // a crash mid-write never leaves half a file
  }

  /**
   * A new key for `name` (an existing name gets a fresh one: the old key stops
   * working). Returns the key: the only time it exists in the clear.
   */
  add(name: string, admin = false): string {
    if (!NAME.test(name)) {
      throw new ValueError("name: lowercase letters, digits, . _ - (max 32, no leading symbol)");
    }
    const key = `hc_${randomBytes(32).toString("base64url")}`;
    this.save({ ...this.load(), [name]: { hash: sha256Hex(key), admin } });
    return key;
  }

  remove(name: string): boolean {
    const data = this.load();
    const found = Object.hasOwn(data, name);
    delete data[name];
    this.save(data);
    return found;
  }

  who(key: string): User | null {
    const h = Buffer.from(sha256Hex(key));
    for (const [name, u] of Object.entries(this.load())) {
      const stored = Buffer.from(u.hash);
      if (stored.length === h.length && timingSafeEqual(stored, h)) {
        return { name, admin: Boolean(u.admin) };
      }
    }
    return null;
  }

  all(): User[] {
    return Object.entries(this.load())
      .sort(([a], [b]) => byCodePoint(a, b))
      .map(([name, u]) => ({ name, admin: Boolean(u.admin) }));
  }
}
