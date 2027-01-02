import { InvalidValueError } from "../std/errors.ts";
import type { Entities, ResolvedEntity } from "./entities.ts";
import type { Facts } from "./facts.ts";
import type { MemoryStore } from "./memory_store.ts";
import {
  ABOUT_ERROR,
  BRIEF_HEAD,
  type Caller,
  casefold,
  type EntityKind,
  entityId,
  type FactKind,
  type FactSource,
  featureOf,
  isFactKind,
  isFactSource,
  MAX_ABOUT,
  MAX_TEXT,
  NOTHING_RECALLED,
  oneLine,
  splitId,
  unique,
  type WriteOutcome,
} from "./model.ts";
import type { Notes } from "./notes.ts";
import { type FactRecord, factRecordOf, numberAt, textAt } from "./rows.ts";
import { isEveryOrderQuoted, scrubError } from "./scrub.ts";
import { ftsQueryOf } from "./search_index.ts";

const RECALL_MAX_FACTS: number = 20;
const RECALL_MAX_HITS: number = RECALL_MAX_FACTS * 2;
const RECALL_MAX_NOTE_LINES: number = 5;
const BRIEF_MAX_LINES: number = 30;
const BRIEF_MAX_HITS: number = 100;
const BRIEF_MAX_FEATURES: number = 5;
const BRIEF_MAX_SEARCHED_FACTS: number = 8;
const SIMILAR_MAX_HITS: number = 50;
const SIMILAR_MAX_FACTS: number = 3;
const OTHER_FEATURES_ONLY_SQL: string = "f.feature IS NOT NULLIF(?, '')";

export interface FactClaim {
  text: string;
  kind: string;
  about: readonly string[];
  source: string;
  quote?: string | null;
  replaces?: readonly number[];
}

interface CheckedClaim {
  readonly kind: FactKind;
  readonly source: FactSource;
  readonly targets: Map<string, number | null>;
}

interface BriefLine {
  readonly line: string;
  readonly facts: readonly number[];
}

interface SearchFindings {
  readonly facts: number[];
  readonly noteLines: string[];
}

interface NewClaim {
  readonly id: number;
  readonly text: string;
  readonly targets: ReadonlyMap<string, number | null>;
  readonly replaced: ReadonlySet<number>;
}

const SOURCE_TRUST_RANK: Record<FactSource, number> = {
  said: 0,
  decided: 0,
  read: 1,
  inferred: 2,
};

function briefedTo(who: Caller): string | null {
  if (who.feature && who.task) return entityId("task", `${who.feature}/${who.task}`);
  if (who.feature) return entityId("feature", who.feature);
  return who.chat ? entityId("chat", who.chat) : null;
}

function outcomeOfError(error: unknown, id: number | null): WriteOutcome {
  if (error instanceof InvalidValueError) {
    return { id, done: false, text: `error: ${error.message}` };
  }
  throw error;
}

function byTrust(left: FactRecord, right: FactRecord): number {
  return (
    Number(right.confirmed) - Number(left.confirmed) ||
    SOURCE_TRUST_RANK[left.source] - SOURCE_TRUST_RANK[right.source] ||
    right.used - left.used
  );
}

function assertEvidenceFor(source: FactSource, targets: ReadonlyMap<string, number | null>): void {
  const isAbout = (kind: EntityKind): boolean =>
    [...targets.keys()].some((target) => splitId(target).kind === kind);
  if (source === "read" && !isAbout("file")) {
    throw new InvalidValueError("read needs a file in about");
  }
  if (source === "decided" && !isAbout("feature")) {
    throw new InvalidValueError("decided needs a feature id in about");
  }
}

const MIN_QUOTED_WORDS: number = 3;
const MIN_LINE_WORDS: number = 2;

const wordsOf = (text: string): string[] => casefold(text).match(/[\p{L}\p{M}\p{N}]+/gu) ?? [];

function assertQuoted(who: Caller, quote: string): void {
  if (quote.trim() === "") {
    throw new InvalidValueError("said needs quote: the human's exact words");
  }
  const quoted: string = wordsOf(quote).join(" ");
  if (quoted === "") {
    throw new InvalidValueError("said needs a quote with words in it: the human's exact words");
  }
  const written: string = who.humanWords ? who.humanWords() : "";
  if (!` ${wordsOf(written).join(" ")} `.includes(` ${quoted} `)) {
    throw new InvalidValueError(
      "that quote is not in what the human wrote here; " +
        "use source inferred, or quote them exactly",
    );
  }
  const words: number = quoted.split(" ").length;
  const isWholeLine: boolean = written
    .split("\n")
    .some((line) => wordsOf(line).join(" ") === quoted);
  if (words < MIN_QUOTED_WORDS && !(isWholeLine && words >= MIN_LINE_WORDS)) {
    throw new InvalidValueError(
      `said needs a quote of at least ${MIN_QUOTED_WORDS} words the human wrote, or a whole line of theirs with ${MIN_LINE_WORDS}; ` +
        "use source inferred for less",
    );
  }
}

