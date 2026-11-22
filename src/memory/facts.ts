/**
 * The facts themselves: how one is written (`add`, the only INSERT), shown (`line`), closed,
 * retired and erased, and the retirements a feature's task asked for that wait for a gate. An
 * agent never deletes a fact: one that stops being true is closed with why and what replaced it,
 * so the history stays (only a human deletes).
 */
import { ValueError } from "../compat.ts";
import type { Entities } from "./entities.ts";
import {
  day,
  type FactRec,
  type FactState,
  type Kind,
  MAX_TEXT,
  now,
  type Outcome,
  parts,
  type Source,
  STALE,
  type Who,
} from "./model.ts";
import type { Store } from "./store.ts";

/** A retirement a feature's task asked for, kept in `fact.retiring`. */
interface Ask {
  feature: string;
  task: string | null;
  why: string;
  by: string;
  replaced_by: number | null;
  at: number;
}

/** A retirement asked for, with the fact it would close. */
export interface Waiting {
  fact: number;
  text: string;
  ask: Ask;
}

/** A fact to write: what `add` stores of it (a column it leaves out takes its default). */
interface NewFact {
  /** makes the write idempotent: a second fact with the same key is not written */
  key?: string;
  text: string;
  kind: Kind;
  source: Source;
  quote?: string | null;
  role: string;
  feature?: string;
  task?: string | null;
  chat?: string;
  at: number;
  state: FactState;
  confirmed: boolean;
}

/** What `line` reads of a fact. */
type LineRec = Pick<
  FactRec,
  | "text"
  | "kind"
  | "source"
  | "role"
  | "feature"
  | "at"
  | "state"
  | "until"
  | "replaced_by"
  | "why"
  | "retiring"
>;

/** The retirement kept in a `retiring` cell. */
function askOf(raw: string): Ask {
  return JSON.parse(raw) as Ask;
}

function forgot(fact: number): Outcome {
  return { id: fact, done: true, text: `forgot #${fact}` };
}

export class Facts {
  private readonly store: Store;
  private readonly entities: Entities;

  constructor(store: Store, entities: Entities) {
    this.store = store;
    this.entities = entities;
  }

  /**
   * Write a fact and what it is about (entity -> line, kept for a file only); a fact read or
   * inferred about a file is hashed against it, so a later change flags it. The fact is
   * searchable at once. Runs inside the caller's `tx`. With a `key` an already written fact
   * is left alone and the answer is null.
   */
  add(rec: NewFact & { key: string }, about: ReadonlyMap<string, number | null>): number | null;
  add(rec: NewFact & { key?: undefined }, about: ReadonlyMap<string, number | null>): number;
  add(rec: NewFact, about: ReadonlyMap<string, number | null>): number | null {
    const cur = this.store.run(
      "INSERT INTO fact(key, text, kind, source, quote, role, feature, task, chat, at, state, " +
        "confirmed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) ON CONFLICT(key) DO NOTHING",
      rec.key ?? null,
      rec.text,
      rec.kind,
      rec.source,
      rec.quote ?? null,
      rec.role,
      rec.feature ?? "",
      rec.task ?? null,
      rec.chat ?? "",
      rec.at,
      rec.state,
      rec.confirmed ? 1 : 0,
    );
    if (cur.changes === 0) return null;
    for (const [entity, line] of about) {
      const { kind, rest } = parts(entity);
      const onFile = kind === "file";
      const sha = onFile && STALE.includes(rec.source) ? this.entities.sha(rest) : null;
      this.store.run(
        "INSERT INTO about(fact, entity, line, sha) VALUES (?, ?, ?, ?)",
        cur.id,
        entity,
        onFile ? line : null,
        sha,
      );
    }
    this.entities.indexFact(cur.id);
    return cur.id;
  }

  has(fact: number): boolean {
    return this.store.get("SELECT 1 FROM fact WHERE id = ?", fact) !== undefined;
  }

  state(fact: number): FactState {
    return this.store.one<Pick<FactRec, "state">>("SELECT state FROM fact WHERE id = ?", fact)
      .state;
  }

  /** Whether the fact is kept: neither waiting for a gate nor retired. */
  alive(fact: number): boolean {
    return (
      this.store.get<Pick<FactRec, "state">>("SELECT state FROM fact WHERE id = ?", fact)?.state ===
      "kept"
    );
  }

