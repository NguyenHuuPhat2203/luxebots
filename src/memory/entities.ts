import path from "node:path";
import { FEATURE_ID_PATTERN, KEBAB_CASE_NAME } from "../core/domain.ts";
import { InvalidValueError } from "../std/errors.ts";
import { isFile, relativeTo, resolveReal } from "../std/files.ts";
import { FileHashes } from "./file_hashes.ts";
import type { MemoryStore } from "./memory_store.ts";
import {
  ABOUT_ERROR,
  aliasesOf,
  type EntityKind,
  entityId,
  featureOf,
  normalizeName,
  splitId,
} from "./model.ts";
import { type AboutName, aboutLabel, aboutNameOf, numberAt, textAt } from "./rows.ts";
import { ABOUT_OF_FACT_SQL, SearchIndex } from "./search_index.ts";

export interface RepoPath {
  readonly path: string;
  readonly line: number | null;
}

export interface ResolvedEntity {
  readonly entity: string;
  readonly line: number | null;
}

interface NamedEntity extends ResolvedEntity {
  readonly kind: EntityKind;
  readonly name: string;
}

const MAX_NAME_CHARS: number = 80;
const MAX_PATH_CHARS: number = 260;
const NAME_ERROR: string = `names in about are at most ${MAX_NAME_CHARS} characters`;
const FILE_LIKE: RegExp = /^\S+\.[A-Za-z0-9]{1,8}(:\d+)?$/;
const FEATURE_REFERENCE: RegExp = new RegExp(`^(?:feature:)?(${FEATURE_ID_PATTERN})$`);

function normalizePosixPath(text: string): string {
  const normalized: string = path.posix.normalize(text);
  return normalized.length > 1 && normalized.endsWith("/") ? normalized.slice(0, -1) : normalized;
}

function isPathLike(text: string): boolean {
  return text.includes("/") || text.includes("\\") || FILE_LIKE.test(text);
}

function skillNamed(text: string, skill: string): NamedEntity {
  if (skill.length > MAX_NAME_CHARS) throw new InvalidValueError(NAME_ERROR);
  if (!KEBAB_CASE_NAME.test(skill)) {
    throw new InvalidValueError("skill names are lowercase-kebab-case");
  }
  return { entity: text, line: null, kind: "skill", name: skill };
}

export class Entities {
  readonly repo: string | null;
  readonly search: SearchIndex;
  readonly hashes: FileHashes;
  private readonly store: MemoryStore;

  constructor(store: MemoryStore, repo: string | null) {
    this.store = store;
    this.repo = repo !== null ? resolveReal(repo) : null;
    this.search = new SearchIndex(store);
    this.hashes = new FileHashes(this.repo);
  }

  repoPath(name: string): RepoPath {
    let text: string = name.trim();
    let line: number | null = null;
    const lineSuffix: RegExpExecArray | null = /:(\d+)$/.exec(text);
    if (lineSuffix) {
      text = text.slice(0, lineSuffix.index);
      line = Number(lineSuffix[1]);
    }
    text = text.replaceAll("\\", "/");
    if (this.repo === null) return { path: normalizePosixPath(text), line };
    const relative: string | null = relativeTo(
      this.repo,
      resolveReal(path.resolve(this.repo, text)),
    );
    if (relative === null) throw new InvalidValueError(`${name.trim()} is outside the repo`);
    return { path: relative, line };
  }

  tryRepoPath(name: string): string | null {
    try {
      return this.repoPath(name).path;
    } catch (error) {
      if (error instanceof InvalidValueError) return null;
      throw error;
    }
  }

  resolve(name: string): ResolvedEntity {
    const named: NamedEntity = this.named(name);
    if (named.kind === "file") this.assertOnDisk(named.name, name.trim());
    this.ensure(named.entity, named.kind, named.name);
    return { entity: named.entity, line: named.line };
  }

  find(name: string): ResolvedEntity | null {
    try {
      const { entity, line } = this.named(name);
      return this.has(entity) ? { entity, line } : null;
    } catch (error) {
      if (error instanceof InvalidValueError) return null;
      throw error;
    }
  }

