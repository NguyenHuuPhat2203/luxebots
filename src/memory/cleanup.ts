import { textOf } from "../std/text.ts";
import { isRecord } from "../std/values.ts";
import type { Entities, ResolvedEntity } from "./entities.ts";
import type { Facts } from "./facts.ts";
import type { MemoryStore } from "./memory_store.ts";
import {
  aliasesOf,
  Caller,
  HASHED_SOURCES,
  MAX_TEXT,
  normalizeName,
  splitId,
  unique,
  wordsOf,
} from "./model.ts";
import type { Notes } from "./notes.ts";
import {
  type FactRecord,
  factRecordOf,
  numberAt,
  optionalNumberAt,
  optionalTextAt,
  type SqlRow,
  textAt,
} from "./rows.ts";

const MAX_PROPOSALS: number = 10;
const UNUSED_DAYS: number = 30;
const SECONDS_PER_DAY: number = 86400;
const CROWDED_FACTS: number = 15;
const DUPLICATE_JACCARD: number = 0.8;
const CONTEXT_MAX_FACTS: number = 60;
const MIN_BRIEFS_TO_JUDGE: number = 4;
const MIN_REJECTIONS_TO_FLAG: number = 3;
const MAX_SLIPS_BETWEEN_CLOSE_NAMES: number = 2;

export function editDistance(left: string, right: string): number {
  const leftLetters: string[] = Array.from(left);
  const rightLetters: string[] = Array.from(right);
  const row: number[] = Array.from({ length: rightLetters.length + 1 }, (_, index) => index);
  leftLetters.forEach((leftLetter, leftIndex) => {
    let diagonal: number = row[0];
    row[0] = leftIndex + 1;
    rightLetters.forEach((rightLetter, rightIndex) => {
      const column: number = rightIndex + 1;
      const above: number = row[column];
      const substitution: number = leftLetter !== rightLetter ? 1 : 0;
      row[column] = Math.min(row[column] + 1, row[column - 1] + 1, diagonal + substitution);
      diagonal = above;
    });
  });
  return row[row.length - 1];
}

export function jaccard(left: ReadonlySet<string>, right: ReadonlySet<string>): number {
  const union: Set<string> = new Set([...left, ...right]);
  if (union.size === 0) return 0;
  return [...left].filter((word) => right.has(word)).length / union.size;
}

interface FactWords {
  readonly words: ReadonlySet<string>;
  readonly normalized: string;
}

export function factWordsOf(text: string): FactWords {
  return { words: new Set(wordsOf(text)), normalized: normalizeName(text) };
}

export function isDuplicate(left: FactWords, right: FactWords): boolean {
  return (
    left.normalized === right.normalized || jaccard(left.words, right.words) >= DUPLICATE_JACCARD
  );
}

export function mayBeOneTopic(left: string, right: string): boolean {
  if (right.includes(left) || left.includes(right)) return true;
  const lengthGap: number = Math.abs(Array.from(left).length - Array.from(right).length);
  return (
    lengthGap <= MAX_SLIPS_BETWEEN_CLOSE_NAMES &&
    editDistance(left, right) <= MAX_SLIPS_BETWEEN_CLOSE_NAMES
  );
}

interface ProposalText {
  readonly why: string;
  readonly text: string;
}

type FactProposal = ProposalText & { operation: "retire" | "rewrite"; ids: number[] };
type MergeProposal = ProposalText & { operation: "merge"; ids: [string, string] };
type Proposal = FactProposal | MergeProposal;

function storedIdsOf(raw: string): unknown[] {
  const ids: unknown = JSON.parse(raw);
  if (!Array.isArray(ids)) throw new Error(`memory database: not a list of ids: ${raw}`);
  return ids;
}

function proposalOf(row: SqlRow): Proposal {
  const said: ProposalText = {
    why: textAt(row, "why"),
    text: optionalTextAt(row, "text") ?? "",
  };
  const operation: string = textAt(row, "op");
  const ids: unknown[] = storedIdsOf(textAt(row, "ids"));
  if (operation === "merge") return { ...said, operation, ids: [String(ids[0]), String(ids[1])] };
  return {
    ...said,
    operation: operation === "rewrite" ? "rewrite" : "retire",
    ids: ids.map(Number),
  };
}

function proposalTargetsText(proposal: Proposal): string {
  return proposal.operation === "merge"
    ? proposal.ids.join(" | ")
    : proposal.ids.map((id) => `#${id}`).join(" ");
}

