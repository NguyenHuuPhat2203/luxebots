/**
 * The things facts are about: features, their tasks, files, topics and skills (and the notes of
 * the auto memory, which `notes.ts` keeps); how a name the model or a human typed finds one, how
 * they link, how the search index sees them and how a fact names them when it is shown.
 */
import { readFileSync, statSync } from "node:fs";
import path from "node:path";
import {
  InvalidValueError,
  isFile,
  isOSError,
  relativeTo,
  resolveReal,
  sha256Hex,
} from "../std/compat.ts";
import type { MemoryStore } from "./memory_store.ts";
import {
  ABOUT_ERROR,
  type AboutRec,
  aliasesOf,
  type EntityKind,
  type EntityRec,
  entityId,
  type FactRec,
  featureOf,
  normalizeName,
  searchKeys,
  splitId,
  unique,
  wordsOf,
} from "./model.ts";

/** One thing a fact is about: the entity, the line (for a file) and its own name. */
type AboutName = Pick<AboutRec, "entity" | "line"> & { name: string | null };

/** An entity and, for a file named with `:line`, the line. */
type ResolvedEntity = [string, number | null];

const MAX_NAME = 80; // characters of a topic or skill name
const MAX_PATH = 260; // characters of a file path in about
const NAME_ERROR = `names in about are at most ${MAX_NAME} characters`;
const SKILL = /^[a-z0-9]+(?:-[a-z0-9]+)*$/; // the save_skill rule
const FILE = /^\S+\.[A-Za-z0-9]{1,8}(:\d+)?$/;
const FEATURE = /^(?:feature:)?([0-9a-f]{8})$/;

/** `posixpath.normpath`. */
function normalizePosixPath(p: string): string {
  const r = path.posix.normalize(p);
  return r.length > 1 && r.endsWith("/") ? r.slice(0, -1) : r;
}

export class Entities {
  /** The repo's root, or null: a company server, where the repo is not on this disk (no file checks, no hashes). */
  readonly repo: string | null;
  private readonly hashes = new Map<string, string>();

  private readonly store: MemoryStore;

  constructor(store: MemoryStore, repo: string | null) {
    this.store = store;
    this.repo = repo !== null ? resolveReal(repo) : null;
  }

  /** A file name as a posix path relative to the repo, and its line if it has one. */
  path(name: string): [string, number | null] {
    let text = name.trim();
    let line: number | null = null;
    const m = /:(\d+)$/.exec(text);
    if (m) {
      text = text.slice(0, m.index);
      line = Number(m[1]);
    }
    text = text.replaceAll("\\", "/");
    if (this.repo === null) return [normalizePosixPath(text), line];
    const rel = relativeTo(this.repo, resolveReal(path.resolve(this.repo, text)));
    if (rel === null) throw new InvalidValueError(`${name.trim()} is outside the repo`);
    return [rel, line];
  }

  /** `path` for a file that may be outside the repo: such a path is not this repo's file, so null. */
  tryPath(name: string): string | null {
    try {
      return this.path(name)[0];
    } catch (e) {
      if (e instanceof InvalidValueError) return null;
      throw e;
    }
  }

  /**
   * The entity a name stands for (and the line, for a file), by what it looks like: feature id,
   * skill, task, file, else a topic. What is missing is made (a file must exist when the repo is
   * here); a name that is no valid name is a ValueError.
   */
  resolve(name: string): ResolvedEntity {
    return this.lookUp(name, true);
  }

  /** The entity a name stands for if it is known, else null (also for a name that is no valid name, such as a path outside the repo). */
  find(name: string): ResolvedEntity | null {
    try {
      return this.lookUp(name, false);
    } catch (e) {
      if (e instanceof InvalidValueError) return null;
      throw e;
    }
  }