export interface Recollection {
  readonly query?: string;
  readonly about?: readonly string[];
  readonly retired?: boolean;
}

export class AgentMemory {
  private readonly store: MemoryStore;
  private readonly entities: Entities;
  private readonly notes: Notes;
  private readonly facts: Facts;
  private readonly secrets: () => Readonly<Record<string, string>>;

  constructor(
    store: MemoryStore,
    entities: Entities,
    notes: Notes,
    facts: Facts,
    secrets: () => Readonly<Record<string, string>>,
  ) {
    this.store = store;
    this.entities = entities;
    this.notes = notes;
    this.facts = facts;
    this.secrets = secrets;
  }

  recall(who: Caller, { query = "", about = [], retired = false }: Recollection = {}): string {
    if (about.length === 0 && query.trim() === "") return "error: give about or query";
    this.notes.sync();
    const linked: number[] = this.factsLinkedTo(about);
    const found: SearchFindings = this.searchFor(query);
    const ids: number[] = unique([...linked, ...found.facts]);
    const records: Map<number, FactRecord> = this.facts.records(ids);
    const shown: FactRecord[] = ids
      .map((id) => records.get(id))
      .filter((record) => record !== undefined)
      .filter((record) => this.facts.isVisible(who, record, { withRetired: retired }))
      .slice(0, RECALL_MAX_FACTS);
    this.facts.countRead(shown.map((record) => record.id));
    const lines: string[] = [
      ...shown.map((record) => this.facts.describe(record.id)),
      ...found.noteLines,
    ];
    return lines.join("\n") || NOTHING_RECALLED;
  }

  private factsLinkedTo(about: readonly string[]): number[] {
    const roots: string[] = about
      .map((name) => this.entities.find(name))
      .filter((found) => found !== null)
      .map((found) => found.entity);
    const neighbours: string[] = roots.flatMap((root) => this.entities.neighbours(root));
    return this.entities.factIdsAbout([...roots, ...neighbours]);
  }

  private searchFor(query: string): SearchFindings {
    const facts: number[] = [];
    const noteLines: string[] = [];
    const ftsQuery: string | null = ftsQueryOf(query);
    const refs: string[] = ftsQuery ? this.entities.search.refs(ftsQuery, RECALL_MAX_HITS) : [];
    for (const ref of refs) {
      const { kind, rest } = splitId(ref);
      if (kind === "fact") {
        facts.push(Number(rest));
      } else if (kind === "note") {
        const title: string | null = this.entities.title(ref);
        if (title !== null && noteLines.length < RECALL_MAX_NOTE_LINES) {
          noteLines.push(`note ${rest}: ${title}`);
        }
      } else {
        facts.push(...this.entities.factIdsAbout([ref]));
      }
    }
    return { facts, noteLines };
  }

  remember(who: Caller, claim: FactClaim): WriteOutcome {
    try {
      return this.store.transaction(() => this.write(who, claim));
    } catch (error) {
      return outcomeOfError(error, null);
    }
  }

  private write(who: Caller, claim: FactClaim): WriteOutcome {
    const text: string = claim.text.trim();
    const { kind, source, targets } = this.checkClaim(who, text, claim);
    const replaced: Set<number> = new Set(claim.replaces ?? []);
    for (const fact of replaced) this.facts.assertClosable(who, fact);
    const writtenAt: number = this.store.now();
    const id: number = this.facts.add(
      {
        text,
        kind,
        source,
        quote: claim.quote ?? null,
        role: who.role,
        feature: who.feature,
        task: who.task,
        chat: who.chat,
        writtenAt,
        state: who.writesWaitForGate ? "pending" : "kept",
        confirmed: source === "said",
      },
      targets,
    );
    for (const fact of replaced) {
      this.facts.close(who, {
        fact,
        why: `replaced by #${id}`,
        replacedBy: id,
        retiredAt: writtenAt,
      });
    }
    const waiting: string = who.writesWaitForGate
      ? " (waiting for the human at the next gate)"
      : "";
    const similar: string[] = this.similar(who, { id, text, targets, replaced });
    const hint: string =
      similar.length > 0
        ? "\nSimilar facts already recorded " +
          "(if one is now wrong, forget it, or pass replaces next time):\n" +
          similar.join("\n")
        : "";
    return { id, done: true, text: `remembered #${id}${waiting}${hint}` };
  }

