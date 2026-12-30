import { randomBytes } from "node:crypto";
import { statSync } from "node:fs";
import {
  compareCodePoints,
  InvalidValueError,
  readJson,
  sha256Hex,
  writeJson,
} from "../std/compat.ts";

const USER_NAME_PATTERN = /^[a-z0-9][a-z0-9._-]{0,31}$/;
const KEY_PREFIX = "hc_";
const KEY_BYTES = 32;

export interface User {
  readonly name: string;
  readonly admin: boolean;
}

export const LOCAL_USER: User = { name: "", admin: true };

interface StoredUser {
  readonly hash: string;
  readonly admin: boolean;
}

type UsersFile = Record<string, StoredUser>;

interface LoadedUsers {
  readonly stamp: string | null;
  readonly users: UsersFile;
  readonly byHash: ReadonlyMap<string, User>;
}

function fileStamp(file: string): string | null {
  const stats = statSync(file, { bigint: true, throwIfNoEntry: false });
  return stats === undefined ? null : `${stats.mtimeNs}:${stats.size}:${stats.ino}`;
}

function storedUsers(file: string): UsersFile {
  const parsed: unknown = readJson<unknown>(file, {});
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new InvalidValueError(`${file}: not an object of users`);
  }
  return Object.fromEntries(
    Object.entries(parsed).map(([name, entry]) => [name, storedUser(file, entry)]),
  );
}

function storedUser(file: string, entry: unknown): StoredUser {
  if (typeof entry !== "object" || entry === null || !("hash" in entry)) {
    throw new InvalidValueError(`${file}: a user without a hash`);
  }
  const { hash } = entry;
  if (typeof hash !== "string") {
    throw new InvalidValueError(`${file}: a user without a hash`);
  }
  return { hash, admin: "admin" in entry && Boolean(entry.admin) };
}

export class Users {
  private readonly path: string;
  private loaded: LoadedUsers | null = null;

  constructor(file: string) {
    this.path = file;
  }

  private load(): LoadedUsers {
    const stamp: string | null = fileStamp(this.path);
    if (this.loaded === null || this.loaded.stamp !== stamp) {
      const users: UsersFile = storedUsers(this.path);
      const byHash = new Map<string, User>(
        Object.entries(users).map(([name, { hash, admin }]) => [hash, { name, admin }]),
      );
      this.loaded = { stamp, users, byHash };
    }
    return this.loaded;
  }

  private save(users: UsersFile): void {
    writeJson(this.path, users);
    this.loaded = null;
  }

  add(name: string, admin = false): string {
    if (!USER_NAME_PATTERN.test(name)) {
      throw new InvalidValueError(
        "name: lowercase letters, digits, . _ - (max 32, no leading symbol)",
      );
    }
    const key = `${KEY_PREFIX}${randomBytes(KEY_BYTES).toString("base64url")}`;
    this.save({ ...this.load().users, [name]: { hash: sha256Hex(key), admin } });
    return key;
  }

  remove(name: string): boolean {
    const users: UsersFile = { ...this.load().users };
    const isKnown: boolean = Object.hasOwn(users, name);
    delete users[name];
    this.save(users);
    return isKnown;
  }

  userOfKey(key: string): User | null {
    const user: User | undefined = this.load().byHash.get(sha256Hex(key));
    return user === undefined ? null : { ...user };
  }

  all(): User[] {
    return Object.entries(this.load().users)
      .sort(([first], [second]) => compareCodePoints(first, second))
      .map(([name, { admin }]) => ({ name, admin }));
  }
}