  private lookUp(name: string, create: true): ResolvedEntity;
  private lookUp(name: string, create: false): ResolvedEntity | null;
  private lookUp(name: string, create: boolean): ResolvedEntity | null {
    const text = name.trim();
    const m = FEATURE.exec(text);
    if (m && this.has(entityId("feature", m[1]))) return [entityId("feature", m[1]), null];
    const { kind, rest } = splitId(text);
    if (kind === "skill") {
      if (rest.length > MAX_NAME) throw new InvalidValueError(NAME_ERROR);
      if (!SKILL.test(rest)) throw new InvalidValueError("skill names are lowercase-kebab-case");
      return this.known(text, "skill", rest, create);
    }
    if (kind === "task" && this.has(text)) return [text, null];
    if (text.includes("/") || text.includes("\\") || FILE.test(text)) {
      if (text.length > MAX_PATH) {
        throw new InvalidValueError(`file paths in about are at most ${MAX_PATH} characters`);
      }
      const [p, line] = this.path(text);
      const file = entityId("file", p);
      if (!create && !this.has(file)) return null;
      if (create && this.repo !== null && !isFile(path.resolve(this.repo, p))) {
        throw new InvalidValueError(
          `no such file in the repo: ${text} (name a topic instead, or write the file first)`,
        );
      }
      this.ensure(file, "file", p);
      return [file, line];
    }
    const n = normalizeName(text);
    if (!n) throw new InvalidValueError(ABOUT_ERROR);
    if (text.length > MAX_NAME) throw new InvalidValueError(NAME_ERROR);
    for (const t of this.store.all<Pick<EntityRec, "id" | "aliases">>(
      "SELECT id, aliases FROM entity WHERE kind = 'topic'",
    )) {
      if (
        t.id === entityId("topic", n) ||
        aliasesOf(t.aliases).some((a) => normalizeName(a) === n)
      ) {
        return [t.id, null];
      }
    }
    return this.known(entityId("topic", n), "topic", text, create);
  }

  private known(
    id: string,
    kind: EntityKind,
    name: string,
    create: boolean,
  ): ResolvedEntity | null {
    if (!this.has(id)) {
      if (!create) return null;
      this.ensure(id, kind, name);
    }
    return [id, null];
  }

  has(id: string): boolean {
    return this.store.get("SELECT 1 FROM entity WHERE id = ?", id) !== undefined;
  }

  /** Add an entity unless it is there; a new one becomes searchable. Never commits: the caller's `tx` decides, so a failed write leaves no entity behind. */
  ensure(id: string, kind: EntityKind, name: string): void {
    const cur = this.store.run(
      "INSERT OR IGNORE INTO entity(id, kind, name) VALUES (?, ?, ?)",
      id,
      kind,
      name,
    );
    if (cur.changes > 0) this.indexEntity(id);
  }

  link(src: string, rel: string, dst: string): void {
    this.store.run("INSERT OR IGNORE INTO edge VALUES (?, ?, ?)", src, rel, dst);
  }

  /** Link a task to the files it names; a path outside the repo is not this repo's file. */
  files(task: string, rel: string, files: readonly string[]): void {
    for (const f of files) {
      const p = this.tryPath(f);
      if (p === null) continue;
      this.ensure(entityId("file", p), "file", p);
      this.link(task, rel, entityId("file", p));
    }
  }

  drop(id: string): void {
    this.store.run("DELETE FROM entity WHERE id = ?", id);
    this.store.run("DELETE FROM search WHERE ref = ?", id);
  }

  /** Ids of the facts about any of these entities, oldest first. */
  about(entities: readonly string[]): number[] {
    const out: number[] = [];
    for (const entity of entities) {
      out.push(
        ...this.store
          .all<Pick<AboutRec, "fact">>(
            "SELECT fact FROM about WHERE entity = ? ORDER BY fact",
            entity,
          )
          .map((a) => a.fact),
      );
    }
    return out;
  }

  /** One step along the links: a file leads to the tasks that touched it and their features, a feature to its tasks. */
  neighbours(entity: string): string[] {
    const { kind } = splitId(entity);
    if (kind === "file") {
      const tasks = this.store
        .all<{ src: string }>(
          "SELECT DISTINCT src FROM edge WHERE dst = ? AND rel IN ('touches', 'changed')",
          entity,
        )
        .map((e) => e.src);
      return [...tasks, ...tasks.map((t) => entityId("feature", featureOf(t)))];
    }
    if (kind === "feature") {
      return this.store
        .all<{ dst: string }>("SELECT dst FROM edge WHERE src = ? AND rel != 'briefed'", entity)
        .map((e) => e.dst);
    }
    return [];
  }

