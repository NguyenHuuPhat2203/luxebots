import { DatabaseSync, type StatementSync } from "node:sqlite";
import { readJson, writeJson } from "../std/compat.ts";
import { asEventKind, type FeatureEvent } from "./state.ts";

interface Link {
  chat: string;
  editor: boolean;
}

interface LinksFile {
  order: string[];
  of: Record<string, Link>;
}

const NO_LINKS: LinksFile = { order: [], of: {} };

function isLinksFile(value: unknown): value is LinksFile {
  if (typeof value !== "object" || value === null) return false;
  if (!("order" in value && "of" in value)) return false;
  return Array.isArray(value.order) && typeof value.of === "object" && value.of !== null;
}

function readLinks(file: string): LinksFile {
  const value = readJson<unknown>(file, NO_LINKS);
  if (!isLinksFile(value)) throw new Error(`${file}: not a list of feature links`);
  return value;
}

export class FeatureChats {
  private readonly path: string | null;
  private readonly byFeature: Map<string, Link> = new Map();

  constructor(file: string | null = null) {
    this.path = file;
    if (file === null) return;
    const saved = readLinks(file);
    for (const featureId of saved.order.toReversed()) {
      const link = saved.of[featureId];
      if (link) this.byFeature.set(featureId, link);
    }
  }

  touch(chat: string, featureId: string, editor: boolean): void {
    this.byFeature.delete(featureId);
    this.byFeature.set(featureId, { chat, editor });
    this.save();
  }

  web(featureId: string): void {
    const link = this.byFeature.get(featureId);
    if (link) {
      link.editor = false;
      this.save();
    }
  }

  features(chat: string): string[] {
    return this.latestFirst().filter((featureId) => this.byFeature.get(featureId)?.chat === chat);
  }

  chat(featureId: string): string | null {
    return this.byFeature.get(featureId)?.chat ?? null;
  }

  editor(featureId: string): string | null {
    const link = this.byFeature.get(featureId);
    return link?.editor ? link.chat : null;
  }

  private latestFirst(): string[] {
    return [...this.byFeature.keys()].reverse();
  }

  private save(): void {
    if (this.path === null) return;
    writeJson(this.path, { order: this.latestFirst(), of: Object.fromEntries(this.byFeature) });
  }
}

const SCHEMA =
  "CREATE TABLE IF NOT EXISTS events (" +
  " id INTEGER PRIMARY KEY, feature_id TEXT NOT NULL, kind TEXT NOT NULL," +
  " payload TEXT NOT NULL," +
  " at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')));" +
  "CREATE INDEX IF NOT EXISTS events_feature ON events(feature_id, id)";

interface Version {
  count: number;
  lastId: number;
}

interface Statements {
  readonly append: StatementSync;
  readonly load: StatementSync;
  readonly versions: StatementSync;
  readonly spans: StatementSync;
  readonly delete: StatementSync;
}

function prepare(database: DatabaseSync): Statements {
  return {
    append: database.prepare("INSERT INTO events(feature_id, kind, payload) VALUES (?, ?, ?)"),
    load: database.prepare("SELECT kind, payload FROM events WHERE feature_id = ? ORDER BY id"),
    versions: database.prepare(
      "SELECT feature_id AS featureId, COUNT(*) AS count, MAX(id) AS lastId" +
        " FROM events GROUP BY 1 ORDER BY MIN(id)",
    ),
    spans: database.prepare(
      "SELECT feature_id AS featureId, MIN(strftime('%s', at)) AS firstAt," +
        " MAX(strftime('%s', at)) AS lastAt FROM events GROUP BY 1",
    ),
    delete: database.prepare("DELETE FROM events WHERE feature_id = ?"),
  };
}

function textColumn(row: Record<string, unknown>, column: string): string {
  const value = row[column];
  if (typeof value !== "string") throw new Error(`events: ${column} is not text`);
  return value;
}

export class EventStore {
  private readonly statements: Statements;
  private readonly versions: Map<string, Version>;

  constructor(file: string = ":memory:") {
    const database = new DatabaseSync(file);
    database.exec(SCHEMA);
    this.statements = prepare(database);
    this.versions = new Map(
      this.statements.versions
        .all()
        .map((row) => [
          textColumn(row, "featureId"),
          { count: Number(row.count), lastId: Number(row.lastId) },
        ]),
    );
  }

  append(event: FeatureEvent): void {
    const { featureId, kind, payload } = event;
    const { lastInsertRowid } = this.statements.append.run(
      featureId,
      kind,
      JSON.stringify(payload),
    );
    const count = (this.versions.get(featureId)?.count ?? 0) + 1;
    this.versions.set(featureId, { count, lastId: Number(lastInsertRowid) });
  }

  load(featureId: string): FeatureEvent[] {
    return this.statements.load.all(featureId).map((row) => ({
      featureId,
      kind: asEventKind(row.kind),
      payload: JSON.parse(textColumn(row, "payload")),
    }));
  }

  featureIds(): string[] {
    return [...this.versions.keys()];
  }

  mark(featureId: string): [number, number] {
    const version = this.versions.get(featureId);
    return version ? [version.count, version.lastId] : [0, 0];
  }

  spans(): Map<string, [number, number]> {
    return new Map(
      this.statements.spans
        .all()
        .map((row) => [textColumn(row, "featureId"), [Number(row.firstAt), Number(row.lastAt)]]),
    );
  }

  delete(featureId: string): void {
    this.statements.delete.run(featureId);
    this.versions.delete(featureId);
  }
}
