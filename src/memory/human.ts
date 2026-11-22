/**
 * What the human sees of the memory and may change: the overview and one thing in detail, the
 * list the web UI shows, the waiting retirements, forgetting and deleting a fact, and what the
 * Obsidian vault is written from.
 */
import type { Entities } from "./entities.ts";
import { Facts } from "./facts.ts";
import {
  type AboutRec,
  type EntityRec,
  type FactRec,
  type FactState,
  type Outcome,
  parts,
  STALE,
} from "./model.ts";
import type { Notes } from "./notes.ts";
import type { Store } from "./store.ts";

/** A fact as the web UI lists it. */
interface FactRow {
  id: number;
  text: string;
  kind: string;
  source: string;
  about: string[];
  by: string;
  at: number;
  confirmed: boolean;
  stale: string[];
  waiting: boolean;
}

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

export class HumanMemory {
  private readonly store: Store;
  private readonly entities: Entities;
  private readonly notes: Notes;
  private readonly ledger: Facts;

  constructor(store: Store, entities: Entities, notes: Notes, ledger: Facts) {
    this.store = store;
    this.entities = entities;
    this.notes = notes;
    this.ledger = ledger;
  }

  /** The memory in three lines: how many facts, which things have most, how to look. */
  overview(): string {
    const live = this.store.all<Pick<FactRec, "id" | "kind" | "source" | "state" | "retiring">>(
      "SELECT id, kind, source, state, retiring FROM fact WHERE state != 'retired'",
    );
    let head: string;
    if (live.length === 0) {
      head = "memory: nothing recorded yet";
    } else {
      const byKind = (k: string) => live.filter((r) => r.kind === k).length;
      const stale = live.filter(
        (r) => STALE.includes(r.source) && this.entities.stale(r.id).length > 0,
      ).length;
      const waiting = live.filter((r) => r.state === "pending" || r.retiring !== null).length;
      head =
        `memory: ${live.length} facts (project ${byKind("project")}, ` +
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
        `most facts: ${top.map((t) => `${this.entities.name(t.entity)} (${t.k})`).join(", ")}`,
      );
    }
    const held = this.waiting();
    if (held.length > 0) lines.push(`waiting: ${held.join("; ")}`);
    lines.push(
      "/memory <file|feature id|topic|#id> shows one · /memory forget <id> [why] · " +
        "/memory keep <id> · /memory apply <n> (a clean-up the memory routine proposed) · " +
        "/memory export (an Obsidian vault)",
    );
    return lines.join("\n");
  }

  /** One fact with everything it is about, or one thing with its facts (the closed ones apart, as history) and its links. */
  show(name: string): string {
    const text = name.trim();
    const found = this.entities.find(text); // a path outside the repo: no such entity
    const m = /^#?(\d+)$/.exec(text);
    if (m && (text.startsWith("#") || found === null)) {
      const fact = Number(m[1]);
      if (!this.ledger.has(fact)) return `no fact #${fact}`;
      const about = this.store
        .all<Pick<AboutRec, "entity" | "line"> & Pick<EntityRec, "name">>(
          "SELECT a.entity, a.line, e.name FROM about a " +
            "LEFT JOIN entity e ON e.id = a.entity WHERE a.fact = ? ORDER BY a.rowid",
          fact,
        )
        .map((a) => `- ${parts(a.entity).kind} ${this.entities.label(a.entity, a.line, a.name)}`);
      return [this.ledger.line(fact), "about:", ...about].join("\n");
    }
    if (found === null) return `nothing called ${text} in the memory`;
    const target = found[0];
    const entity = this.store.one<Pick<EntityRec, "name" | "kind">>(
      "SELECT name, kind FROM entity WHERE id = ?",
      target,
    );
    const live: string[] = [];
    const gone: string[] = [];
    for (const fact of this.entities.about([target])) {
      (this.ledger.state(fact) !== "retired" ? live : gone).push(this.ledger.line(fact));
    }
    const out = [`${entity.name} (${entity.kind})`, ...live.map((ln) => `- ${ln}`)];
    if (gone.length > 0) out.push("retired:", ...gone.map((ln) => `- ${ln}`));
    const outLinks = this.store
      .all<{ rel: string; dst: string }>("SELECT rel, dst FROM edge WHERE src = ?", target)
      .map((e) => `${e.rel} -> ${this.entities.name(e.dst)}`);
    const inLinks = this.store
      .all<{ src: string; rel: string }>("SELECT src, rel FROM edge WHERE dst = ?", target)
      .map((e) => `${e.rel} <- ${this.entities.name(e.src)}`);
    if (outLinks.length > 0 || inLinks.length > 0) {
      const groups = [outLinks, inLinks].filter((g) => g.length > 0).map((g) => g.join("; "));
      out.push(`links: ${groups.join(" · ")}`);
    }
    return out.join("\n");
  }

  /** The facts that are not retired, newest first, as the web UI lists it. */
  facts(): FactRow[] {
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
        >
      >(
        "SELECT id, text, kind, source, role, feature, at, state, retiring, confirmed " +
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
        stale: STALE.includes(f.source) ? this.entities.stale(f.id) : [],
        waiting: f.state === "pending" || f.retiring !== null,
      }));
  }

  /** The retirements no feature owns any more, which only a human can settle. */
  waiting(): string[] {
    return this.ledger
      .asks("", null, true)
      .map(({ fact, text, ask }) => `retire #${fact} "${text}": ${ask.why} (asked by ${ask.by})`);
  }

  /** Close a fact now, whatever its state: the human's word needs no gate. A feature's request to retire it is carried out, and the fact that replaces it is confirmed. */
  forget(fact: number, why: string): Outcome {
    return this.store.tx(() => this.ledger.humanClose(fact, why));
  }

  /** The human declines a waiting retirement: the fact stays. */
  keep(fact: number): string {
    const cur = this.store.tx(() =>
      this.store.run("UPDATE fact SET retiring = NULL WHERE id = ? AND retiring IS NOT NULL", fact),
    );
    return cur.changes > 0 ? `#${fact} stays` : `#${fact} is not waiting to be retired`;
  }

  /** Delete a fact for good, with what it is about and its search entry. */
  rm(fact: number): Outcome {
    return this.store.tx(() => {
      if (!this.ledger.has(fact)) return { id: null, done: false, text: `no fact #${fact}` };
      this.ledger.erase(fact);
      return { id: fact, done: true, text: `deleted #${fact}` };
    });
  }

  /** Everything the Obsidian vault is written from: each entity with its facts and links (notes of the auto memory brought up to date first). */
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
      ...this.store
        .all<{ rel: string; dst: string }>("SELECT rel, dst FROM edge WHERE src = ?", entity)
        .map((e) => ({ rel: e.rel, to: e.dst })),
      ...this.store
        .all<{ src: string; rel: string }>("SELECT src, rel FROM edge WHERE dst = ?", entity)
        .map((e) => ({ rel: `<- ${e.rel}`, to: e.src })),
      ...this.store
        .all<Pick<AboutRec, "entity">>(
          "SELECT DISTINCT b.entity FROM about a JOIN about b ON a.fact = b.fact " +
            "WHERE a.entity = ? AND b.entity != ? ORDER BY b.entity",
          entity,
          entity,
        )
        .map((e) => ({ rel: "shares a fact with", to: e.entity })),
    ];
    return links.map((l) => ({ ...l, label: this.entities.name(l.to) }));
  }
}