  // ---- search

  private index(ref: string, body: string): void {
    this.store.run("DELETE FROM search WHERE ref = ?", ref);
    this.store.run("INSERT INTO search(ref, body) VALUES (?, ?)", ref, body);
  }

  indexEntity(id: string): void {
    const e = this.store.one<Pick<EntityRec, "name" | "aliases" | "body">>(
      "SELECT name, aliases, body FROM entity WHERE id = ?",
      id,
    );
    this.index(id, [e.name, ...aliasesOf(e.aliases), e.body].join(" "));
  }

  /** A fact's search entry: its text, what it is about and the search keys (`searchKeys`); the fact's own text is not changed. */
  indexFact(fact: number): void {
    const { text } = this.store.one<Pick<FactRec, "text">>(
      "SELECT text FROM fact WHERE id = ?",
      fact,
    );
    const files = this.aboutOf(fact)
      .filter((a) => splitId(a.entity).kind === "file")
      .map((a) => splitId(a.entity).rest);
    this.index(`fact:${fact}`, [text, ...this.names(fact), ...searchKeys(text, files)].join(" "));
  }

  /** A text as an FTS query: its first words (3+ letters), any of which may match. */
  match(text: string): string | null {
    const words = unique(wordsOf(text)).slice(0, 12);
    return words.map((w) => `"${w}"`).join(" OR ") || null;
  }

  // ---- how a fact names them

  /** An entity as a fact line names it: a feature or task by id, a file by path. */
  label(id: string, line: number | null, name: string | null): string {
    const { kind, rest } = splitId(id);
    if (kind === "feature" || kind === "task") return rest;
    if (kind === "file") return line ? `${rest}:${line}` : rest;
    if (kind === "skill") return `skill:${name || rest}`;
    return name || rest;
  }

  /** What a fact is about, oldest link first, with each entity's own name (null for one that is gone). */
  aboutOf(fact: number): AboutName[] {
    return this.store.all<AboutName>(
      "SELECT a.entity, a.line, e.name FROM about a " +
        "LEFT JOIN entity e ON e.id = a.entity WHERE a.fact = ? ORDER BY a.rowid",
      fact,
    );
  }

  /** What a fact is about, as shown (a file with its line). */
  names(fact: number): string[] {
    return this.aboutOf(fact).map((a) => this.label(a.entity, a.line, a.name));
  }

  /** An entity's own name as stored, or null when there is no such entity. */
  title(id: string): string | null {
    return (
      this.store.get<Pick<EntityRec, "name">>("SELECT name FROM entity WHERE id = ?", id)?.name ??
      null
    );
  }

  /** How an entity is referred to in text, as `names` gives it (no line): a feature or a task by its id, not by its stored name (that is `title`). */
  shown(id: string): string {
    return this.label(id, null, this.title(id));
  }

  // ---- staleness

  /** Hash of a repo file's bytes (null: gone, or no repo), kept per (path, mtime, size) so an unchanged file is read once. */
  sha(file: string): string | null {
    if (this.repo === null) return null;
    try {
      const full = path.join(this.repo, file);
      const st = statSync(full, { bigint: true });
      const key = `${file}\0${st.mtimeNs}\0${st.size}`;
      let sum = this.hashes.get(key);
      if (sum === undefined) {
        sum = sha256Hex(readFileSync(full));
        this.hashes.set(key, sum);
      }
      return sum;
    } catch (e) {
      if (isOSError(e)) return null;
      throw e;
    }
  }

  /** The files a fact was hashed against that are gone or changed since. */
  stale(fact: number): string[] {
    if (this.repo === null) return [];
    const out: string[] = [];
    for (const a of this.store.all<Pick<AboutRec, "entity" | "sha">>(
      "SELECT entity, sha FROM about WHERE fact = ? AND sha IS NOT NULL ORDER BY rowid",
      fact,
    )) {
      const file = splitId(a.entity).rest;
      const current = this.sha(file);
      if (current === null) out.push(`${file} is gone`);
      else if (current !== a.sha) out.push(`${file} changed since: check it before relying on it`);
    }
    return out;
  }
}
