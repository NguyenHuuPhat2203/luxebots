import { randomBytes } from "node:crypto";
import {
  appendFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { readText, sha256Hex, unixNow } from "../std/compat.ts";
import { isJsonObject, isMissingFile } from "../std/stored_files.ts";
import type { NoteVersion } from "./wire.ts";

const VERSIONS_KEPT_PER_NOTE: number = 50;

export const CHANGED_OUTSIDE: string = "changed outside the panel";

export function isNoteName(name: string): boolean {
  return /^[A-Za-z0-9_][A-Za-z0-9_.-]*\.md$/.test(name);
}

export function noteHash(text: string): string {
  return sha256Hex(text);
}

type Entry = NoteVersion & { name: string };

interface SeenFile {
  readonly mtimeMs: number;
  readonly size: number;
}

function isEntry(value: unknown): value is Entry {
  return isJsonObject(value) && typeof value.name === "string" && typeof value.n === "number";
}

function parseEntry(line: string): Entry | null {
  if (!line) return null;
  try {
    const parsed: unknown = JSON.parse(line);
    return isEntry(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function orNullWhenMissing<Result>(read: () => Result): Result | null {
  try {
    return read();
  } catch (error) {
    if (isMissingFile(error)) return null;
    throw error;
  }
}

function toLine(entry: Entry): string {
  return `${JSON.stringify(entry)}\n`;
}

export class NotesJournal {
  private readonly versions: Map<string, Entry[]> = new Map();
  private readonly seen: Map<string, SeenFile> = new Map();
  private readonly notesDir: string;
  private readonly file: string;
  private readonly now: () => number;

  constructor(notesDir: string, file: string, now: () => number = unixNow) {
    this.notesDir = notesDir;
    this.file = file;
    this.now = now;
    const journal: string = orNullWhenMissing(() => readFileSync(file, "utf-8")) ?? "";
    for (const line of journal.split("\n")) {
      const entry = parseEntry(line);
      if (entry !== null) this.versionsOf(entry.name).push(entry);
    }
  }

  sync(author: string): void {
    for (const name of new Set([...this.names(), ...this.versions.keys()])) this.look(name, author);
  }

  history(name: string): NoteVersion[] {
    const newestFirst: Entry[] = (this.versions.get(name) ?? []).toReversed();
    return newestFirst.map(({ name: _name, ...version }) => version);
  }

  restore(name: string, versionNumber: number): boolean {
    const version = this.versions.get(name)?.find((entry) => entry.n === versionNumber);
    if (version === undefined) return false;
    this.look(name, CHANGED_OUTSIDE);
    this.put(name, version.before, "you");
    return true;
  }

  write(name: string, text: string, base: string | null): "ok" | "stale" | "bad" {
    if (!isNoteName(name)) return "bad";
    if (!this.holds(name, base)) return "stale";
    this.put(name, text, "you");
    return "ok";
  }

  remove(name: string, base: string): "ok" | "stale" | "bad" | "missing" {
    if (!isNoteName(name)) return "bad";
    if (this.text(name) === null) return "missing";
    if (!this.holds(name, base)) return "stale";
    this.put(name, null, "you");
    return "ok";
  }

  private versionsOf(name: string): Entry[] {
    const known = this.versions.get(name);
    if (known !== undefined) return known;
    const created: Entry[] = [];
    this.versions.set(name, created);
    return created;
  }

  private text(name: string): string | null {
    return orNullWhenMissing(() => readText(this.path(name)));
  }

  private holds(name: string, base: string | null): boolean {
    this.look(name, CHANGED_OUTSIDE);
    const text = this.text(name);
    if (base === null) return text === null;
    return text !== null && noteHash(text) === base;
  }

  private path(name: string): string {
    return path.join(this.notesDir, name);
  }

  private names(): string[] {
    return orNullWhenMissing(() => readdirSync(this.notesDir).filter(isNoteName)) ?? [];
  }

  private look(name: string, author: string): void {
    const stats = orNullWhenMissing(() => statSync(this.path(name)));
    const before = this.seen.get(name);
    if (stats !== null && before?.mtimeMs === stats.mtimeMs && before.size === stats.size) return;
    const known = this.last(name);
    const text = stats === null ? null : this.text(name);
    if (text !== known) this.record({ name, by: author, before: known, after: text });
    if (stats === null) this.seen.delete(name);
    else this.seen.set(name, stats);
  }

  private put(name: string, text: string | null, author: string): void {
    const before = this.text(name);
    if (text === null) rmSync(this.path(name), { force: true });
    else {
      mkdirSync(this.notesDir, { recursive: true });
      writeFileSync(this.path(name), text, "utf-8");
    }
    if (text !== before) this.record({ name, by: author, before, after: text });
    this.seen.delete(name);
    this.look(name, author);
  }

  private last(name: string): string | null {
    return this.versions.get(name)?.at(-1)?.after ?? null;
  }

  private record(change: Pick<Entry, "name" | "by" | "before" | "after">): void {
    const versions = this.versionsOf(change.name);
    const entry: Entry = { n: (versions.at(-1)?.n ?? 0) + 1, at: this.now(), ...change };
    versions.push(entry);
    mkdirSync(path.dirname(this.file), { recursive: true });
    if (versions.length > VERSIONS_KEPT_PER_NOTE) {
      versions.shift();
      this.rewrite();
    } else {
      appendFileSync(this.file, toLine(entry), "utf-8");
    }
  }

  private rewrite(): void {
    const temporaryFile = `${this.file}.${randomBytes(4).toString("hex")}.tmp`;
    const lines = [...this.versions.values()].flat().map(toLine);
    writeFileSync(temporaryFile, lines.join(""), "utf-8");
    renameSync(temporaryFile, this.file);
  }
}
