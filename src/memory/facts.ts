import { InvalidValueError } from "../std/errors.ts";
import { redactTokens } from "../std/redact.ts";
import type { Entities } from "./entities.ts";
import type { MemoryStore } from "./memory_store.ts";
import {
  type Caller,
  type FactKind,
  type FactSource,
  type FactState,
  HASHED_SOURCES,
  isoDay,
  MAX_TEXT,
  oneLine,
  splitId,
  type Verdict,
  type WriteOutcome,
} from "./model.ts";
import { type AboutName, aboutLabel, type FactRecord, factRecordOf, type SqlRow } from "./rows.ts";

const HUMAN_OWNED: string = "";

interface RetireRequest {
  readonly feature: string;
  readonly task: string | null;
  readonly why: string;
  readonly by: string;
  readonly replacedBy: number | null;
  readonly at: number;
}

export interface PendingRetirement {
  readonly fact: number;
  readonly text: string;
  readonly request: RetireRequest;
}

export interface Retirement {
  readonly fact: number;
  readonly why: string;
  readonly replacedBy: number | null;
  readonly retiredAt?: number;
}

interface NewFact {
  key?: string;
  text: string;
  kind: FactKind;
  source: FactSource;
  quote?: string | null;
  role: string;
  feature?: string;
  task?: string | null;
  chat?: string;
  writtenAt: number;
  state: FactState;
  verdict?: Verdict;
  confirmed: boolean;
}

const COUNTER_COLUMNS: Readonly<Record<Verdict, "passed" | "rejected">> = {
  approved: "passed",
  rejected: "rejected",
};

function isText(value: unknown): value is string {
  return typeof value === "string";
}

function isTextOrNull(value: unknown): value is string | null {
  return value === null || isText(value);
}

function isRetireRequest(value: unknown): value is RetireRequest {
  if (typeof value !== "object" || value === null) return false;
  const fields: Partial<Record<keyof RetireRequest, unknown>> = value;
  return (
    isText(fields.feature) &&
    isTextOrNull(fields.task) &&
    isText(fields.why) &&
    isText(fields.by) &&
    (fields.replacedBy === null || typeof fields.replacedBy === "number") &&
    typeof fields.at === "number"
  );
}

function parseRetireRequest(raw: string): RetireRequest {
  const request: unknown = JSON.parse(raw);
  if (!isRetireRequest(request)) {
    throw new Error(`memory database: not a retirement request: ${raw}`);
  }
  return request;
}

function ownsPending(who: Caller, { state, feature }: FactRecord): boolean {
  return state === "pending" && !who.inLobby() && feature === who.feature;
}

function forgotOutcome(fact: number): WriteOutcome {
  return { id: fact, done: true, text: `forgot #${fact}` };
}

export class Facts {
  private readonly store: MemoryStore;
  private readonly entities: Entities;

  private readonly secrets: () => Readonly<Record<string, string>>;

  constructor(
    store: MemoryStore,
    entities: Entities,
    secrets: () => Readonly<Record<string, string>> = (): Record<string, string> => ({}),
  ) {
    this.store = store;
    this.entities = entities;
    this.secrets = secrets;
  }

  withoutSecrets(text: string): string {
    return redactTokens(text, this.secrets());
  }

  add(newFact: NewFact & { key: string }, about: ReadonlyMap<string, number | null>): number | null;
  add(newFact: NewFact & { key?: undefined }, about: ReadonlyMap<string, number | null>): number;
  add(newFact: NewFact, about: ReadonlyMap<string, number | null>): number | null {
    const inserted = this.insert(newFact);
    if (inserted === null) return null;
    for (const [entity, line] of about) {
      const { kind, rest } = splitId(entity);
      const isFile: boolean = kind === "file";
      const sha: string | null =
        isFile && HASHED_SOURCES.includes(newFact.source)
          ? this.entities.hashes.hashOf(rest)
          : null;
      this.store.run(
        "INSERT INTO about(fact, entity, line, sha) VALUES (?, ?, ?, ?)",
        inserted,
        entity,
        isFile ? line : null,
        sha,
      );
    }
    this.entities.search.indexFact(inserted);
    return inserted;
  }

  private insert(newFact: NewFact): number | null {
    const { changes, lastRowId } = this.store.run(
      "INSERT INTO fact(key, text, kind, source, quote, role, feature, task, chat, at, state, " +
        "verdict, confirmed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?) " +
        "ON CONFLICT(key) DO NOTHING",
      newFact.key ?? null,
      this.withoutSecrets(newFact.text),
      newFact.kind,
      newFact.source,
      newFact.quote == null ? null : this.withoutSecrets(newFact.quote),
      newFact.role,
      newFact.feature ?? "",
      newFact.task ?? null,
      newFact.chat ?? "",
      newFact.writtenAt,
      newFact.state,
      newFact.verdict ?? null,
      newFact.confirmed ? 1 : 0,
    );
    return changes === 0 ? null : lastRowId;
  }

  record(fact: number): FactRecord | undefined {
    const row: SqlRow | undefined = this.store.get("SELECT * FROM fact WHERE id = ?", fact);
    return row ? factRecordOf(row) : undefined;
  }