function pythonTruthyText(value: unknown): string {
  const isEmpty: boolean =
    value === null ||
    value === undefined ||
    value === false ||
    value === 0 ||
    value === "" ||
    (Array.isArray(value) && value.length === 0) ||
    (isRecord(value) && Object.keys(value).length === 0);
  return isEmpty ? "" : textOf(value);
}

export interface Finding {
  line: string;
  facts: number[];
  entities: string[];
}

function factFinding(line: string, facts: number[]): Finding {
  return { line, facts, entities: [] };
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

  lint(): Finding[] {
    this.notes.sync();
    const kept: FactRecord[] = this.store
      .all("SELECT * FROM fact WHERE state = 'kept' ORDER BY id")
      .map(factRecordOf);
    const byEntity: Map<string, number[]> = this.keptByEntity(new Set(kept.map((fact) => fact.id)));
    return [
      ...this.staleFindings(kept),
      ...this.duplicates(kept, byEntity),
      ...this.closeTopics(),
      ...this.unused(kept),
      ...this.rejectedAfter(kept),
      ...this.waitingFindings(),
      ...this.crowded(byEntity),
      ...this.noteMentions(),
    ];
  }

  private keptByEntity(kept: ReadonlySet<number>): Map<string, number[]> {
    const byEntity: Map<string, number[]> = new Map();
    for (const row of this.store.all("SELECT fact, entity FROM about ORDER BY fact")) {
      const fact: number = numberAt(row, "fact");
      if (!kept.has(fact)) continue;
      const entity: string = textAt(row, "entity");
      const facts: number[] = byEntity.get(entity) ?? [];
      facts.push(fact);
      byEntity.set(entity, facts);
    }
    return byEntity;
  }

  private staleFindings(kept: readonly FactRecord[]): Finding[] {
    const found: Finding[] = [];
    for (const { id, source } of kept) {
      if (!HASHED_SOURCES.includes(source)) continue;
      const stale: string[] = this.entities.hashes.staleOf(this.entities.aboutOf(id));
      if (stale.length > 0) found.push(factFinding(`stale #${id}: ${stale.join("; ")}`, [id]));
    }
    return found;
  }

  private duplicates(
    kept: readonly FactRecord[],
    byEntity: ReadonlyMap<string, number[]>,
  ): Finding[] {
    const words: Map<number, FactWords> = new Map(
      kept.map((fact) => [fact.id, factWordsOf(fact.text)]),
    );
    const isPair = (first: number, second: number): boolean => {
      const left: FactWords | undefined = words.get(first);
      const right: FactWords | undefined = words.get(second);
      return left !== undefined && right !== undefined && isDuplicate(left, right);
    };
    const pairs: Map<string, { first: number; second: number }> = new Map();
    for (const facts of byEntity.values()) {
      facts.forEach((first, index) => {
        for (const second of facts.slice(index + 1)) {
          if (isPair(first, second)) pairs.set(`${first},${second}`, { first, second });
        }
      });
    }
    return [...pairs.values()]
      .sort((left, right) => left.first - right.first || left.second - right.second)
      .map(({ first, second }) => factFinding(`duplicate #${first} #${second}`, [first, second]));
  }

  private closeTopics(): Finding[] {
    const found: Finding[] = [];
    const topics: { id: string; name: string }[] = this.store
      .all("SELECT id, name FROM entity WHERE kind = 'topic' ORDER BY id")
      .map((row) => ({ id: textAt(row, "id"), name: textAt(row, "name") }));
    topics.forEach((first, index) => {
      for (const second of topics.slice(index + 1)) {
        if (!mayBeOneTopic(splitId(first.id).rest, splitId(second.id).rest)) continue;
        found.push({
          line: `close topics ${first.name} | ${second.name}`,
          facts: [],
          entities: [first.id, second.id],
        });
      }
    });
    return found;
  }

  private unused(kept: readonly FactRecord[]): Finding[] {
    const cutoff: number = this.store.now() - UNUSED_DAYS * SECONDS_PER_DAY;
    return kept
      .filter((fact) => !fact.confirmed && (fact.usedAt ?? fact.writtenAt) < cutoff)
      .map((fact) => factFinding(`unused #${fact.id}`, [fact.id]));
  }

  private rejectedAfter(kept: readonly FactRecord[]): Finding[] {
    return kept
      .filter(
        (fact) =>
          fact.timesBriefed >= MIN_BRIEFS_TO_JUDGE &&
          fact.rejectedAfterBrief >= MIN_REJECTIONS_TO_FLAG &&
          fact.rejectedAfterBrief > fact.passedAfterBrief,
      )
      .map((fact) =>
        factFinding(
          `#${fact.id} handed to ${fact.timesBriefed} runs, ${fact.rejectedAfterBrief} were ` +
            "rejected after it: read it again, or forget it",
          [fact.id],
        ),
      );
  }

  private waitingFindings(): Finding[] {
    return this.facts
      .unowned()
      .map(({ fact, request }) => factFinding(`waiting #${fact}: ${request.why}`, [fact]));
  }

  private crowded(byEntity: ReadonlyMap<string, number[]>): Finding[] {
    return [...byEntity]
      .filter(([, facts]) => facts.length > CROWDED_FACTS)
      .map(([entity, facts]) => ({
        line: `crowded ${this.entities.labelOf(entity)}: ${facts.length} kept facts`,
        facts: [],
        entities: [entity],
      }));
  }

  private noteMentions(): Finding[] {
    const found: Finding[] = [];
    for (const row of this.store.all("SELECT id FROM entity WHERE kind = 'note' ORDER BY id")) {
      const note: string = textAt(row, "id");
      const targets: string[] = this.store
        .all("SELECT dst FROM edge WHERE src = ? AND rel = 'mentions' ORDER BY dst", note)
        .map((edge) => textAt(edge, "dst"));
      if (targets.length === 0) continue;
      const names: string = targets.map((target) => this.entities.labelOf(target)).join(", ");
      found.push({
        line: `note ${splitId(note).rest} mentions ${names}`,
        facts: [],
        entities: targets,
      });
    }
    return found;
  }

  context(found: readonly Finding[]): string {
    const ids: number[] = [
      ...found.flatMap((finding) => finding.facts),
      ...this.entities.factIdsAbout(found.flatMap((finding) => finding.entities)),
    ];
    return unique(ids)
      .filter((id) => this.facts.isKept(id))
      .slice(0, CONTEXT_MAX_FACTS)
      .map((id) => this.facts.describe(id))
      .join("\n");
  }

  private topic(name: string): string | null {
    const found: ResolvedEntity | null = normalizeName(name) ? this.entities.find(name) : null;
    return found && splitId(found.entity).kind === "topic" ? found.entity : null;
  }

  propose(proposals: readonly unknown[]): string[] {
    const shown: string[] = [];
    this.store.transaction(() => {
      this.store.run("DELETE FROM proposal");
      for (const item of proposals) {
        const proposal: Proposal | null = this.proposalFrom(item);
        if (proposal === null) continue;
        if (shown.length === MAX_PROPOSALS) break;
        shown.push(this.saveProposal(shown.length + 1, proposal));
      }
    });
    return shown;
  }

  private saveProposal(proposalNumber: number, proposal: Proposal): string {
    const { operation, ids, text, why } = proposal;
    this.store.run(
      "INSERT INTO proposal(n, op, ids, text, why, at) VALUES (?, ?, ?, ?, ?, ?)",
      proposalNumber,
      operation,
      JSON.stringify(ids),
      text,
      why,
      this.store.now(),
    );
    const rewritten: string = operation === "rewrite" ? ` → ${text}` : "";
    return `${proposalNumber}. ${operation} ${proposalTargetsText(proposal)}: ${why}${rewritten}`;
  }

  private proposalFrom(item: unknown): Proposal | null {
    if (!isRecord(item) || !Array.isArray(item.ids)) return null;
    const why: string = pythonTruthyText(item.why).trim().slice(0, MAX_TEXT);
    const named: string[] = item.ids.map((id) => textOf(id).trim());
    const text: string = pythonTruthyText(item.text).trim();
    const operation: unknown = item.op;
    if (named.length === 0 || why === "") return null;
    if (operation === "merge") return this.mergeFrom(named, { why, text });
    if (operation !== "retire" && operation !== "rewrite") return null;
    return this.factProposalFrom(operation, named, { why, text });
  }

  private mergeFrom(named: readonly string[], said: ProposalText): MergeProposal | null {
    const [from, into] = named;
    if (named.length !== 2) return null;
    const source: string | null = this.topic(from);
    const target: string | null = this.topic(into);
    if (!source || !target || source === target) return null;
    return { ...said, operation: "merge", ids: [from, into] };
  }

  private factProposalFrom(
    operation: FactProposal["operation"],
    named: readonly string[],
    said: ProposalText,
  ): FactProposal | null {
    if (!named.every((id) => /^#?\d+$/.test(id))) return null;
    const ids: number[] = unique(named.map((id) => Number(id.replace(/^#+/, ""))));
    if (!ids.every((id) => this.facts.isKept(id))) return null;
    const hasText: boolean = said.text.length >= 1 && said.text.length <= MAX_TEXT;
    if (operation === "rewrite" && !hasText) return null;
    return { ...said, operation, ids };
  }

  apply(proposalNumber: number): string {
    const row: SqlRow | undefined = this.store.get(
      "SELECT op, ids, text, why FROM proposal WHERE n = ?",
      proposalNumber,
    );
    if (row === undefined) return `no proposal #${proposalNumber} (run the memory routine first)`;
    const proposal: Proposal = proposalOf(row);
    return this.store.transaction(() => {
      this.store.run("DELETE FROM proposal WHERE n = ?", proposalNumber);
      if (proposal.operation === "merge") return this.applyMerge(proposalNumber, proposal);
      if (proposal.operation === "rewrite") return this.applyRewrite(proposalNumber, proposal);
      return this.applyRetire(proposalNumber, proposal);
    });
  }

  private appliedText(proposalNumber: number, proposal: Proposal): string {
    return `applied ${proposalNumber}: ${proposal.operation} ${proposalTargetsText(proposal)}`;
  }

  private applyRetire(proposalNumber: number, proposal: FactProposal): string {
    const left: string[] = proposal.ids
      .map((id) => this.facts.humanClose(id, proposal.why))
      .filter((outcome) => !outcome.done)
      .map((outcome) => outcome.text);
    return [this.appliedText(proposalNumber, proposal), ...left].join("\n");
  }

  private applyRewrite(proposalNumber: number, proposal: FactProposal): string {
    if (!proposal.ids.every((id) => this.facts.isKept(id))) {
      return `proposal #${proposalNumber} is out of date: one of ${proposalTargetsText(proposal)} changed`;
    }
    this.rewrite(proposal);
    return this.appliedText(proposalNumber, proposal);
  }

  private applyMerge(proposalNumber: number, proposal: MergeProposal): string {
    const source: string | null = this.topic(proposal.ids[0]);
    const target: string | null = this.topic(proposal.ids[1]);
    if (!(source && target) || source === target) {
      return `proposal #${proposalNumber} is out of date: a topic of ${proposalTargetsText(proposal)} is gone`;
    }
    this.merge(source, target);
    return this.appliedText(proposalNumber, proposal);
  }

  private rewrite({ ids, text, why }: FactProposal): void {
    const about: Map<string, number | null> = new Map();
    const rows: SqlRow[] = this.store.all(
      "SELECT entity, line FROM about WHERE fact IN (SELECT value FROM json_each(?)) " +
        "ORDER BY fact, rowid",
      JSON.stringify(ids),
    );
    for (const row of rows) {
      const entity: string = textAt(row, "entity");
      if (!about.has(entity)) about.set(entity, optionalNumberAt(row, "line"));
    }
    const { kind } = this.facts.requiredRecord(ids[0]);
    const writtenAt: number = this.store.now();
    const created: number = this.facts.add(
      {
        text,
        kind,
        source: "inferred",
        role: "human",
        writtenAt,
        state: "kept",
        confirmed: true,
      },
      about,
    );
    for (const fact of ids) {
      this.facts.close(new Caller("human"), {
        fact,
        why,
        replacedBy: created,
        retiredAt: writtenAt,
      });
    }
  }

  private merge(source: string, target: string): void {
    const moved: number[] = this.store
      .all("SELECT fact FROM about WHERE entity = ?", source)
      .map((row) => numberAt(row, "fact"));
    this.store.run("UPDATE OR IGNORE about SET entity = ? WHERE entity = ?", target, source);
    this.store.run("DELETE FROM about WHERE entity = ?", source);
    const from: SqlRow = this.store.getRequired(
      "SELECT name, aliases FROM entity WHERE id = ?",
      source,
    );
    const into: SqlRow = this.store.getRequired("SELECT aliases FROM entity WHERE id = ?", target);
    const merged: string[] = unique([
      ...aliasesOf(textAt(into, "aliases")),
      textAt(from, "name"),
      splitId(source).rest,
      ...aliasesOf(textAt(from, "aliases")),
    ]);
    this.store.run("UPDATE entity SET aliases = ? WHERE id = ?", JSON.stringify(merged), target);
    this.store.run("DELETE FROM edge WHERE src = ? OR dst = ?", source, source);
    this.entities.drop(source);
    this.entities.search.indexEntity(target);
    for (const fact of moved) this.entities.search.indexFact(fact);
  }
}
