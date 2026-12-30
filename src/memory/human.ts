import type { FactRow } from "../core/wire.ts";
import type { Entities, ResolvedEntity } from "./entities.ts";
import { Facts } from "./facts.ts";
import type { HashOf } from "./file_hashes.ts";
import type { MemoryStore } from "./memory_store.ts";
import { type FactState, HASHED_SOURCES, splitId, type WriteOutcome } from "./model.ts";
import type { Notes } from "./notes.ts";
import {
  type AboutName,
  aboutLabel,
  aboutNameOf,
  type FactRecord,
  factRecordOf,
  numberAt,
  type SqlRow,
  textAt,
} from "./rows.ts";

const OVERVIEW_TOP_THINGS: number = 5;

interface VaultFact {
  id: number;
  text: string;
  kind: string;
  source: string;
  at: number;
  state: FactState;
  until: number | null;
  why: string | null;
}

interface VaultLink {
  rel: string;
  to: string;
  label: string;
}

export interface VaultEntity {
  id: string;
  kind: string;
  name: string;
  facts: VaultFact[];
  links: VaultLink[];
}

interface Vault {
  entities: VaultEntity[];
  notes: string | null;
}

interface EntityLink {
  readonly rel: string;
  readonly other: string;
}

function grouped<T>(
  rows: readonly SqlRow[],
  keyOf: (row: SqlRow) => string | number,
  itemOf: (row: SqlRow) => T,
): Map<string | number, T[]> {
  const groups: Map<string | number, T[]> = new Map();
  for (const row of rows) {
    const key: string | number = keyOf(row);
    const group: T[] = groups.get(key) ?? [];
    group.push(itemOf(row));
    groups.set(key, group);
  }
  return groups;
}

function vaultFactOf(record: FactRecord): VaultFact {
  const { id, text, kind, source, state, until, why } = record;
  return { id, text, kind, source, at: record.at, state, until, why };
}

export class HumanMemory {
  private readonly store: MemoryStore;
  private readonly entities: Entities;
  private readonly notes: Notes;
  private readonly facts: Facts;

  constructor(store: MemoryStore, entities: Entities, notes: Notes, facts: Facts) {
    this.store = store;
    this.entities = entities;
    this.notes = notes;
    this.facts = facts;
  }

  overview(): string {
    const lines: string[] = [this.overviewHead()];
    const top: string[] = this.store
      .all(
        "SELECT a.entity, COUNT(DISTINCT a.fact) AS facts FROM about a " +
          "JOIN fact f ON f.id = a.fact WHERE f.state != 'retired' " +
          "GROUP BY a.entity ORDER BY facts DESC, a.entity LIMIT ?",
        OVERVIEW_TOP_THINGS,
      )
      .map((row) => `${this.entities.labelOf(textAt(row, "entity"))} (${numberAt(row, "facts")})`);
    if (top.length > 0) lines.push(`most current facts: ${top.join(", ")}`);
    const held: string[] = this.unownedRequests();
    if (held.length > 0) lines.push(`waiting: ${held.join("; ")}`);
    lines.push(
      "/memory <file|feature id|topic|#id> shows one · /memory forget <id> [why] · " +
        "/memory keep <id> · /memory apply <n> (a clean-up the memory routine proposed) · " +
        "/memory export (an Obsidian vault)",
    );
    return lines.join("\n");
  }

  private currentFacts(): FactRecord[] {
    return this.store
      .all("SELECT * FROM fact WHERE state != 'retired' ORDER BY at DESC, id DESC")
      .map(factRecordOf);
  }

  private aboutOfCurrentFacts(): Map<string | number, AboutName[]> {
    const rows: SqlRow[] = this.store.all(
      "SELECT a.fact, a.entity, a.line, a.sha, e.name FROM about a " +
        "JOIN fact f ON f.id = a.fact LEFT JOIN entity e ON e.id = a.entity " +
        "WHERE f.state != 'retired' ORDER BY a.rowid",
    );
    return grouped(rows, (row) => numberAt(row, "fact"), aboutNameOf);
  }

  private staleOf(record: FactRecord, about: readonly AboutName[], hashOf: HashOf): string[] {
    return HASHED_SOURCES.includes(record.source)
      ? this.entities.hashes.staleOf(about, hashOf)
      : [];
  }

  private overviewHead(): string {
    const current: FactRecord[] = this.currentFacts();
    if (current.length === 0) return "memory: nothing recorded yet";
    const about = this.aboutOfCurrentFacts();
    const hashOf: HashOf = this.entities.hashes.oncePerFile();
    const countOf = (kind: string): number =>
      current.filter((record) => record.kind === kind).length;
    const stale: number = current.filter(
      (record) => this.staleOf(record, about.get(record.id) ?? [], hashOf).length > 0,
    ).length;
    const waiting: number = current.filter(
      (record) => record.state === "pending" || record.retiring !== null,
    ).length;
    return (
      `memory: ${current.length} current facts (project ${countOf("project")}, ` +
      `reference ${countOf("reference")}, decision ${countOf("decision")}), ` +
      `${stale} changed since written, ${waiting} waiting for a human`
    );
  }

  show(name: string): string {
    const text: string = name.trim();
    const found: ResolvedEntity | null = this.entities.find(text);
    const numbered: RegExpExecArray | null = /^#?(\d+)$/.exec(text);
    if (numbered && (text.startsWith("#") || found === null)) {
      return this.showFact(Number(numbered[1]));
    }
    if (found === null) return `nothing called ${text} in the memory`;
    return this.showEntity(found.entity);
  }

