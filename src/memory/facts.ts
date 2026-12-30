/**
 * The facts themselves: how one is written (`add`, the only INSERT), shown (`line`), closed,
 * retired and erased, and the retirement requests a feature's task made that wait for a gate. A
 * fact that was kept is never deleted by an agent: one that stops being true is retired with
 * why and what replaced it, so the history stays (only a human deletes it). What an agent
 * wrote that was never approved (a `pending` fact) was never kept: when the feature that wrote
 * it forgets it, it is dropped (`close`).
 */
import { InvalidValueError } from "../std/compat.ts";
import type { Entities } from "./entities.ts";
import type { MemoryStore } from "./memory_store.ts";
import {
  type Caller,
  type FactRec,
  type FactState,
  HASHED_SOURCES,
  isoDay,
  type Kind,
  MAX_TEXT,
  oneLine,
  type Source,
  splitId,
  type Verdict,
  type WriteOutcome,
} from "./model.ts";

/** `RetireRequest.feature` once no feature owns the request any more: it is the human's now. */
const HUMAN_OWNED = "";

/** A request to retire a fact, made by a feature's task and kept in `fact.retiring` until a gate or a human settles it. */
interface RetireRequest {
  feature: string;
  task: string | null;
  why: string;
  by: string;
  replacedBy: number | null;
  at: number;
}

/** A retirement request, with the fact it would retire. */
export interface PendingRetirement {
  fact: number;
  text: string;
  request: RetireRequest;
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
  verdict?: Verdict;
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
function parseRetireRequest(raw: string): RetireRequest {
  return JSON.parse(raw) as RetireRequest;
}

function forgotOutcome(fact: number): WriteOutcome {
  return { id: fact, done: true, text: `forgot #${fact}` };
}

export class Facts {
  private readonly store: MemoryStore;
  private readonly entities: Entities;