  /** Whether `who` sees a fact: kept ones, its own feature's pending ones, retired ones when asked. */
  visible(who: Who, fact: number, withRetired: boolean): boolean {
    const row = this.store.get<Pick<FactRec, "state" | "feature">>(
      "SELECT state, feature FROM fact WHERE id = ?",
      fact,
    );
    return (
      row !== undefined &&
      (row.state === "kept" ||
        (row.state === "pending" && who.feature !== "" && row.feature === who.feature) ||
        (row.state === "retired" && withRetired))
    );
  }

  /** Who wrote a fact: the human (also for what the harness records), else a role. */
  static by(role: string, feature: string): string {
    if (role === "human") return "human";
    return feature ? `${role} in ${feature}` : `${role} in chat`;
  }

  /** A fact as one line: what, about what, who said it and when, how it is known, and what the reader should beware of. */
  line(fact: number): string {
    const f = this.store.one<LineRec>(
      "SELECT text, kind, source, role, feature, at, state, until, replaced_by, " +
        "why, retiring FROM fact WHERE id = ?",
      fact,
    );
    const names = this.entities.names(fact).join(", ");
    const who = Facts.by(f.role, f.feature);
    const when = day(f.at);
    const flags = STALE.includes(f.source) ? this.entities.stale(fact) : [];
    if (f.state === "pending") flags.push("waiting for the next gate");
    if (f.retiring !== null) flags.push("waiting to be retired");
    if (f.state === "retired") {
      const gone = day(f.until || f.at);
      flags.push(
        `retired ${gone}: ${f.why}${f.replaced_by ? `, replaced by #${f.replaced_by}` : ""}`,
      );
    }
    const tail = flags.map((fl) => ` · ${fl}`).join("");
    return `#${fact} ${f.kind}: ${f.text} · about ${names} · ${who}, ${when} · ${f.source}${tail}`;
  }

  /** The fact must be one `who` may see and it must still be true, else a ValueError. */
  open(who: Who, fact: number): void {
    const row = this.store.get<Pick<FactRec, "state" | "feature" | "retiring">>(
      "SELECT state, feature, retiring FROM fact WHERE id = ?",
      fact,
    );
    if (
      row === undefined ||
      (row.state === "pending" && !(who.feature && row.feature === who.feature))
    ) {
      throw new ValueError(`no fact #${fact}`);
    }
    if (row.state === "retired") throw new ValueError(`#${fact} is already retired`);
    if (row.retiring !== null) {
      const other = askOf(row.retiring).feature;
      if (other === "" && who.pending) {
        throw new ValueError(`#${fact} is already waiting for the human to retire it`);
      }
      if (other && other !== who.feature) {
        throw new ValueError(`#${fact} is already waiting to be retired by feature ${other}`);
      }
    }
  }

  /** Retire a fact now, or ask to at the next gate; a feature's own unapproved fact was never kept, so it is simply dropped. */
  close(who: Who, fact: number, why: string, replacedBy: number | null, at: number): Outcome {
    if (why.length > MAX_TEXT) throw new ValueError(`why is at most ${MAX_TEXT} characters`);
    const row = this.store.get<Pick<FactRec, "state" | "feature">>(
      "SELECT state, feature FROM fact WHERE id = ?",
      fact,
    );
    if (row === undefined) throw new ValueError(`no fact #${fact}`);
    if (row.state === "pending" && row.feature === who.feature) {
      this.erase(fact);
      return forgot(fact);
    }
    if (who.pending) {
      const ask: Ask = {
        feature: who.feature,
        task: who.task,
        why,
        by: who.role,
        replaced_by: replacedBy,
        at,
      };
      this.store.run("UPDATE fact SET retiring = ? WHERE id = ?", JSON.stringify(ask), fact);
      return {
        id: fact,
        done: false,
        text: `#${fact} will be retired if the human approves at the next gate`,
      };
    }
    this.retire(fact, why, replacedBy, at);
    return forgot(fact);
  }

  /** Close a fact for good as history, with why and what replaces it. */
  retire(fact: number, why: string, replacedBy: number | null, at = now()): void {
    this.store.run(
      "UPDATE fact SET state = 'retired', until = ?, why = ?, replaced_by = ?, " +
        "retiring = NULL WHERE id = ?",
      at,
      why,
      replacedBy,
      fact,
    );
  }

  /** `retire` by a human's word, which also confirms the fact that replaces it. */
  retireByHuman(fact: number, why: string, replacedBy: number | null): void {
    this.retire(fact, why, replacedBy);
    if (replacedBy !== null) {
      this.store.run("UPDATE fact SET confirmed = 1 WHERE id = ?", replacedBy);
    }
  }

