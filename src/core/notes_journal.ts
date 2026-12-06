/**
 * The journal of the agents' memory notes: every version of a note that an agent, the human or the
 * `/memory` command left, who changed it and when, kept outside the notes' folder so the agents
 * never read it, with a restore to the text before any version and a write that refuses to
 * overwrite a note changed since the human opened it.
 */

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
import type { NoteVersion } from "./wire.ts";

/** Versions kept per note: a note an agent rewrites on every run must not grow the journal for good. */
const KEEP = 50;

/** What `sync` records a change made by hand or by a run it was not told about as. */
export const OUTSIDE = "changed outside the panel";

/** A note's file name: a plain `.md` name, no path (the one rule of every route and command that names a note). */
export function isNoteName(name: string): boolean {
  return /^[A-Za-z0-9_][A-Za-z0-9_.-]*\.md$/.test(name);
}

/** The hash a client sends back as `base`: sha256 of the note's text. */
export function hash(text: string): string {
  return sha256Hex(text);
}

type Entry = NoteVersion & { name: string };
type Seen = { mtimeMs: number; size: number };

export class NotesJournal {
  private readonly log: Entry[] = [];
  /** The file's mtime and size when its text was last compared: an unchanged file is not read again. */
  private readonly seen = new Map<string, Seen>();
  private readonly notesDir: string;
  private readonly file: string;
  private readonly now: () => number;

  /**
   * @param notesDir the notes' folder (`*.md`)
   * @param file the journal, NDJSON, one version per line; keep it outside `notesDir`
   */
  constructor(notesDir: string, file: string, now: () => number = unixNow) {
    this.notesDir = notesDir;
    this.file = file;
    this.now = now;
    let text = "";
    try {
      text = readFileSync(file, "utf-8");
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    for (const line of text.split("\n")) {
      if (!line) continue;
      try {
        this.log.push(JSON.parse(line) as Entry);
      } catch {
        // a line that does not parse is dropped: it is history, never worth refusing to start for
      }
    }
  }

  /** Records every note that differs from its last known version as a version of its own, by `by`. */
  sync(by: string): void {
    const names = new Set(this.names());
    for (const e of this.log) names.add(e.name);
    for (const name of names) this.look(name, by);
  }

  /** The versions of `name`, newest first. */
  history(name: string): NoteVersion[] {
    return this.log
      .filter((e) => e.name === name)
      .reverse()
      .map(({ name: _name, ...v }) => v);
  }

  /** Puts `name` back to its text before version `n`; false for a note or a version that is not there. */
  restore(name: string, n: number): boolean {
    const v = this.log.find((e) => e.name === name && e.n === n);
    if (v === undefined) return false;
    this.look(name, OUTSIDE);
    this.put(name, v.before, "you");
    return true;
  }

  /** Writes `text` as `name` as "you", only when the note's hash is `base` (null: it must not exist). */
  write(name: string, text: string, base: string | null): "ok" | "stale" | "bad" {
    if (!isNoteName(name)) return "bad";
    if (!this.holds(name, base)) return "stale";
    this.put(name, text, "you");
    return "ok";
  }

  /** Deletes `name` as "you", under the same rule as `write`; "missing" when there is no such note. */
  remove(name: string, base: string): "ok" | "stale" | "bad" | "missing" {
    if (!isNoteName(name)) return "bad";
    if (this.text(name) === null) return "missing";
    if (!this.holds(name, base)) return "stale";
    this.put(name, null, "you");
    return "ok";
  }

  /** The text of `name` on disk, null when there is none. */
  private text(name: string): string | null {
    try {
      return readText(this.path(name));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return null;
      throw e;
    }
  }

  /** Whether the note is as the caller saw it: it holds the hash `base`, or is not there for a null one. */
  private holds(name: string, base: string | null): boolean {
    this.look(name, OUTSIDE); // what changed since the last look is the agents', and in the journal first
    const text = this.text(name);
    return base === null ? text === null : text !== null && hash(text) === base;
  }

  private path(name: string): string {
    return path.join(this.notesDir, name);
  }

  private names(): string[] {
    try {
      return readdirSync(this.notesDir).filter(isNoteName);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw e;
    }
  }

  /** Records the note's disk text when it is not the journal's last known one. */
  private look(name: string, by: string): void {
    let stat: Seen | null = null;
    try {
      stat = statSync(this.path(name));
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== "ENOENT") throw e;
    }
    const before = this.seen.get(name);
    // ponytail: an edit that keeps both mtime and size is missed, hash every file when that bites
    if (stat !== null && before?.mtimeMs === stat.mtimeMs && before.size === stat.size) return;
    const known = this.last(name);
    const text = stat === null ? null : this.text(name);
    if (text !== known) this.record(name, known, text, by);
    if (stat === null) this.seen.delete(name);
    else this.seen.set(name, stat);
  }

  /** Changes the file to `text` (null: deletes it) and records it. */
  private put(name: string, text: string | null, by: string): void {
    const before = this.text(name);
    if (text === null) rmSync(this.path(name), { force: true });
    else {
      mkdirSync(this.notesDir, { recursive: true });
      writeFileSync(this.path(name), text, "utf-8");
    }
    if (text !== before) this.record(name, before, text, by);
    this.seen.delete(name); // its stat is the next look's to take
    this.look(name, by);
  }

  private last(name: string): string | null {
    return this.log.findLast((e) => e.name === name)?.after ?? null;
  }

  private record(name: string, before: string | null, after: string | null, by: string): void {
    const n = (this.log.findLast((e) => e.name === name)?.n ?? 0) + 1;
    const entry: Entry = { n, at: this.now(), name, by, before, after };
    this.log.push(entry);
    if (this.log.filter((e) => e.name === name).length > KEEP) {
      this.log.splice(
        this.log.findIndex((e) => e.name === name),
        1,
      );
      this.rewrite();
    } else {
      mkdirSync(path.dirname(this.file), { recursive: true });
      appendFileSync(this.file, `${JSON.stringify(entry)}\n`, "utf-8");
    }
  }

  /** The whole journal again, written beside the file and moved over it. */
  private rewrite(): void {
    mkdirSync(path.dirname(this.file), { recursive: true });
    const tmp = `${this.file}.${randomBytes(4).toString("hex")}.tmp`;
    writeFileSync(tmp, this.log.map((e) => `${JSON.stringify(e)}\n`).join(""), "utf-8");
    renameSync(tmp, this.file);
  }
}
