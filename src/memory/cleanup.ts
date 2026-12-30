/**
 * The clean-up: what a routine finds in the memory without a model (`lint`), what a model
 * proposes from it, and what the human applies one by one.
 */
import { textOf } from "../std/compat.ts";
import type { Entities } from "./entities.ts";
import type { Facts } from "./facts.ts";
import type { MemoryStore } from "./memory_store.ts";
import {
  type AboutRec,
  aliasesOf,
  Caller,
  type EntityRec,
  type FactRec,
  HASHED_SOURCES,
  MAX_TEXT,
  normalizeName,
  splitId,
  unique,
  wordsOf,
} from "./model.ts";
import type { Notes } from "./notes.ts";

const MAX_PROPOSALS = 10;
const UNUSED_DAYS = 30; // an unconfirmed fact nobody read in this long is lint's `unused`
const CROWDED = 15; // kept facts about one thing beyond which lint calls it crowded
const SIMILAR = 0.8; // Jaccard of two facts' words from which lint calls them duplicates
const CONTEXT_LINES = 60; // facts a clean-up run's model is shown
const OFTEN_BRIEFED = 4; // briefs from which lint reads a fact's answers
const OFTEN_REJECTED = 3; // rejections after its briefs from which lint flags it, when they outnumber the passes

/** Edit distance between two names (insert, delete, change one letter), for topics that may be one thing spelt twice. */
export function distance(a: string, b: string): number {
  const xs = Array.from(a);
  const ys = Array.from(b);
  const row = Array.from({ length: ys.length + 1 }, (_, i) => i);
  xs.forEach((ca, i0) => {
    let prev = row[0];
    row[0] = i0 + 1;
    ys.forEach((cb, j0) => {
      const j = j0 + 1;
      const cur = row[j];
      row[j] = Math.min(row[j] + 1, row[j - 1] + 1, prev + (ca !== cb ? 1 : 0));
      prev = cur;
    });
  });
  return row[row.length - 1];
}

/** The share of their words two sets have in common (Jaccard); 0 when neither has any. */
export function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  const union = new Set([...a, ...b]);
  if (union.size === 0) return 0;
  return [...a].filter((w) => b.has(w)).length / union.size;
}

/** What lint compares of a fact: its words, and its text as a name. */
interface Gist {
  words: ReadonlySet<string>;
  norm: string;
}

export function gistOf(text: string): Gist {
  return { words: new Set(wordsOf(text)), norm: normalizeName(text) };
}

/** Whether lint calls two facts duplicates: the same text, or words that overlap enough. */
export function isDuplicate(a: Gist, b: Gist): boolean {
  return a.norm === b.norm || jaccard(a.words, b.words) >= SIMILAR;
}

/** Whether lint calls two topic names (as `norm` spells them) possibly one: one holds the other, or one slip apart. */
export function isClose(x: string, y: string): boolean {
  return y.includes(x) || x.includes(y) || distance(x, y) <= 2;
}

/** What a proposal holds besides its ids: why, and for a rewrite the text. */
interface ProposalText {
  why: string;
  text: string;
}

/** A clean-up the model proposed: retire facts, rewrite them as one, or merge two topics into one. */
type Proposal =
  | (ProposalText & { op: "retire"; ids: number[] })
  | (ProposalText & { op: "rewrite"; ids: number[] })
  | (ProposalText & { op: "merge"; ids: [string, string] });

/** A row of the `proposal` table. */
interface ProposalRow {
  op: string;
  ids: string;
  text: string | null;
  why: string;
}

/** The proposal a stored row holds (what `propose` wrote: its ids as JSON). */
function proposalOf(row: ProposalRow): Proposal {
  const said = { why: row.why, text: row.text ?? "" };
  if (row.op === "merge")
    return { ...said, op: "merge", ids: JSON.parse(row.ids) as [string, string] };
  return {
    ...said,
    op: row.op === "rewrite" ? "rewrite" : "retire",
    ids: JSON.parse(row.ids) as number[],
  };
}

function proposalTargetsText(p: Proposal): string {
  return p.op === "merge" ? p.ids.join(" | ") : p.ids.map((i) => `#${i}`).join(" ");
}

/** Python's `str(v or "")`. */
function pythonTruthyText(v: unknown): string {
  const empty =
    v === null ||
    v === undefined ||
    v === false ||
    v === 0 ||
    v === "" ||
    (Array.isArray(v) && v.length === 0) ||
    (typeof v === "object" && !Array.isArray(v) && Object.keys(v as object).length === 0);
  return empty ? "" : textOf(v);
}