  /** Delete a fact and what hangs on it: what it is about, its search entry, and retirements that named it as the replacement. */
  erase(fact: number): void {
    this.store.run("DELETE FROM about WHERE fact = ?", fact);
    this.store.run("DELETE FROM fact WHERE id = ?", fact);
    this.store.run("DELETE FROM search WHERE ref = ?", `fact:${fact}`);
    this.store.run(
      "UPDATE fact SET retiring = NULL WHERE json_extract(retiring, '$.replaced_by') = ?",
      fact,
    );
  }

  /**
   * Close a fact now, whatever its state: the human's word needs no gate. A feature's request to
   * retire it is carried out, and the fact that replaces it is confirmed. Inside the caller's
   * transaction, which decides the commit.
   */
  humanClose(fact: number, why: string): Outcome {
    const reason = why.trim() || "forgotten by the human";
    const row = this.store.get<Pick<FactRec, "state" | "retiring">>(
      "SELECT state, retiring FROM fact WHERE id = ?",
      fact,
    );
    if (row === undefined) return { id: null, done: false, text: `no fact #${fact}` };
    if (row.state === "retired") {
      return { id: fact, done: false, text: `#${fact} is already retired` };
    }
    if (row.state === "pending") {
      this.erase(fact); // never kept: nothing to keep as history
      return forgot(fact);
    }
    const replaced = row.retiring !== null ? (askOf(row.retiring).replaced_by ?? null) : null;
    this.retireByHuman(fact, reason, replaced);
    return forgot(fact);
  }

  /** Add one to the reads of these facts. */
  markUsed(facts: readonly number[]): void {
    this.store.tx(() => {
      for (const f of facts) {
        this.store.run("UPDATE fact SET used = used + 1, used_at = ? WHERE id = ?", now(), f);
      }
    });
  }

  /** Every retirement asked for, oldest fact first. */
  private allAsks(): Waiting[] {
    const out: Waiting[] = [];
    for (const f of this.store.all<Pick<FactRec, "id" | "text"> & { retiring: string }>(
      "SELECT id, text, retiring FROM fact WHERE retiring IS NOT NULL ORDER BY id",
    )) {
      out.push({ fact: f.id, text: f.text, ask: askOf(f.retiring) });
    }
    return out;
  }

  /** The retirements a feature's task asked for, and those it asked for outside any task (they go with its next gate). */
  asks(fid: string, task: string | null): Waiting[] {
    return this.allAsks().filter(
      ({ ask }) => ask.feature === fid && (ask.task === task || ask.task === null),
    );
  }

  /** The retirements no feature owns any more (its gate passed on its own), which only a human can settle. */
  unowned(): Waiting[] {
    return this.allAsks().filter(({ ask }) => ask.feature === "");
  }

  /** A gate passed on its own: the human, not the feature, now owns the retirement. */
  releaseAsk({ fact, ask }: Waiting): void {
    this.store.run(
      "UPDATE fact SET retiring = ? WHERE id = ?",
      JSON.stringify({ ...ask, feature: "" }),
      fact,
    );
  }

  /** Forget every retirement a discarded feature asked for. */
  clearAsks(fid: string): void {
    this.store.run(
      "UPDATE fact SET retiring = NULL WHERE json_extract(retiring, '$.feature') = ?",
      fid,
    );
  }

  /** The human declines a waiting retirement: the fact stays. False when none was waiting. */
  keep(fact: number): boolean {
    const cur = this.store.run(
      "UPDATE fact SET retiring = NULL WHERE id = ? AND retiring IS NOT NULL",
      fact,
    );
    return cur.changes > 0;
  }

  /** The facts a feature's task wrote that wait for its gate, and those it wrote outside any task. */
  pending(fid: string, task: string | null): Pick<FactRec, "id" | "text" | "kind" | "source">[] {
    return this.store.all<Pick<FactRec, "id" | "text" | "kind" | "source">>(
      "SELECT id, text, kind, source FROM fact WHERE state = 'pending' AND feature = ? " +
        "AND (task IS ? OR task IS NULL) ORDER BY id",
      fid,
      task,
    );
  }

  /** Approve: the pending facts become kept; `confirmed` (a human's word) also confirms them. */
  keepPending(fid: string, task: string | null, answer: { confirmed: boolean }): void {
    this.store.run(
      "UPDATE fact SET state = 'kept', confirmed = confirmed OR ? WHERE state = 'pending' " +
        "AND feature = ? AND (task IS ? OR task IS NULL)",
      answer.confirmed ? 1 : 0,
      fid,
      task,
    );
  }

  /** Reject: the pending facts are never kept, so they are erased. */
  dropPending(fid: string, task: string | null): void {
    for (const { id } of this.pending(fid, task)) this.erase(id);
  }
}
