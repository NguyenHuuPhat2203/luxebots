/**
 * The notes of the auto memory (Claude Code's own memory folder) read as `note` entities, so a
 * search finds them next to the facts and the vault copies them.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { isDir, isFile, isOSError, splitLines } from "../std/compat.ts";
import type { Entities } from "./entities.ts";
import type { MemoryStore } from "./memory_store.ts";
import { type EntityRec, entityId, unique } from "./model.ts";

/** A note's `description:` from its front matter, else its first line of text. */
function noteTitle(body: string): string {
  let head = "";
  let text = body;
  if (body.startsWith("---")) {
    const after = body.slice(3);
    const i = after.indexOf("\n---");
    const rest = i < 0 ? "" : after.slice(i + 4);
    head = body.slice(3, body.length - rest.length);
    text = rest;
  }
  const m = /^description:\s*(.+)$/m.exec(head);
  if (m) return m[1].trim();
  for (const ln of splitLines(text)) {
    if (ln.trim()) return ln.trim().replace(/^#+/, "").trim();
  }
  return "";
}

export class Notes {
  private readonly store: MemoryStore;
  private readonly entities: Entities;
  /** The auto memory's folder, or null when there is none. The vault copies from it. */
  readonly folder: string | null;

  constructor(store: MemoryStore, entities: Entities, folder: string | null) {
    this.store = store;
    this.entities = entities;
    this.folder = folder;
  }

  /** Bring the `note` entities in line with the folder: new and edited files read again, deleted ones forgotten. */
  sync(): void {
    if (this.folder === null) return;
    const folder = this.folder;
    const files = new Map<string, string>();
    try {
      if (isDir(folder)) {
        const win = process.platform === "win32";
        for (const n of readdirSync(folder)) {
          if ((win ? n.toLowerCase() : n).endsWith(".md")) files.set(n, path.join(folder, n));
        }
      }
    } catch (e) {
      if (!isOSError(e)) throw e;
    }
    this.store.tx(() => {
      const known = new Map<string, number | null>(
        this.store
          .all<Pick<EntityRec, "id" | "mtime">>("SELECT id, mtime FROM entity WHERE kind = 'note'")
          .map((e) => [e.id, e.mtime]),
      );
      const present = new Set([...files.keys()].map((n) => entityId("note", n)));
      for (const note of known.keys()) {
        if (present.has(note)) continue;
        this.store.run("DELETE FROM edge WHERE src = ?", note);
        this.entities.drop(note);
      }
      for (const [name, file] of files) {
        const note = entityId("note", name);
        let mtime: number;
        let body: string;
        try {
          mtime = statSync(file).mtimeMs / 1000;
          if (known.get(note) === mtime) continue;
          body = readFileSync(file, "utf-8");
        } catch (e) {
          if (isOSError(e)) continue;
          throw e;
        }
        this.store.run(
          "INSERT INTO entity(id, kind, name, body, mtime) VALUES (?, 'note', ?, ?, ?) " +
            "ON CONFLICT(id) DO UPDATE SET name = excluded.name, body = excluded.body, " +
            "mtime = excluded.mtime",
          note,
          noteTitle(body) || name,
          body,
          mtime,
        );
        this.entities.indexEntity(note);
        this.store.run("DELETE FROM edge WHERE src = ?", note);
        this.link(note, body);
      }
    });
  }

  /** Link a note to the repo files it names in backticks and the features it cites. */
  private link(note: string, body: string): void {
    const repo = this.entities.repo;
    if (repo !== null) {
      for (const code of unique([...body.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]))) {
        if (!isFile(path.resolve(repo, code))) continue;
        const p = this.entities.tryPath(code);
        if (p === null) continue;
        this.entities.ensure(entityId("file", p), "file", p);
        this.entities.link(note, "mentions", entityId("file", p));
      }
    }
    for (const fid of unique(
      [...body.matchAll(/(?<![\p{L}\p{N}_])[0-9a-f]{8}(?![\p{L}\p{N}_])/gu)].map((m) => m[0]),
    )) {
      if (this.entities.has(entityId("feature", fid))) {
        this.entities.link(note, "mentions", entityId("feature", fid));
      }
    }
  }
}