/** What lint reads of a kept fact; `lastUsed` is when it was last read, else when it was written. */
type KeptFact = Pick<
  FactRec,
  "id" | "text" | "source" | "confirmed" | "briefed" | "passed" | "rejected"
> & { lastUsed: number };

/** What lint found: the line a model reads, and the facts and entities (ids) the line is about. */
export interface Finding {
  line: string;
  facts: number[];
  entities: string[];
}

export class MemoryCleanUp {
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

  /**
   * What looks wrong in the memory, found without a model: stale and duplicate facts, topics
   * that may be one, facts nobody read, facts often handed to runs that were then rejected,
   * retirement requests waiting for a human, things with too many facts, and auto-memory notes
   * that hold something about code. Only kept facts are looked at. Each line starts with its
   * kind (or with the fact it is about), so a model (or a human) can act on it; with it go the
   * facts and entities it is about. It writes too: the notes of the auto memory are brought up
   * to date first (`notes.sync`).
   */
  lint(): Finding[] {
    this.notes.sync();
    const kept = this.store.all<KeptFact>(
      "SELECT id, text, source, confirmed, briefed, passed, rejected, " +
        "COALESCE(used_at, at) AS lastUsed FROM fact WHERE state = 'kept' ORDER BY id",
    );
    const byEntity = this.keptByEntity(new Set(kept.map((f) => f.id)));
    return [
      ...this.staleLines(kept),
      ...this.duplicates(kept, byEntity),
      ...this.closeTopics(),
      ...this.unused(kept),
      ...this.rejectedAfter(kept),
      ...this.waitingLines(),
      ...this.crowded(byEntity),
      ...this.noteMentions(),
    ];
  }

  /** The kept facts about each entity, in the order of their ids. */
  private keptByEntity(kept: ReadonlySet<number>): Map<string, number[]> {
    const byEntity = new Map<string, number[]>();
    for (const a of this.store.all<Pick<AboutRec, "fact" | "entity">>(
      "SELECT fact, entity FROM about ORDER BY fact",
    )) {
      if (kept.has(a.fact)) {
        const list = byEntity.get(a.entity) ?? [];
        list.push(a.fact);
        byEntity.set(a.entity, list);
      }
    }
    return byEntity;
  }

  private staleLines(kept: readonly KeptFact[]): Finding[] {
    const out: Finding[] = [];
    for (const f of kept) {
      if (HASHED_SOURCES.includes(f.source)) {
        const stale = this.entities.stale(f.id);
        if (stale.length > 0) {
          out.push({ line: `stale #${f.id}: ${stale.join("; ")}`, facts: [f.id], entities: [] });
        }
      }
    }
    return out;
  }

  private duplicates(
    kept: readonly KeptFact[],
    byEntity: ReadonlyMap<string, number[]>,
  ): Finding[] {
    const gists = new Map<number, Gist>(kept.map((f) => [f.id, gistOf(f.text)]));
    const pairs = new Map<string, [number, number]>();
    // ponytail: pairwise per entity, O(k²) of its k facts
    for (const facts of byEntity.values()) {
      facts.forEach((a, i) => {
        for (const b of facts.slice(i + 1)) {
          const x = gists.get(a);
          const y = gists.get(b);
          if (x && y && isDuplicate(x, y)) pairs.set(`${a},${b}`, [a, b]);
        }
      });
    }
    const sorted = [...pairs.values()].sort((p, q) => p[0] - q[0] || p[1] - q[1]);
    return sorted.map(([a, b]) => ({ line: `duplicate #${a} #${b}`, facts: [a, b], entities: [] }));
  }

  private closeTopics(): Finding[] {
    const out: Finding[] = [];
    const topics = this.store.all<Pick<EntityRec, "id" | "name">>(
      "SELECT id, name FROM entity WHERE kind = 'topic' ORDER BY id",
    );
    topics.forEach((x, i) => {
      for (const y of topics.slice(i + 1)) {
        if (isClose(splitId(x.id).rest, splitId(y.id).rest)) {
          out.push({
            line: `close topics ${x.name} | ${y.name}`,
            facts: [],
            entities: [x.id, y.id],
          });
        }
      }
    });
    return out;
  }

  private unused(kept: readonly KeptFact[]): Finding[] {
    const cutoff = this.store.now() - UNUSED_DAYS * 86400;
    return kept
      .filter((f) => !f.confirmed && f.lastUsed < cutoff)
      .map((f) => ({ line: `unused #${f.id}`, facts: [f.id], entities: [] }));
  }