  requiredRecord(fact: number): FactRecord {
    return factRecordOf(this.store.getRequired("SELECT * FROM fact WHERE id = ?", fact));
  }

  records(facts: readonly number[]): Map<number, FactRecord> {
    const rows = this.store.all(
      "SELECT * FROM fact WHERE id IN (SELECT value FROM json_each(?))",
      JSON.stringify(facts),
    );
    return new Map(rows.map(factRecordOf).map((record) => [record.id, record]));
  }

  has(fact: number): boolean {
    return this.store.get("SELECT 1 FROM fact WHERE id = ?", fact) !== undefined;
  }

  isKept(fact: number): boolean {
    return this.record(fact)?.state === "kept";
  }

  isVisible(
    who: Caller,
    record: FactRecord,
    { withRetired = false }: { withRetired?: boolean } = {},
  ): boolean {
    if (record.state === "retired") return withRetired;
    return record.state === "kept" || ownsPending(who, record);
  }

  static authorLabel(role: string, feature: string): string {
    if (role === "human") return "human";
    return feature ? `${role} in ${feature}` : `${role} in chat`;
  }

  describe(fact: number): string {
    return this.describeRecord(this.requiredRecord(fact));
  }

  describeRecord(record: FactRecord): string {
    const about: AboutName[] = this.entities.aboutOf(record.id);
    const names: string = about.map(aboutLabel).join(", ");
    const who: string = Facts.authorLabel(record.role, record.feature);
    const tail: string = this.warnings(record, about)
      .map((warning) => ` · ${warning}`)
      .join("");
    return `#${record.id} ${record.kind}: ${oneLine(record.text)} · about ${names} · ${who}, ${isoDay(record.writtenAt)} · ${record.source}${tail}`;
  }

  private warnings(record: FactRecord, about: readonly AboutName[]): string[] {
    const warnings: string[] = HASHED_SOURCES.includes(record.source)
      ? this.entities.hashes.staleOf(about)
      : [];
    if (record.state === "pending") warnings.push("waiting for the next gate");
    if (record.retiring !== null) warnings.push("waiting to be retired");
    if (record.state === "retired") {
      const gone: string = isoDay(record.until || record.writtenAt);
      const replaced: string = record.replacedBy ? `, replaced by #${record.replacedBy}` : "";
      warnings.push(`retired ${gone}: ${oneLine(record.why ?? "")}${replaced}`);
    }
    return warnings;
  }

  assertClosable(who: Caller, fact: number): void {
    const record: FactRecord | undefined = this.record(fact);
    if (record === undefined || (record.state === "pending" && !ownsPending(who, record))) {
      throw new InvalidValueError(`no fact #${fact}`);
    }
    if (record.state === "retired") throw new InvalidValueError(`#${fact} is already retired`);
    if (record.retiring === null) return;
    const owner: string = parseRetireRequest(record.retiring).feature;
    if (owner === HUMAN_OWNED && who.writesWaitForGate) {
      throw new InvalidValueError(`#${fact} is already waiting for the human to retire it`);
    }
    if (owner && owner !== who.feature) {
      throw new InvalidValueError(`#${fact} is already waiting to be retired by feature ${owner}`);
    }
  }

  close(who: Caller, retirement: Retirement): WriteOutcome {
    const { fact, replacedBy, retiredAt = this.store.now() } = retirement;
    if (retirement.why.length > MAX_TEXT) {
      throw new InvalidValueError(`why is at most ${MAX_TEXT} characters`);
    }
    const why: string = this.withoutSecrets(retirement.why);
    const record: FactRecord | undefined = this.record(fact);
    if (record === undefined) throw new InvalidValueError(`no fact #${fact}`);
    if (record.state === "pending" && record.feature === who.feature) {
      this.erase(fact);
      return forgotOutcome(fact);
    }
    if (!who.writesWaitForGate) {
      this.retire({ fact, why, replacedBy, retiredAt });
      return forgotOutcome(fact);
    }
    const { feature, task, role } = who;
    const request: RetireRequest = { feature, task, why, by: role, replacedBy, at: retiredAt };
    this.saveRetireRequest(fact, request);
    return {
      id: fact,
      done: false,
      text: `#${fact} will be retired if the human approves at the next gate`,
    };
  }

  private saveRetireRequest(fact: number, request: RetireRequest): void {
    this.store.run("UPDATE fact SET retiring = ? WHERE id = ?", JSON.stringify(request), fact);
  }

  retire({ fact, why, replacedBy, retiredAt = this.store.now() }: Retirement): void {
    this.store.run(
      "UPDATE fact SET state = 'retired', until = ?, why = ?, replaced_by = ?, " +
        "retiring = NULL WHERE id = ?",
      retiredAt,
      this.withoutSecrets(why),
      replacedBy,
      fact,
    );
  }

  retireByHuman(retirement: Retirement): void {
    this.retire(retirement);
    if (retirement.replacedBy !== null) {
      this.store.run("UPDATE fact SET confirmed = 1 WHERE id = ?", retirement.replacedBy);
    }
  }

