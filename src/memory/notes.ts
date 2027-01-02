import { readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { FEATURE_ID_PATTERN } from "../core/domain.ts";
import { isSystemFailure } from "../std/errors.ts";
import { isDir, isFile } from "../std/files.ts";
import { splitLines } from "../std/text.ts";
import type { Entities } from "./entities.ts";
import type { MemoryStore } from "./memory_store.ts";
import { entityId, unique } from "./model.ts";
import { optionalNumberAt, textAt } from "./rows.ts";

const FRONT_MATTER_FENCE: string = "---";
const MILLISECONDS_PER_SECOND: number = 1000;
const CITED_FEATURE_ID: RegExp = new RegExp(
  `(?<![\\p{L}\\p{N}_])${FEATURE_ID_PATTERN}(?![\\p{L}\\p{N}_])`,
  "gu",
);

interface NoteContent {
  readonly modifiedAt: number;
  readonly body: string;
}

function splitFrontMatter(body: string): { head: string; text: string } {
  if (!body.startsWith(FRONT_MATTER_FENCE)) return { head: "", text: body };
  const after: string = body.slice(FRONT_MATTER_FENCE.length);
  const closing: string = `\n${FRONT_MATTER_FENCE}`;
  const end: number = after.indexOf(closing);
  const text: string = end < 0 ? "" : after.slice(end + closing.length);
  return { head: body.slice(FRONT_MATTER_FENCE.length, body.length - text.length), text };
}

function noteTitle(body: string): string {
  const { head, text } = splitFrontMatter(body);
  const description: RegExpExecArray | null = /^description:\s*(.+)$/m.exec(head);
  if (description) return description[1].trim();
  const first: string | undefined = splitLines(text).find((line) => line.trim());
  return first === undefined ? "" : first.trim().replace(/^#+/, "").trim();
}

function isMarkdownFile(name: string): boolean {
  const compared: string = process.platform === "win32" ? name.toLowerCase() : name;
  return compared.endsWith(".md");
}

function noteFiles(folder: string): Map<string, string> {
  const files: Map<string, string> = new Map();
  try {
    if (!isDir(folder)) return files;
    for (const name of readdirSync(folder).filter(isMarkdownFile)) {
      files.set(name, path.join(folder, name));
    }
  } catch (error) {
    if (!isSystemFailure(error)) throw error;
  }
  return files;
}

function readChanged(file: string, knownAt: number | null | undefined): NoteContent | null {
  try {
    const modifiedAt: number = statSync(file).mtimeMs / MILLISECONDS_PER_SECOND;
    if (knownAt === modifiedAt) return null;
    return { modifiedAt, body: readFileSync(file, "utf-8") };
  } catch (error) {
    if (isSystemFailure(error)) return null;
    throw error;
  }
}

export class Notes {
  private readonly store: MemoryStore;
  private readonly entities: Entities;
  readonly folder: string | null;

  constructor(store: MemoryStore, entities: Entities, folder: string | null) {
    this.store = store;
    this.entities = entities;
    this.folder = folder;
  }

  sync(): void {
    if (this.folder === null) return;
    const files: Map<string, string> = noteFiles(this.folder);
    this.store.transaction(() => {
      const known: Map<string, number | null> = new Map(
        this.store
          .all("SELECT id, mtime FROM entity WHERE kind = 'note'")
          .map((row) => [textAt(row, "id"), optionalNumberAt(row, "mtime")]),
      );
      this.forgetDeleted(known.keys(), files);
      for (const [name, file] of files) {
        const note: string = entityId("note", name);
        const content: NoteContent | null = readChanged(file, known.get(note));
        if (content !== null) this.save(note, name, content);
      }
    });
  }

  private forgetDeleted(known: Iterable<string>, files: ReadonlyMap<string, string>): void {
    const present: Set<string> = new Set([...files.keys()].map((name) => entityId("note", name)));
    for (const note of known) {
      if (present.has(note)) continue;
      this.store.run("DELETE FROM edge WHERE src = ?", note);
      this.entities.drop(note);
    }
  }

  private save(note: string, name: string, { modifiedAt, body }: NoteContent): void {
    this.store.run(
      "INSERT INTO entity(id, kind, name, body, mtime) VALUES (?, 'note', ?, ?, ?) " +
        "ON CONFLICT(id) DO UPDATE SET name = excluded.name, body = excluded.body, " +
        "mtime = excluded.mtime",
      note,
      noteTitle(body) || name,
      body,
      modifiedAt,
    );
    this.entities.search.indexEntity(note);
    this.store.run("DELETE FROM edge WHERE src = ?", note);
    this.linkFiles(note, body);
    this.linkFeatures(note, body);
  }

  private linkFiles(note: string, body: string): void {
    const repo: string | null = this.entities.repo;
    if (repo === null) return;
    const quoted: string[] = unique([...body.matchAll(/`([^`\n]+)`/g)].map((match) => match[1]));
    this.entities.linkFiles(
      note,
      "mentions",
      quoted.filter((code) => isFile(path.resolve(repo, code))),
    );
  }

  private linkFeatures(note: string, body: string): void {
    const cited = body.matchAll(CITED_FEATURE_ID);
    for (const featureId of unique([...cited].map((match) => match[0]))) {
      const feature: string = entityId("feature", featureId);
      if (this.entities.has(feature)) this.entities.link(note, "mentions", feature);
    }
  }
}