  private checkClaim(who: Caller, text: string, claim: FactClaim): CheckedClaim {
    const { kind, source, about } = claim;
    if (!(text.length >= 1 && text.length <= MAX_TEXT)) {
      throw new InvalidValueError(`text is 1 to ${MAX_TEXT} characters`);
    }
    if (!isFactKind(kind)) {
      throw new InvalidValueError(
        "kind is project, reference or decision; " +
          "the human and how they like to work go in your auto memory",
      );
    }
    if (!isFactSource(source)) {
      throw new InvalidValueError("source is said, read, decided or inferred");
    }
    this.assertScrubbed(text, claim);
    if (!(about.length >= 1 && about.length <= MAX_ABOUT)) throw new InvalidValueError(ABOUT_ERROR);
    const targets: Map<string, number | null> = this.resolveTargets(about);
    assertEvidenceFor(source, targets);
    if (source === "said") assertQuoted(who, claim.quote ?? "");
    return { kind, source, targets };
  }

  private assertScrubbed(text: string, claim: FactClaim): void {
    const secrets: Readonly<Record<string, string>> = this.secrets();
    const allowOrderPhrases: boolean =
      claim.source === "said" && isEveryOrderQuoted(text, claim.quote ?? "");
    const fields: { field: string; value: string }[] = [
      { field: "text", value: text },
      { field: "quote", value: claim.quote ?? "" },
      ...claim.about.map((name) => ({ field: "about", value: name })),
    ];
    for (const { field, value } of fields) {
      const refuseOrders: boolean = !allowOrderPhrases && field === "text";
      const wrong: string | null = scrubError(field, value, secrets, refuseOrders);
      if (wrong !== null) throw new InvalidValueError(wrong);
    }
  }

  private resolveTargets(about: readonly string[]): Map<string, number | null> {
    const targets: Map<string, number | null> = new Map();
    for (const name of about) {
      const { entity, line }: ResolvedEntity = this.entities.resolve(name);
      if (!targets.has(entity)) targets.set(entity, line);
    }
    return targets;
  }

  private similar(who: Caller, claim: NewClaim): string[] {
    const ftsQuery: string | null = ftsQueryOf(claim.text);
    if (!ftsQuery) return [];
    const hits: number[] = this.entities.search
      .factIds(ftsQuery, SIMILAR_MAX_HITS)
      .filter((fact) => fact !== claim.id && !claim.replaced.has(fact));
    const records: Map<number, FactRecord> = this.facts.records(hits);
    const sharing: Set<number> = new Set(
      this.store
        .all(
          "SELECT fact FROM about WHERE fact IN (SELECT value FROM json_each(?)) " +
            "AND entity IN (SELECT value FROM json_each(?))",
          JSON.stringify(hits),
          JSON.stringify([...claim.targets.keys()]),
        )
        .map((row) => numberAt(row, "fact")),
    );
    return hits
      .map((fact) => records.get(fact))
      .filter((record) => record !== undefined)
      .filter((record) => sharing.has(record.id) && this.facts.isVisible(who, record))
      .slice(0, SIMILAR_MAX_FACTS)
      .map((record) => this.facts.describeRecord(record));
  }

  forget(who: Caller, fact: number, why: string, replacedBy: number | null = null): WriteOutcome {
    try {
      return this.store.transaction(() => {
        this.facts.assertClosable(who, fact);
        if (replacedBy !== null && !this.facts.has(replacedBy)) {
          throw new InvalidValueError(`no fact #${replacedBy}`);
        }
        return this.facts.close(who, { fact, why: why.trim(), replacedBy });
      });
    } catch (error) {
      return outcomeOfError(error, fact);
    }
  }

  briefFiles(who: Caller, files: readonly string[]): string {
    const seen: Set<number> = new Set();
    const entries: BriefLine[] = [];
    for (const name of files) {
      const found: ResolvedEntity | null = this.entities.find(name);
      if (!found) continue;
      const { kind, rest: file } = splitId(found.entity);
      if (kind !== "file") continue;
      const ids: number[] = [
        ...this.decisionsOn(who, found.entity),
        ...this.factsOn(who, found.entity),
      ];
      for (const id of ids) {
        if (seen.has(id)) continue;
        seen.add(id);
        entries.push({ line: `- ${file} · ${this.facts.describe(id)}`, facts: [id] });
      }
      entries.push(...this.changedBy(who, found.entity, file));
    }
    return this.handOverAndCount(who, entries);
  }

  private decisionsOn(who: Caller, target: string): number[] {
    return this.store
      .all(
        "SELECT f.id FROM fact f WHERE f.kind = 'decision' AND f.state = 'kept' " +
          `AND ${OTHER_FEATURES_ONLY_SQL} ` +
          "AND (EXISTS (SELECT 1 FROM about a WHERE a.fact = f.id AND a.entity = ?) " +
          "OR (f.task IS NOT NULL AND EXISTS (SELECT 1 FROM edge e " +
          "WHERE e.src = 'task:' || f.feature || '/' || f.task " +
          "AND e.rel IN ('touches', 'changed') AND e.dst = ?))) " +
          "ORDER BY f.verdict IS 'rejected' DESC, f.at DESC, f.id DESC",
        who.feature,
        target,
        target,
      )
      .map((row) => numberAt(row, "id"));
  }

