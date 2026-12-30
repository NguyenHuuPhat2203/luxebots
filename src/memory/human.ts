/**
 * What the human sees of the memory and may change: the overview and one thing in detail, the
 * list the web UI shows, the retirement requests only a human can settle, forgetting and
 * deleting a fact, and what the Obsidian vault is written from. A fact is `kept` (approved),
 * `pending` (waits for a gate) or retired; "current" is both of the first two.
 */

import type { FactRow } from "../core/wire.ts";
import type { Entities } from "./entities.ts";
import { Facts } from "./facts.ts";
import type { MemoryStore } from "./memory_store.ts";
import {
  type AboutRec,
  type EntityRec,
  type FactRec,
  type FactState,
  HASHED_SOURCES,
  splitId,
  type WriteOutcome,
} from "./model.ts";
import type { Notes } from "./notes.ts";

/** A fact as a page of the vault shows it. */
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

/** A link from an entity to another, with the other's shown name. */
interface VaultLink {
  rel: string;
  to: string;
  label: string;
}

/** An entity with its facts and links, for the vault. */
export interface VaultEntity {
  id: string;
  kind: string;
  name: string;
  facts: VaultFact[];
  links: VaultLink[];
}

/** What the vault is written from: every entity, and the folder of the notes it copies. */
interface Vault {
  entities: VaultEntity[];
  notes: string | null;
}

/** A link of an entity: how it is called and the entity at its other end. */
interface Edge {
  rel: string;
  other: string;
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

  /** The memory in a few lines: how many current facts, which things have most, how to look. */
  overview(): string {
    const current = this.store.all<Pick<FactRec, "id" | "kind" | "source" | "state" | "retiring">>(
      "SELECT id, kind, source, state, retiring FROM fact WHERE state != 'retired'",
    );
    let head: string;
    if (current.length === 0) {
      head = "memory: nothing recorded yet";
    } else {
      const byKind = (k: string) => current.filter((r) => r.kind === k).length;
      const stale = current.filter(
        (r) => HASHED_SOURCES.includes(r.source) && this.entities.stale(r.id).length > 0,
      ).length;
      const waiting = current.filter((r) => r.state === "pending" || r.retiring !== null).length;
      head =
        `memory: ${current.length} current facts (project ${byKind("project")}, ` +
        `reference ${byKind("reference")}, decision ${byKind("decision")}), ` +
        `${stale} changed since written, ${waiting} waiting for a human`;
    }
    const lines = [head];
    const top = this.store.all<{ entity: string; k: number }>(
      "SELECT a.entity, COUNT(DISTINCT a.fact) AS k FROM about a " +
        "JOIN fact f ON f.id = a.fact WHERE f.state != 'retired' " +
        "GROUP BY a.entity ORDER BY k DESC, a.entity LIMIT 5",
    );
    if (top.length > 0) {
      lines.push(
        `most current facts: ${top.map((t) => `${this.entities.shown(t.entity)} (${t.k})`).join(", ")}`,
      );
    }
    const held = this.unownedRequests();
    if (held.length > 0) lines.push(`waiting: ${held.join("; ")}`);
    lines.push(
      "/memory <file|feature id|topic|#id> shows one · /memory forget <id> [why] · " +
        "/memory keep <id> · /memory apply <n> (a clean-up the memory routine proposed) · " +
        "/memory export (an Obsidian vault)",
    );
    return lines.join("\n");
  }

  /** One fact with everything it is about, or one thing with its current facts (the retired ones apart, as history) and its links. */
  show(name: string): string {
    const text = name.trim();
    const found = this.entities.find(text); // a path outside the repo: no such entity
    const m = /^#?(\d+)$/.exec(text);
    if (m && (text.startsWith("#") || found === null)) {
      const fact = Number(m[1]);
      if (!this.facts.has(fact)) return `no fact #${fact}`;
      const about = this.entities
        .aboutOf(fact)
        .map((a) => `- ${splitId(a.entity).kind} ${this.entities.label(a.entity, a.line, a.name)}`);
      return [this.line(fact), "about:", ...about].join("\n");
    }
    if (found === null) return `nothing called ${text} in the memory`;
    const target = found[0];
    const entity = this.store.one<Pick<EntityRec, "name" | "kind">>(
      "SELECT name, kind FROM entity WHERE id = ?",
      target,
    );
    const current: string[] = [];
    const gone: string[] = [];
    for (const fact of this.entities.about([target])) {
      (this.facts.state(fact) !== "retired" ? current : gone).push(this.line(fact));
    }
    const out = [`${entity.name} (${entity.kind})`, ...current.map((ln) => `- ${ln}`)];
    if (gone.length > 0) out.push("retired:", ...gone.map((ln) => `- ${ln}`));
    const outLinks = this.outEdges(target).map(
      (e) => `${e.rel} -> ${this.entities.shown(e.other)}`,
    );
    const inLinks = this.inEdges(target).map((e) => `${e.rel} <- ${this.entities.shown(e.other)}`);
    if (outLinks.length > 0 || inLinks.length > 0) {
      const groups = [outLinks, inLinks].filter((g) => g.length > 0).map((g) => g.join("; "));
      out.push(`links: ${groups.join(" · ")}`);
    }
    return out.join("\n");
  }