  /** Facts that keep being handed to runs whose work the human then rejects (a correlation, not proof: it says where to look). */
  private rejectedAfter(kept: readonly KeptFact[]): Finding[] {
    return kept
      .filter(
        (f) => f.briefed >= OFTEN_BRIEFED && f.rejected >= OFTEN_REJECTED && f.rejected > f.passed,
      )
      .map((f) => ({
        line:
          `#${f.id} handed to ${f.briefed} runs, ${f.rejected} were rejected after it: ` +
          "read it again, or forget it",
        facts: [f.id],
        entities: [],
      }));
  }

  private waitingLines(): Finding[] {
    return this.facts.unowned().map(({ fact, request }) => ({
      line: `waiting #${fact}: ${request.why}`,
      facts: [fact],
      entities: [],
    }));
  }

  private crowded(byEntity: ReadonlyMap<string, number[]>): Finding[] {
    const out: Finding[] = [];
    for (const [entity, facts] of byEntity) {
      if (facts.length > CROWDED) {
        out.push({
          line: `crowded ${this.entities.shown(entity)}: ${facts.length} kept facts`,
          facts: [],
          entities: [entity],
        });
      }
    }
    return out;
  }

  private noteMentions(): Finding[] {
    const out: Finding[] = [];
    for (const note of this.store.all<Pick<EntityRec, "id">>(
      "SELECT id FROM entity WHERE kind = 'note' ORDER BY id",
    )) {
      const targets = this.store
        .all<{ dst: string }>(
          "SELECT dst FROM edge WHERE src = ? AND rel = 'mentions' ORDER BY dst",
          note.id,
        )
        .map((e) => e.dst);
      if (targets.length > 0) {
        const names = targets.map((t) => this.entities.shown(t));
        out.push({
          line: `note ${splitId(note.id).rest} mentions ${names.join(", ")}`,
          facts: [],
          entities: targets,
        });
      }
    }
    return out;
  }

  /**
   * The lines of the kept facts that lint findings concern, for the model to judge: the facts
   * they name and every fact about the topics of `close topics`, the thing that is `crowded`,
   * and what a `note` mentions (a line that names no fact is of no use to a model that must
   * decide whether two topics are one). At most `CONTEXT_LINES`.
   */
  context(found: readonly Finding[]): string {
    const ids = [
      ...found.flatMap((f) => f.facts),
      ...this.entities.about(found.flatMap((f) => f.entities)),
    ];
    const kept = unique(ids)
      .filter((f) => this.facts.isKept(f))
      .map((f) => this.facts.line(f));
    return kept.slice(0, CONTEXT_LINES).join("\n");
  }

  /** The topic a name stands for, or null (a name that is no topic, or no valid name: a model wrote it). */
  private topic(name: string): string | null {
    const found = normalizeName(name) ? this.entities.find(name) : null;
    return found && splitId(found[0]).kind === "topic" ? found[0] : null;
  }

  /**
   * Keep the clean-up the model proposes, numbered from 1, for the human to `apply` one by one;
   * the earlier proposals are dropped, since the memory moved on. What does not hold (an unknown
   * op, a fact that is not kept, no why) is left out, so what is shown is what `apply` can do.
   * Returns the lines to show.
   */
  propose(proposals: readonly unknown[]): string[] {
    const shown: string[] = [];
    this.store.tx(() => {
      this.store.run("DELETE FROM proposal");
      for (const item of proposals) {
        const p = this.proposalFrom(item);
        if (p === null) continue;
        if (shown.length === MAX_PROPOSALS) break;
        const n = shown.length + 1;
        this.store.run(
          "INSERT INTO proposal(n, op, ids, text, why, at) VALUES (?, ?, ?, ?, ?, ?)",
          n,
          p.op,
          JSON.stringify(p.ids),
          p.text,
          p.why,
          this.store.now(),
        );
        const line = `${n}. ${p.op} ${proposalTargetsText(p)}: ${p.why}`;
        shown.push(line + (p.op === "rewrite" ? ` → ${p.text}` : ""));
      }
    });
    return shown;
  }