  private named(name: string): NamedEntity {
    const text: string = name.trim();
    const feature: string | undefined = FEATURE_REFERENCE.exec(text)?.[1];
    if (feature !== undefined && this.has(entityId("feature", feature))) {
      return { entity: entityId("feature", feature), line: null, kind: "feature", name: feature };
    }
    const { kind, rest } = splitId(text);
    if (kind === "skill") return skillNamed(text, rest);
    if (kind === "task" && this.has(text)) {
      return { entity: text, line: null, kind: "task", name: rest };
    }
    return isPathLike(text) ? this.fileNamed(text) : this.topicNamed(text);
  }

  private fileNamed(text: string): NamedEntity {
    if (text.length > MAX_PATH_CHARS) {
      throw new InvalidValueError(`file paths in about are at most ${MAX_PATH_CHARS} characters`);
    }
    const file: RepoPath = this.repoPath(text);
    return { entity: entityId("file", file.path), line: file.line, kind: "file", name: file.path };
  }

  private assertOnDisk(file: string, written: string): void {
    if (this.repo !== null && !isFile(path.resolve(this.repo, file))) {
      throw new InvalidValueError(
        `no such file in the repo: ${written} (name a topic instead, or write the file first)`,
      );
    }
  }

  private topicNamed(text: string): NamedEntity {
    const normalized: string = normalizeName(text);
    if (!normalized) throw new InvalidValueError(ABOUT_ERROR);
    if (text.length > MAX_NAME_CHARS) throw new InvalidValueError(NAME_ERROR);
    const own: string = entityId("topic", normalized);
    const entity: string = this.has(own) ? own : (this.topicWithAlias(normalized) ?? own);
    return { entity, line: null, kind: "topic", name: text };
  }

  private topicWithAlias(normalized: string): string | null {
    const rows = this.store.all("SELECT id, aliases FROM entity WHERE kind = 'topic'");
    const found = rows.find((row) =>
      aliasesOf(textAt(row, "aliases")).some((alias) => normalizeName(alias) === normalized),
    );
    return found ? textAt(found, "id") : null;
  }

  has(id: string): boolean {
    return this.store.get("SELECT 1 FROM entity WHERE id = ?", id) !== undefined;
  }

  ensure(id: string, kind: EntityKind, name: string): void {
    const { changes } = this.store.run(
      "INSERT OR IGNORE INTO entity(id, kind, name) VALUES (?, ?, ?)",
      id,
      kind,
      name,
    );
    if (changes > 0) this.search.indexEntity(id);
  }

  link(source: string, relation: string, target: string): void {
    this.store.run("INSERT OR IGNORE INTO edge VALUES (?, ?, ?)", source, relation, target);
  }

  linkFiles(source: string, relation: string, files: readonly string[]): void {
    for (const file of files) {
      const relative: string | null = this.tryRepoPath(file);
      if (relative === null) continue;
      this.ensure(entityId("file", relative), "file", relative);
      this.link(source, relation, entityId("file", relative));
    }
  }

  drop(id: string): void {
    this.store.run("DELETE FROM entity WHERE id = ?", id);
    this.search.remove(id);
  }

  factIdsAbout(entities: readonly string[]): number[] {
    return this.store
      .all(
        "SELECT a.fact FROM json_each(?) j JOIN about a ON a.entity = j.value " +
          "ORDER BY j.key, a.fact",
        JSON.stringify(entities),
      )
      .map((row) => numberAt(row, "fact"));
  }

  neighbours(entity: string): string[] {
    const { kind } = splitId(entity);
    if (kind === "file") {
      const tasks: string[] = this.store
        .all(
          "SELECT DISTINCT src FROM edge WHERE dst = ? AND rel IN ('touches', 'changed') " +
            "ORDER BY src",
          entity,
        )
        .map((row) => textAt(row, "src"));
      return [...tasks, ...tasks.map((task) => entityId("feature", featureOf(task)))];
    }
    if (kind !== "feature") return [];
    return this.store
      .all("SELECT dst FROM edge WHERE src = ? AND rel != 'briefed'", entity)
      .map((row) => textAt(row, "dst"));
  }

  aboutOf(fact: number): AboutName[] {
    return this.store.all(ABOUT_OF_FACT_SQL, fact).map(aboutNameOf);
  }

  labelsOf(fact: number): string[] {
    return this.aboutOf(fact).map(aboutLabel);
  }

  title(id: string): string | null {
    const row = this.store.get("SELECT name FROM entity WHERE id = ?", id);
    return row ? textAt(row, "name") : null;
  }

  labelOf(id: string): string {
    return aboutLabel({ entity: id, line: null, name: this.title(id) });
  }
}