  private showFact(fact: number): string {
    if (!this.facts.has(fact)) return `no fact #${fact}`;
    const about: string[] = this.entities
      .aboutOf(fact)
      .map((named) => `- ${splitId(named.entity).kind} ${aboutLabel(named)}`);
    return [this.factLine(fact), "about:", ...about].join("\n");
  }

  private showEntity(entity: string): string {
    const row: SqlRow = this.store.getRequired(
      "SELECT name, kind FROM entity WHERE id = ?",
      entity,
    );
    const current: string[] = [];
    const retired: string[] = [];
    for (const fact of this.entities.factIdsAbout([entity])) {
      const isRetired: boolean = this.facts.requiredRecord(fact).state === "retired";
      (isRetired ? retired : current).push(`- ${this.factLine(fact)}`);
    }
    const lines: string[] = [`${textAt(row, "name")} (${textAt(row, "kind")})`, ...current];
    if (retired.length > 0) lines.push("retired:", ...retired);
    const links: string = this.linksText(entity);
    if (links) lines.push(`links: ${links}`);
    return lines.join("\n");
  }

  private linksText(entity: string): string {
    const outgoing: string[] = this.store
      .all("SELECT rel, dst FROM edge WHERE src = ? AND rel != 'briefed'", entity)
      .map((row) => `${textAt(row, "rel")} -> ${this.entities.labelOf(textAt(row, "dst"))}`);
    const incoming: string[] = this.store
      .all("SELECT rel, src FROM edge WHERE dst = ? AND rel != 'briefed' ORDER BY rowid", entity)
      .map((row) => `${textAt(row, "rel")} <- ${this.entities.labelOf(textAt(row, "src"))}`);
    return [outgoing, incoming]
      .filter((group) => group.length > 0)
      .map((group) => group.join("; "))
      .join(" · ");
  }

  list(): FactRow[] {
    const about = this.aboutOfCurrentFacts();
    const hashOf: HashOf = this.entities.hashes.oncePerFile();
    return this.currentFacts().map((record) => {
      const named: AboutName[] = about.get(record.id) ?? [];
      return {
        id: record.id,
        text: record.text,
        kind: record.kind,
        source: record.source,
        about: named.map(aboutLabel),
        by: Facts.authorLabel(record.role, record.feature),
        at: record.at,
        confirmed: record.confirmed,
        stale: this.staleOf(record, named, hashOf),
        waiting: record.state === "pending" || record.retiring !== null,
        briefed: record.timesBriefed,
        passed: record.passedAfterBrief,
        rejected: record.rejectedAfterBrief,
      };
    });
  }

  private factLine(fact: number): string {
    const tally: string = this.facts.tally(fact);
    const line: string = this.facts.describe(fact);
    return tally ? `${line} · ${tally}` : line;
  }

  unownedRequests(): string[] {
    return this.facts
      .unowned()
      .map(
        ({ fact, text, request }) =>
          `retire #${fact} "${text}": ${request.why} (asked by ${request.by})`,
      );
  }

  forget(fact: number, why: string): WriteOutcome {
    return this.store.transaction(() => this.facts.humanClose(fact, why));
  }

  declineRetirement(fact: number): string {
    const kept: boolean = this.store.transaction(() => this.facts.declineRetirement(fact));
    return kept ? `#${fact} stays` : `#${fact} is not waiting to be retired`;
  }

  deleteFact(fact: number): WriteOutcome {
    return this.store.transaction(() => {
      if (!this.facts.has(fact)) return { id: null, done: false, text: `no fact #${fact}` };
      this.facts.erase(fact);
      return { id: fact, done: true, text: `deleted #${fact}` };
    });
  }

  vault(): Vault {
    this.notes.sync();
    const rows: SqlRow[] = this.store.all("SELECT id, kind, name FROM entity");
    const names: Map<string, string> = new Map(
      rows.map((row) => [textAt(row, "id"), textAt(row, "name")]),
    );
    const facts = grouped(
      this.store.all(
        "SELECT a.entity, f.* FROM about a JOIN fact f ON f.id = a.fact ORDER BY f.id",
      ),
      (row) => textAt(row, "entity"),
      (row) => vaultFactOf(factRecordOf(row)),
    );
    const links = this.allLinks();
    const entities: VaultEntity[] = rows.map((row) => {
      const id: string = textAt(row, "id");
      return {
        id,
        kind: textAt(row, "kind"),
        name: textAt(row, "name"),
        facts: facts.get(id) ?? [],
        links: links
          .flatMap((group) => group.get(id) ?? [])
          .map(({ rel, other }) => ({
            rel,
            to: other,
            label: aboutLabel({ entity: other, line: null, name: names.get(other) ?? null }),
          })),
      };
    });
    return { entities, notes: this.notes.folder };
  }

  private allLinks(): Map<string | number, EntityLink[]>[] {
    const outgoing = grouped(
      this.store.all("SELECT src, rel, dst FROM edge WHERE rel != 'briefed' ORDER BY rel, dst"),
      (row) => textAt(row, "src"),
      (row) => ({ rel: textAt(row, "rel"), other: textAt(row, "dst") }),
    );
    const incoming = grouped(
      this.store.all("SELECT src, rel, dst FROM edge WHERE rel != 'briefed' ORDER BY rowid"),
      (row) => textAt(row, "dst"),
      (row) => ({ rel: `<- ${textAt(row, "rel")}`, other: textAt(row, "src") }),
    );
    const shared = grouped(
      this.store.all(
        "SELECT DISTINCT a.entity, b.entity AS other FROM about a JOIN about b " +
          "ON a.fact = b.fact WHERE a.entity != b.entity ORDER BY b.entity",
      ),
      (row) => textAt(row, "entity"),
      (row) => ({ rel: "shares a fact with", other: textAt(row, "other") }),
    );
    return [outgoing, incoming, shared];
  }
}