  /** The current facts (kept and waiting for a gate; not the retired ones), newest first, as the web UI lists it. */
  list(): FactRow[] {
    return this.store
      .all<
        Pick<
          FactRec,
          | "id"
          | "text"
          | "kind"
          | "source"
          | "role"
          | "feature"
          | "at"
          | "state"
          | "retiring"
          | "confirmed"
          | "briefed"
          | "passed"
          | "rejected"
        >
      >(
        "SELECT id, text, kind, source, role, feature, at, state, retiring, confirmed, " +
          "briefed, passed, rejected " +
          "FROM fact WHERE state != 'retired' ORDER BY at DESC, id DESC",
      )
      .map((f) => ({
        id: f.id,
        text: f.text,
        kind: f.kind,
        source: f.source,
        about: this.entities.names(f.id),
        by: Facts.by(f.role, f.feature),
        at: f.at,
        confirmed: Boolean(f.confirmed),
        stale: HASHED_SOURCES.includes(f.source) ? this.entities.stale(f.id) : [],
        waiting: f.state === "pending" || f.retiring !== null,
        briefed: f.briefed,
        passed: f.passed,
        rejected: f.rejected,
      }));
  }

  /** A fact as `/memory` shows it: its line, and once a brief carried it what the answers after the briefs say (`Facts.tally`). */
  private line(fact: number): string {
    const tally = this.facts.tally(fact);
    return tally ? `${this.facts.line(fact)} · ${tally}` : this.facts.line(fact);
  }

  /** The retirement requests no feature owns any more, which only a human can settle. */
  unownedRequests(): string[] {
    return this.facts
      .unowned()
      .map(
        ({ fact, text, request }) =>
          `retire #${fact} "${text}": ${request.why} (asked by ${request.by})`,
      );
  }

  /** Close a fact now, whatever its state: the human's word needs no gate. A feature's request to retire it is carried out, and the fact that replaces it is confirmed. */
  forget(fact: number, why: string): WriteOutcome {
    return this.store.tx(() => this.facts.humanClose(fact, why));
  }

  /** The human declines a retirement request: the fact stays. */
  keep(fact: number): string {
    const kept = this.store.tx(() => this.facts.keep(fact));
    return kept ? `#${fact} stays` : `#${fact} is not waiting to be retired`;
  }

  /** Delete a fact for good, with what it is about and its search entry. */
  rm(fact: number): WriteOutcome {
    return this.store.tx(() => {
      if (!this.facts.has(fact)) return { id: null, done: false, text: `no fact #${fact}` };
      this.facts.erase(fact);
      return { id: fact, done: true, text: `deleted #${fact}` };
    });
  }

  /** Everything the Obsidian vault is written from: each entity with its facts and links. It writes too: the notes of the auto memory are brought up to date first (`notes.sync`). */
  vault(): Vault {
    this.notes.sync();
    const entities = this.store
      .all<Pick<EntityRec, "id" | "kind" | "name">>("SELECT id, kind, name FROM entity")
      .map((e) => ({
        id: e.id,
        kind: e.kind,
        name: e.name,
        facts: this.entities.about([e.id]).map((f) => this.vaultFact(f)),
        links: this.links(e.id),
      }));
    return { entities, notes: this.notes.folder };
  }

  private vaultFact(fact: number): VaultFact {
    return this.store.one<VaultFact>(
      "SELECT id, text, kind, source, at, state, until, why FROM fact WHERE id = ?",
      fact,
    );
  }

  /** What an entity links to, what links to it, and what shares a fact with it. */
  private links(entity: string): VaultLink[] {
    const links = [
      ...this.outEdges(entity).map((e) => ({ rel: e.rel, to: e.other })),
      ...this.inEdges(entity).map((e) => ({ rel: `<- ${e.rel}`, to: e.other })),
      ...this.store
        .all<Pick<AboutRec, "entity">>(
          "SELECT DISTINCT b.entity FROM about a JOIN about b ON a.fact = b.fact " +
            "WHERE a.entity = ? AND b.entity != ? ORDER BY b.entity",
          entity,
          entity,
        )
        .map((e) => ({ rel: "shares a fact with", to: e.entity })),
    ];
    return links.map((l) => ({ ...l, label: this.entities.shown(l.to) }));
  }

  /** The links from an entity, with the entity each leads to. */
  private outEdges(entity: string): Edge[] {
    return this.store.all<Edge>(
      "SELECT rel, dst AS other FROM edge WHERE src = ? AND rel != 'briefed'",
      entity,
    );
  }

  /** The links to an entity, with the entity each comes from. */
  private inEdges(entity: string): Edge[] {
    return this.store.all<Edge>(
      "SELECT rel, src AS other FROM edge WHERE dst = ? AND rel != 'briefed'",
      entity,
    );
  }
}
