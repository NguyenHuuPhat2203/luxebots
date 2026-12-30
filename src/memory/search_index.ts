import type { MemoryStore } from "./memory_store.ts";
import { aliasesOf, searchKeys, splitId, unique, wordsOf } from "./model.ts";
import { aboutLabel, aboutNameOf, type SqlRow, textAt } from "./rows.ts";

const MAX_QUERY_WORDS: number = 12;

export const ABOUT_OF_FACT_SQL: string =
  "SELECT a.entity, a.line, a.sha, e.name FROM about a " +
  "LEFT JOIN entity e ON e.id = a.entity WHERE a.fact = ? ORDER BY a.rowid";

export function ftsQueryOf(text: string): string | null {
  const words: string[] = unique(wordsOf(text)).slice(0, MAX_QUERY_WORDS);
  return words.map((word) => `"${word}"`).join(" OR ") || null;
}

export class SearchIndex {
  private readonly store: MemoryStore;

  constructor(store: MemoryStore) {
    this.store = store;
  }

  private put(ref: string, body: string): void {
    this.remove(ref);
    const { lastRowId } = this.store.run("INSERT INTO search (ref, body) VALUES (?, ?)", ref, body);
    this.store.run("INSERT INTO search_ref (ref, row) VALUES (?, ?)", ref, lastRowId);
  }

  remove(ref: string): void {
    this.store.run(
      "DELETE FROM search WHERE rowid = (SELECT row FROM search_ref WHERE ref = ?) AND ref = ?",
      ref,
      ref,
    );
    this.store.run("DELETE FROM search_ref WHERE ref = ?", ref);
  }

  indexEntity(id: string): void {
    const row: SqlRow = this.store.getRequired(
      "SELECT name, aliases, body FROM entity WHERE id = ?",
      id,
    );
    const aliases: string[] = aliasesOf(textAt(row, "aliases"));
    this.put(id, [textAt(row, "name"), ...aliases, textAt(row, "body")].join(" "));
  }

  indexFact(fact: number): void {
    const text: string = textAt(
      this.store.getRequired("SELECT text FROM fact WHERE id = ?", fact),
      "text",
    );
    const about = this.store.all(ABOUT_OF_FACT_SQL, fact).map(aboutNameOf);
    const files: string[] = about
      .map((named) => splitId(named.entity))
      .filter((parts) => parts.kind === "file")
      .map((parts) => parts.rest);
    this.put(
      `fact:${fact}`,
      [text, ...about.map(aboutLabel), ...searchKeys(text, files)].join(" "),
    );
  }

  refs(ftsQuery: string, limit: number): string[] {
    return this.store
      .all(
        "SELECT ref FROM search WHERE search MATCH ? ORDER BY bm25(search) LIMIT ?",
        ftsQuery,
        limit,
      )
      .map((row) => textAt(row, "ref"));
  }

  factIds(ftsQuery: string, limit: number): number[] {
    return this.store
      .all(
        "SELECT ref FROM search WHERE search MATCH ? AND ref LIKE 'fact:%' " +
          "ORDER BY bm25(search) LIMIT ?",
        ftsQuery,
        limit,
      )
      .map((row) => Number(splitId(textAt(row, "ref")).rest));
  }
}