  erase(fact: number): void {
    this.store.run("DELETE FROM about WHERE fact = ?", fact);
    this.store.run("DELETE FROM edge WHERE rel = 'briefed' AND dst = ?", `fact:${fact}`);
    this.store.run("DELETE FROM fact WHERE id = ?", fact);
    this.entities.search.remove(`fact:${fact}`);
    this.store.run(
      "UPDATE fact SET retiring = NULL " +
        "WHERE retiring IS NOT NULL AND json_extract(retiring, '$.replacedBy') = ?",
      fact,
    );
  }

  humanClose(fact: number, why: string): WriteOutcome {
    const record: FactRecord | undefined = this.record(fact);
    if (record === undefined) return { id: null, done: false, text: `no fact #${fact}` };
    if (record.state === "retired") {
      return { id: fact, done: false, text: `#${fact} is already retired` };
    }
    if (record.state === "pending") {
      this.erase(fact);
      return forgotOutcome(fact);
    }
    const replacedBy: number | null =
      record.retiring !== null ? parseRetireRequest(record.retiring).replacedBy : null;
    this.retireByHuman({ fact, why: why.trim() || "forgotten by the human", replacedBy });
    return forgotOutcome(fact);
  }

  countRead(facts: readonly number[]): void {
    this.store.run(
      "UPDATE fact SET used = used + 1, used_at = ? " +
        "WHERE id IN (SELECT value FROM json_each(?))",
      this.store.now(),
      JSON.stringify(facts),
    );
  }

  countShownInBrief(reader: string | null, facts: readonly number[]): void {
    this.store.transaction(() => {
      this.countRead(facts);
      if (reader === null) return;
      const ids: string = JSON.stringify(facts);
      this.store.run(
        "UPDATE fact SET briefed = briefed + 1 WHERE id IN (SELECT value FROM json_each(?))",
        ids,
      );
      this.store.run(
        "INSERT OR IGNORE INTO edge SELECT ?, 'briefed', 'fact:' || value FROM json_each(?)",
        reader,
        ids,
      );
    });
  }

  countAnswer(reader: string, verdict: Verdict): void {
    const column: "passed" | "rejected" = COUNTER_COLUMNS[verdict];
    this.store.transaction(() => {
      this.store.run(
        `UPDATE fact SET ${column} = ${column} + 1 WHERE id IN ` +
          "(SELECT CAST(substr(dst, 6) AS INTEGER) FROM edge WHERE src = ? AND rel = 'briefed')",
        reader,
      );
      this.store.run("DELETE FROM edge WHERE src = ? AND rel = 'briefed'", reader);
    });
  }

  tally(fact: number): string {
    const { timesBriefed, passedAfterBrief, rejectedAfterBrief } = this.requiredRecord(fact);
    return timesBriefed > 0
      ? `briefed ${timesBriefed} · passed ${passedAfterBrief} · rejected ${rejectedAfterBrief}`
      : "";
  }

  private allRetireRequests(): PendingRetirement[] {
    return this.store
      .all("SELECT * FROM fact WHERE retiring IS NOT NULL ORDER BY id")
      .map(factRecordOf)
      .map((record) => ({
        fact: record.id,
        text: record.text,
        request: parseRetireRequest(record.retiring ?? ""),
      }));
  }

  retireRequests(featureId: string, task: string | null): PendingRetirement[] {
    return this.allRetireRequests().filter(
      ({ request }) =>
        request.feature === featureId && (request.task === task || request.task === null),
    );
  }

  unowned(): PendingRetirement[] {
    return this.allRetireRequests().filter(({ request }) => request.feature === HUMAN_OWNED);
  }

  releaseRequest({ fact, request }: PendingRetirement): void {
    this.saveRetireRequest(fact, { ...request, feature: HUMAN_OWNED });
  }

  clearRequests(featureId: string): void {
    this.store.run(
      "UPDATE fact SET retiring = NULL " +
        "WHERE retiring IS NOT NULL AND json_extract(retiring, '$.feature') = ?",
      featureId,
    );
  }

  declineRetirement(fact: number): boolean {
    const { changes } = this.store.run(
      "UPDATE fact SET retiring = NULL WHERE id = ? AND retiring IS NOT NULL",
      fact,
    );
    return changes > 0;
  }

  pending(featureId: string, task: string | null): FactRecord[] {
    return this.store
      .all(
        "SELECT * FROM fact WHERE state = 'pending' AND feature = ? " +
          "AND (task IS ? OR task IS NULL) ORDER BY id",
        featureId,
        task,
      )
      .map(factRecordOf);
  }

  keepPending(featureId: string, task: string | null, answer: { confirmed: boolean }): void {
    this.store.run(
      "UPDATE fact SET state = 'kept', confirmed = confirmed OR ? WHERE state = 'pending' " +
        "AND feature = ? AND (task IS ? OR task IS NULL)",
      answer.confirmed ? 1 : 0,
      featureId,
      task,
    );
  }

  dropPending(featureId: string, task: string | null): void {
    for (const { id } of this.pending(featureId, task)) this.erase(id);
  }
}