  /** The proposal a model's item says if it holds in the memory as it is now, else null. */
  private proposalFrom(item: unknown): Proposal | null {
    if (typeof item !== "object" || item === null || Array.isArray(item)) return null;
    const rec = item as Record<string, unknown>; // a model wrote it: every field is checked below
    if (!Array.isArray(rec.ids)) return null;
    const op = rec.op;
    const why = pythonTruthyText(rec.why).trim().slice(0, MAX_TEXT);
    const raw = rec.ids.map((i) => textOf(i).trim());
    const text = pythonTruthyText(rec.text).trim();
    if ((op !== "retire" && op !== "merge" && op !== "rewrite") || raw.length === 0 || why === "") {
      return null;
    }
    if (op === "merge") {
      const [src, dst] = raw;
      if (raw.length !== 2 || !this.topic(src) || !this.topic(dst)) return null;
      if (this.topic(src) === this.topic(dst)) return null;
      return { op, ids: [src, dst], text, why };
    }
    if (!raw.every((i) => /^#?\d+$/.test(i))) return null;
    const ids = unique(raw.map((i) => Number(i.replace(/^#+/, ""))));
    if (!ids.every((i) => this.facts.isKept(i))) return null;
    if (op === "rewrite" && !(text.length >= 1 && text.length <= MAX_TEXT)) return null;
    return { op, ids, text, why };
  }

  /**
   * Carry out proposal `n` as the human's word, so what it writes is confirmed. It runs on one
   * thread and finishes before the next call starts, so two applies never touch one thing at
   * once and no lock is needed.
   */
  apply(n: number): string {
    const row = this.store.get<ProposalRow>(
      "SELECT op, ids, text, why FROM proposal WHERE n = ?",
      n,
    );
    if (row === undefined) return `no proposal #${n} (run the memory routine first)`;
    const p = proposalOf(row);
    const applied = `applied ${n}: ${p.op} ${proposalTargetsText(p)}`;
    return this.store.tx(() => {
      this.store.run("DELETE FROM proposal WHERE n = ?", n);
      if (p.op === "retire") {
        const left: string[] = [];
        for (const i of p.ids) {
          const r = this.facts.humanClose(i, p.why);
          if (!r.done) left.push(r.text);
        }
        return [applied, ...left].join("\n");
      }
      if (p.op === "rewrite") {
        if (!p.ids.every((i) => this.facts.isKept(i))) {
          return `proposal #${n} is out of date: one of ${proposalTargetsText(p)} changed`;
        }
        this.rewrite(p.ids, p.text, p.why);
        return applied;
      }
      const src = this.topic(p.ids[0]);
      const dst = this.topic(p.ids[1]);
      if (!(src && dst) || src === dst) {
        return `proposal #${n} is out of date: a topic of ${proposalTargetsText(p)} is gone`;
      }
      this.merge(src, dst);
      return applied;
    });
  }

  /** One new fact, the human's, in place of `ids`: the kind of the first, about all they were about. */
  private rewrite(ids: readonly number[], text: string, why: string): void {
    const about = new Map<string, number | null>();
    for (const a of this.store.all<Pick<AboutRec, "entity" | "line">>(
      `SELECT entity, line FROM about WHERE fact IN (${ids.map(() => "?").join(",")}) ` +
        "ORDER BY fact, rowid",
      ...ids,
    )) {
      if (!about.has(a.entity)) about.set(a.entity, a.line);
    }
    const { kind } = this.store.one<Pick<FactRec, "kind">>(
      "SELECT kind FROM fact WHERE id = ?",
      ids[0],
    );
    const at = this.store.now();
    const created = this.facts.add(
      { text, kind, source: "inferred", role: "human", at, state: "kept", confirmed: true },
      about,
    );
    for (const fact of ids) this.facts.close(new Caller("human"), fact, why, created, at);
  }

  /** Topic `src` becomes `dst`: its facts move over, and its names become aliases of `dst`, so the old spelling still finds them. */
  private merge(src: string, dst: string): void {
    const moved = this.store
      .all<Pick<AboutRec, "fact">>("SELECT fact FROM about WHERE entity = ?", src)
      .map((a) => a.fact);
    this.store.run("UPDATE OR IGNORE about SET entity = ? WHERE entity = ?", dst, src);
    this.store.run("DELETE FROM about WHERE entity = ?", src);
    const from = this.store.one<Pick<EntityRec, "name" | "aliases">>(
      "SELECT name, aliases FROM entity WHERE id = ?",
      src,
    );
    const into = this.store.one<Pick<EntityRec, "aliases">>(
      "SELECT aliases FROM entity WHERE id = ?",
      dst,
    );
    const merged = unique([
      ...aliasesOf(into.aliases),
      from.name,
      splitId(src).rest,
      ...aliasesOf(from.aliases),
    ]);
    this.store.run("UPDATE entity SET aliases = ? WHERE id = ?", JSON.stringify(merged), dst);
    this.store.run("DELETE FROM edge WHERE src = ? OR dst = ?", src, src);
    this.entities.drop(src);
    this.entities.indexEntity(dst);
    for (const fact of moved) this.entities.indexFact(fact);
  }
}