  private factsOn(who: Caller, target: string): number[] {
    return this.store
      .all(
        "SELECT f.id FROM fact f JOIN about a ON a.fact = f.id WHERE a.entity = ? " +
          `AND f.state = 'kept' AND ${OTHER_FEATURES_ONLY_SQL} ` +
          "ORDER BY f.confirmed DESC, f.used DESC, f.at DESC",
        target,
        who.feature,
      )
      .map((row) => numberAt(row, "id"));
  }

  private changedBy(who: Caller, target: string, file: string): BriefLine[] {
    const features: string[] = unique(
      this.store
        .all(
          "SELECT src FROM edge WHERE dst = ? AND rel = 'changed' AND src LIKE 'task:%' " +
            "ORDER BY rowid",
          target,
        )
        .map((row) => featureOf(textAt(row, "src"))),
    );
    return features
      .filter((featureId) => featureId !== who.feature)
      .map((featureId) => ({
        line: `- ${file} · feature ${featureId} "${this.featureTitle(featureId)}" changed it`,
        facts: [],
      }));
  }

  private featureTitle(featureId: string): string {
    return this.entities.title(entityId("feature", featureId)) ?? featureId;
  }

  briefRequest(who: Caller, text: string): string {
    const ftsQuery: string | null = ftsQueryOf(text);
    if (!ftsQuery) return "";
    const hits = this.entities.search.refs(ftsQuery, BRIEF_MAX_HITS).map(splitId);
    const features: BriefLine[] = hits
      .filter((hit) => hit.kind === "feature" && hit.rest !== who.feature)
      .slice(0, BRIEF_MAX_FEATURES)
      .map((hit) => this.featureBriefLine(who, hit.rest));
    const seen: Set<number> = new Set(features.flatMap((entry) => entry.facts));
    const facts: number[] = hits
      .filter((hit) => hit.kind === "fact")
      .map((hit) => Number(hit.rest))
      .filter((fact) => !seen.has(fact));
    return this.handOverAndCount(who, [...features, ...this.mostTrusted(who, facts)]);
  }

  private featureBriefLine(who: Caller, featureId: string): BriefLine {
    const decisions: FactRecord[] = this.store
      .all(
        "SELECT f.* FROM fact f JOIN about a ON a.fact = f.id " +
          "WHERE a.entity = ? AND f.kind = 'decision' AND f.state = 'kept' " +
          `AND ${OTHER_FEATURES_ONLY_SQL} ORDER BY f.at DESC, f.id DESC LIMIT 2`,
        entityId("feature", featureId),
        who.feature,
      )
      .map(factRecordOf);
    const tail: string =
      decisions.length > 0 ? `: ${decisions.map((decision) => decision.text).join("; ")}` : "";
    return {
      line: `- feature ${featureId} "${this.featureTitle(featureId)}"${tail}`,
      facts: decisions.map((decision) => decision.id),
    };
  }

  private mostTrusted(who: Caller, hits: readonly number[]): BriefLine[] {
    const kept: Map<number, FactRecord> = new Map(
      this.store
        .all(
          "SELECT f.* FROM fact f WHERE f.id IN (SELECT value FROM json_each(?)) " +
            `AND f.state = 'kept' AND ${OTHER_FEATURES_ONLY_SQL}`,
          JSON.stringify(hits),
          who.feature,
        )
        .map(factRecordOf)
        .map((record) => [record.id, record]),
    );
    return hits
      .map((fact) => kept.get(fact))
      .filter((record) => record !== undefined)
      .sort(byTrust)
      .slice(0, BRIEF_MAX_SEARCHED_FACTS)
      .map((record) => ({ line: `- ${this.facts.describeRecord(record)}`, facts: [record.id] }));
  }

  private handOverAndCount(who: Caller, lines: readonly BriefLine[]): string {
    if (lines.length === 0) return "";
    let entries: readonly BriefLine[] = lines;
    if (entries.length > BRIEF_MAX_LINES) {
      const hidden: number = entries.length - (BRIEF_MAX_LINES - 1);
      entries = [
        ...entries.slice(0, BRIEF_MAX_LINES - 1),
        { line: `...${hidden} more: recall(about=[...])`, facts: [] },
      ];
    }
    this.facts.countShownInBrief(briefedTo(who), unique(entries.flatMap((entry) => entry.facts)));
    return `${BRIEF_HEAD}\n${entries.map((entry) => oneLine(entry.line)).join("\n")}`;
  }
}