  constructor(store: MemoryStore, entities: Entities) {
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
        "verdict, confirmed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) " +
        "ON CONFLICT(key) DO NOTHING",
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
      rec.verdict ?? null,
      rec.confirmed ? 1 : 0,
    );
    if (cur.changes === 0) return null;
    for (const [entity, line] of about) {
      const { kind, rest } = splitId(entity);
      const onFile = kind === "file";
      const sha = onFile && HASHED_SOURCES.includes(rec.source) ? this.entities.sha(rest) : null;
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

  /** Whether the fact is kept (the `kept` state): neither waiting for a gate nor retired. */
  isKept(fact: number): boolean {
    return (
      this.store.get<Pick<FactRec, "state">>("SELECT state FROM fact WHERE id = ?", fact)?.state ===
      "kept"
    );
  }

  /** Whether `who` sees a fact: kept ones, its own feature's pending ones, retired ones when asked. */
  visible(who: Caller, fact: number, withRetired: boolean): boolean {
    const row = this.store.get<Pick<FactRec, "state" | "feature">>(
      "SELECT state, feature FROM fact WHERE id = ?",
      fact,
    );
    return (
      row !== undefined &&
      (row.state === "kept" ||
        (row.state === "pending" && !who.inLobby() && row.feature === who.feature) ||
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
    const when = isoDay(f.at);
    const flags = HASHED_SOURCES.includes(f.source) ? this.entities.stale(fact) : [];
    if (f.state === "pending") flags.push("waiting for the next gate");
    if (f.retiring !== null) flags.push("waiting to be retired");
    if (f.state === "retired") {
      const gone = isoDay(f.until || f.at);
      flags.push(
        `retired ${gone}: ${oneLine(f.why ?? "")}${f.replaced_by ? `, replaced by #${f.replaced_by}` : ""}`,
      );
    }
    const tail = flags.map((fl) => ` · ${fl}`).join("");
    return `#${fact} ${f.kind}: ${oneLine(f.text)} · about ${names} · ${who}, ${when} · ${f.source}${tail}`;
  }

  /** The fact must be one `who` may see and it must still be true, else a ValueError. */
  open(who: Caller, fact: number): void {
    const row = this.store.get<Pick<FactRec, "state" | "feature" | "retiring">>(
      "SELECT state, feature, retiring FROM fact WHERE id = ?",
      fact,
    );
    if (
      row === undefined ||
      (row.state === "pending" && !(!who.inLobby() && row.feature === who.feature))
    ) {
      throw new InvalidValueError(`no fact #${fact}`);
    }
    if (row.state === "retired") throw new InvalidValueError(`#${fact} is already retired`);
    if (row.retiring !== null) {
      const other = parseRetireRequest(row.retiring).feature;
      if (other === HUMAN_OWNED && who.gated) {
        throw new InvalidValueError(`#${fact} is already waiting for the human to retire it`);
      }
      if (other && other !== who.feature) {
        throw new InvalidValueError(
          `#${fact} is already waiting to be retired by feature ${other}`,
        );
      }
    }
  }

  /** Retire a fact now, or ask to at the next gate; a feature's own unapproved fact was never kept, so it is dropped (erased), not retired. */
  close(
    who: Caller,
    fact: number,
    why: string,
    replacedBy: number | null,
    at: number,
  ): WriteOutcome {
    if (why.length > MAX_TEXT) throw new InvalidValueError(`why is at most ${MAX_TEXT} characters`);
    const row = this.store.get<Pick<FactRec, "state" | "feature">>(
      "SELECT state, feature FROM fact WHERE id = ?",
      fact,
    );
    if (row === undefined) throw new InvalidValueError(`no fact #${fact}`);
    if (row.state === "pending" && row.feature === who.feature) {
      this.erase(fact);
      return forgotOutcome(fact);
    }
    if (who.gated) {
      const request: RetireRequest = {
        feature: who.feature,
        task: who.task,
        why,
        by: who.role,
        replacedBy,
        at,
      };
      this.store.run("UPDATE fact SET retiring = ? WHERE id = ?", JSON.stringify(request), fact);
      return {
        id: fact,
        done: false,
        text: `#${fact} will be retired if the human approves at the next gate`,
      };
    }
    this.retire(fact, why, replacedBy, at);
    return forgotOutcome(fact);
  }

  /** Close a fact for good as history, with why and what replaces it. */
  retire(fact: number, why: string, replacedBy: number | null, at = this.store.now()): void {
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
    this.store.run("DELETE FROM edge WHERE rel = 'briefed' AND dst = ?", `fact:${fact}`);
    this.store.run("DELETE FROM fact WHERE id = ?", fact);
    this.store.run("DELETE FROM search WHERE ref = ?", `fact:${fact}`);
    this.store.run(
      "UPDATE fact SET retiring = NULL WHERE json_extract(retiring, '$.replacedBy') = ?",
      fact,
    );
  }

  /**
   * Close a fact now, whatever its state: the human's word needs no gate. A feature's request to
   * retire it is carried out, and the fact that replaces it is confirmed. Inside the caller's
   * transaction, which decides the commit.
   */
  humanClose(fact: number, why: string): WriteOutcome {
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
      return forgotOutcome(fact);
    }
    const replaced =
      row.retiring !== null ? (parseRetireRequest(row.retiring).replacedBy ?? null) : null;
    this.retireByHuman(fact, reason, replaced);
    return forgotOutcome(fact);
  }

  /** Add one to the reads of these facts and stamp when they were read (a write). */
  markUsed(facts: readonly number[]): void {
    this.store.tx(() => {
      for (const f of facts) {
        this.store.run(
          "UPDATE fact SET used = used + 1, used_at = ? WHERE id = ?",
          this.store.now(),
          f,
        );
      }
    });
  }

  /** A brief handed these facts to `src` (`task:<fid>/<tid>`, `feature:<fid>` or `chat:<id>`): each counts as briefed once more, and an edge waits for the answer to that work (`answered`). */
  briefed(src: string, facts: readonly number[]): void {
    this.store.tx(() => {
      for (const f of facts) {
        this.store.run("UPDATE fact SET briefed = briefed + 1 WHERE id = ?", f);
        this.store.run("INSERT OR IGNORE INTO edge VALUES (?, 'briefed', ?)", src, `fact:${f}`);
      }
    });
  }

  /** The work of `src` was answered: every fact briefed to it since the last answer counts a pass or a rejection, and its edges go, so a brief counts once. */
  answered(src: string, approved: boolean): void {
    const col = approved ? "passed" : "rejected";
    this.store.tx(() => {
      this.store.run(
        `UPDATE fact SET ${col} = ${col} + 1 WHERE id IN ` +
          "(SELECT CAST(substr(dst, 6) AS INTEGER) FROM edge WHERE src = ? AND rel = 'briefed')",
        src,
      );
      this.store.run("DELETE FROM edge WHERE src = ? AND rel = 'briefed'", src);
    });
  }

  /** What the answers after its briefs say of a fact, as a human reads it; empty until a brief carried it. */
  tally(fact: number): string {
    const c = this.store.one<Pick<FactRec, "briefed" | "passed" | "rejected">>(
      "SELECT briefed, passed, rejected FROM fact WHERE id = ?",
      fact,
    );
    return c.briefed > 0
      ? `briefed ${c.briefed} · passed ${c.passed} · rejected ${c.rejected}`
      : "";
  }

  /** Every retirement request, oldest fact first. */
  private allRetireRequests(): PendingRetirement[] {
    const out: PendingRetirement[] = [];
    for (const f of this.store.all<Pick<FactRec, "id" | "text"> & { retiring: string }>(
      "SELECT id, text, retiring FROM fact WHERE retiring IS NOT NULL ORDER BY id",
    )) {
      out.push({ fact: f.id, text: f.text, request: parseRetireRequest(f.retiring) });
    }
    return out;
  }

  /** The retirement requests a feature's task made, and those it made outside any task (they go with its next gate). */
  retireRequests(fid: string, task: string | null): PendingRetirement[] {
    return this.allRetireRequests().filter(
      ({ request }) => request.feature === fid && (request.task === task || request.task === null),
    );
  }

  /** The retirement requests no feature owns any more (its gate passed on its own), which only a human can settle. */
  unowned(): PendingRetirement[] {
    return this.allRetireRequests().filter(({ request }) => request.feature === HUMAN_OWNED);
  }

  /** A gate passed on its own: the human, not the feature, now owns the request. */
  releaseRequest({ fact, request }: PendingRetirement): void {
    this.store.run(
      "UPDATE fact SET retiring = ? WHERE id = ?",
      JSON.stringify({ ...request, feature: HUMAN_OWNED }),
      fact,
    );
  }

  /** Forget every retirement request a discarded feature made. */
  clearRequests(fid: string): void {
    this.store.run(
      "UPDATE fact SET retiring = NULL WHERE json_extract(retiring, '$.feature') = ?",
      fid,
    );
  }

  /** The human declines a retirement request: the fact stays. False when there was none. */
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
