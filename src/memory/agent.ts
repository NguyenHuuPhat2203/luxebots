/**
 * What an agent does with the memory: recall facts, remember one, forget one, and the brief it
 * is handed before it starts. Never the run's own feature in a brief, and never what waits for
 * a gate.
 */
import { ValueError } from "../std/compat.ts";
import type { Entities } from "./entities.ts";
import type { Facts } from "./facts.ts";
import {
  ABOUT_ERROR,
  BRIEF_HEAD,
  casefold,
  type EntityKind,
  eid,
  type FactRec,
  featureOf,
  isKind,
  isSource,
  type Kind,
  MAX_ABOUT,
  MAX_TEXT,
  NOTHING,
  now,
  type Outcome,
  parts,
  type Source,
  unique,
  type Who,
} from "./model.ts";
import type { Notes } from "./notes.ts";
import type { Store } from "./store.ts";

const RECALL_LINES = 20;
const BRIEF_LINES = 30;
const MAX_NOTES = 5; // note lines a search adds after the facts
// Keeps the facts of other features: a brief never shows the reader's own feature (bound once: who.feature). A lobby chat has no feature ("", see `Who.inLobby`), so NULLIF makes it `IS NOT NULL`, which every row meets: for a chat nothing is left out.
const NOT_OWN_FEATURE = "f.feature IS NOT NULLIF(?, '')";

/** A fact an agent states: `kind` and `source` are its claim, checked before anything is written. */
export interface Memo {
  text: string;
  kind: string;
  about: readonly string[];
  source: string;
  quote?: string | null;
  replaces?: readonly number[];
}

/** A checked `Memo`: its kind and source, and the entities it is about, by entity and line. */
interface Checked {
  kind: Kind;
  source: Source;
  targets: Map<string, number | null>;
}

/** A line of a brief and the facts it counts as read. */
interface Entry {
  line: string;
  facts: number[];
}

/** What a failed write says, as an outcome: a ValueError is the caller's mistake, anything else is a bug. */
function failed(e: unknown, id: number | null): Outcome {
  if (e instanceof ValueError) return { id, done: false, text: `error: ${e.message}` };
  throw e;
}

export class AgentMemory {
  private readonly store: Store;
  private readonly entities: Entities;
  private readonly notes: Notes;
  private readonly facts: Facts;

  constructor(store: Store, entities: Entities, notes: Notes, facts: Facts) {
    this.store = store;
    this.entities = entities;
    this.notes = notes;
    this.facts = facts;
  }

  /** Facts about things (and the neighbours one link away) and what a search finds, as lines; notes of the auto memory come last; `retired` also shows the closed ones. It writes too: it brings the notes up to date (`notes.sync`) and counts the facts it shows as read (`markUsed`). */
  recall(
    who: Who,
    query = "",
    about: readonly string[] = [],
    { retired = false }: { retired?: boolean } = {},
  ): string {
    this.notes.sync();
    if (about.length === 0 && query.trim() === "") return "error: give about or query";
    const roots: string[] = [];
    for (const name of about) {
      const found = this.entities.find(name);
      if (found) roots.push(found[0]);
    }
    const ids = this.entities.about(roots);
    for (const root of roots) ids.push(...this.entities.about(this.entities.neighbours(root)));
    const notes: string[] = [];
    const expr = this.entities.match(query);
    if (expr) {
      for (const { ref } of this.store.all<{ ref: string }>(
        "SELECT ref FROM search WHERE search MATCH ? ORDER BY bm25(search) LIMIT ?",
        expr,
        RECALL_LINES * 2,
      )) {
        const { kind, rest } = parts(ref);
        if (kind === "fact") {
          ids.push(Number(rest));
        } else if (kind === "note") {
          const title = this.entities.title(ref);
          if (title !== null && notes.length < MAX_NOTES) notes.push(`note ${rest}: ${title}`);
        } else {
          ids.push(...this.entities.about([ref]));
        }
      }
    }
    const shown = unique(ids)
      .filter((fact) => this.facts.visible(who, fact, retired))
      .slice(0, RECALL_LINES);
    this.facts.markUsed(shown);
    const lines = [...shown.map((f) => this.facts.line(f)), ...notes];
    return lines.join("\n") || NOTHING;
  }

  /** Record one fact; what is wrong with it comes back as `error: ...` and nothing is written, not even the entities its `about` would have created. */
  remember(who: Who, memo: Memo): Outcome {
    try {
      return this.store.tx(() => this.write(who, memo));
    } catch (e) {
      return failed(e, null);
    }
  }

  private write(who: Who, memo: Memo): Outcome {
    const text = memo.text.trim();
    const { kind, source, targets } = this.checked(who, text, memo);
    const replaces = memo.replaces ?? [];
    const old = unique(replaces);
    for (const fact of old) this.facts.open(who, fact);
    const at = now();
    const created = this.facts.add(
      {
        text,
        kind,
        source,
        quote: memo.quote ?? null,
        role: who.role,
        feature: who.feature,
        task: who.task,
        chat: who.chat,
        at,
        state: who.gated ? "pending" : "kept",
        confirmed: source === "said",
      },
      targets,
    );
    for (const fact of old) this.facts.close(who, fact, `replaced by #${created}`, created, at);
    let out = `remembered #${created}`;
    if (who.gated) out += " (waiting for the human at the next gate)";
    const similar = this.similar(who, created, text, targets, new Set(replaces));
    if (similar.length > 0) {
      out +=
        "\nSimilar facts already recorded " +
        "(if one is now wrong, forget it, or pass replaces next time):\n" +
        similar.join("\n");
    }
    return { id: created, done: true, text: out };
  }

  /**
   * What a new fact says and is about must hold before anything is written: the entities it is
   * about (made as they are named, undone with the transaction if this throws), by entity and line.
   */
  private checked(who: Who, text: string, memo: Memo): Checked {
    const { kind, source, about } = memo;
    const quote = memo.quote ?? "";
    if (!(text.length >= 1 && text.length <= MAX_TEXT)) {
      throw new ValueError(`text is 1 to ${MAX_TEXT} characters`);
    }
    if (!isKind(kind)) {
      throw new ValueError(
        "kind is project, reference or decision; " +
          "the human and how they like to work go in your auto memory",
      );
    }
    if (!isSource(source)) throw new ValueError("source is said, read, decided or inferred");
    if (!(about.length >= 1 && about.length <= MAX_ABOUT)) throw new ValueError(ABOUT_ERROR);
    const targets = new Map<string, number | null>();
    for (const name of about) {
      const [entity, line] = this.entities.resolve(name);
      if (!targets.has(entity)) targets.set(entity, line);
    }
    const aboutKind = (k: EntityKind) => [...targets.keys()].some((t) => parts(t).kind === k);
    if (source === "read" && !aboutKind("file")) throw new ValueError("read needs a file in about");
    if (source === "decided" && !aboutKind("feature")) {
      throw new ValueError("decided needs a feature id in about");
    }
    if (source === "said") {
      if (quote.trim() === "") throw new ValueError("said needs quote: the human's exact words");
      const squash = (s: string) => s.split(/\s+/).filter(Boolean).join(" ");
      const heard = casefold(squash(who.heard ? who.heard() : ""));
      if (!heard.includes(casefold(squash(quote)))) {
        throw new ValueError(
          "that quote is not in what the human wrote here; " +
            "use source inferred, or quote them exactly",
        );
      }
    }
    return { kind, source, targets };
  }

  /** The facts `who` sees that share a thing with the new one and read like it (at most 3). */
  private similar(
    who: Who,
    created: number,
    text: string,
    targets: Map<string, number | null>,
    skip: Set<number>,
  ): string[] {
    const expr = this.entities.match(text);
    if (!expr) return [];
    const out: number[] = [];
    for (const { ref } of this.store.all<{ ref: string }>(
      "SELECT ref FROM search WHERE search MATCH ? AND ref LIKE 'fact:%' " +
        "ORDER BY bm25(search) LIMIT 50",
      expr,
    )) {
      const fact = Number(parts(ref).rest);
      if (fact === created || skip.has(fact) || out.length === 3) continue;
      if (!this.facts.visible(who, fact, false)) continue;
      if (this.entities.aboutOf(fact).some((a) => targets.has(a.entity))) out.push(fact);
    }
    return out.map((f) => this.facts.line(f));
  }

  /** Retire a fact with why (and what replaces it); the row stays as history. A feature's own unapproved fact is dropped instead (it was never kept), and a human's gate decides a retirement requested inside a feature. */
  forget(who: Who, fact: number, why: string, replacedBy: number | null = null): Outcome {
    try {
      return this.store.tx(() => {
        this.facts.open(who, fact);
        if (replacedBy !== null && !this.facts.has(replacedBy)) {
          throw new ValueError(`no fact #${replacedBy}`);
        }
        return this.facts.close(who, fact, why.trim(), replacedBy, now());
      });
    } catch (e) {
      return failed(e, fact);
    }
  }

  /**
   * What the team recorded that bears on a coder's files, as lines it is handed up front: per
   * file, the decisions on it (rejections first), the facts about it, and the features that
   * changed it.
   */
  briefFiles(who: Who, files: readonly string[]): string {
    const seen = new Set<number>();
    const entries: Entry[] = [];
    for (const name of files) {
      const found = this.entities.find(name);
      if (!found) continue;
      const target = found[0];
      const { kind, rest: file } = parts(target);
      if (kind !== "file") continue;
      for (const id of [...this.decisionsOn(who, target), ...this.factsOn(who, target)]) {
        if (seen.has(id)) continue;
        seen.add(id);
        entries.push({ line: `- ${file} · ${this.facts.line(id)}`, facts: [id] });
      }
      entries.push(...this.changedBy(who, target, file));
    }
    return this.handOverMarkingRead(entries);
  }

  /** The kept decisions about a file, or about a task that touched or changed it: rejections first, then newest. */
  private decisionsOn(who: Who, target: string): number[] {
    return this.store
      .all<Pick<FactRec, "id">>(
        "SELECT f.id FROM fact f WHERE f.kind = 'decision' AND f.state = 'kept' " +
          `AND ${NOT_OWN_FEATURE} ` +
          "AND (EXISTS (SELECT 1 FROM about a WHERE a.fact = f.id AND a.entity = ?) " +
          "OR (f.task IS NOT NULL AND EXISTS (SELECT 1 FROM edge e " +
          "WHERE e.src = 'task:' || f.feature || '/' || f.task " +
          "AND e.rel IN ('touches', 'changed') AND e.dst = ?))) " +
          "ORDER BY f.verdict IS 'rejected' DESC, f.at DESC, f.id DESC",
        who.feature,
        target,
        target,
      )
      .map((f) => f.id);
  }

  /** The kept facts about a file: confirmed first, then most read, then newest. */
  private factsOn(who: Who, target: string): number[] {
    return this.store
      .all<Pick<FactRec, "id">>(
        "SELECT f.id FROM fact f JOIN about a ON a.fact = f.id WHERE a.entity = ? " +
          `AND f.state = 'kept' AND ${NOT_OWN_FEATURE} ` +
          "ORDER BY f.confirmed DESC, f.used DESC, f.at DESC",
        target,
        who.feature,
      )
      .map((f) => f.id);
  }

  /** A line for each other feature that changed the file. */
  private changedBy(who: Who, target: string, file: string): Entry[] {
    const features = unique(
      this.store
        .all<{ src: string }>(
          "SELECT src FROM edge WHERE dst = ? AND rel = 'changed' AND src LIKE 'task:%' " +
            "ORDER BY rowid",
          target,
        )
        .map((e) => featureOf(e.src)),
    );
    return features
      .filter((fid) => fid !== who.feature)
      .map((fid) => ({
        line: `- ${file} · feature ${fid} "${this.entities.title(eid("feature", fid)) ?? fid}" changed it`,
        facts: [],
      }));
  }

  /**
   * What the team recorded that bears on a request, as lines the agent is handed up front: the
   * close features with their decisions (at most 5), then the top facts (at most 8).
   */
  briefRequest(who: Who, text: string): string {
    const expr = this.entities.match(text);
    if (!expr) return "";
    const seen = new Set<number>();
    const entries: Entry[] = [];
    const refs = this.store
      .all<{ ref: string }>(
        "SELECT ref FROM search WHERE search MATCH ? ORDER BY bm25(search) LIMIT 100",
        expr,
      )
      .map((r) => r.ref);
    const features = refs
      .map(parts)
      .filter((r) => r.kind === "feature" && r.rest !== who.feature)
      .map((r) => r.rest);
    for (const fid of features.slice(0, 5)) {
      const name = this.entities.title(eid("feature", fid)) ?? fid;
      const decisions = this.store.all<Pick<FactRec, "id" | "text">>(
        "SELECT f.id, f.text FROM fact f JOIN about a ON a.fact = f.id " +
          `WHERE a.entity = ? AND f.kind = 'decision' AND f.state = 'kept' AND ${NOT_OWN_FEATURE} ` +
          "ORDER BY f.at DESC, f.id DESC LIMIT 2",
        eid("feature", fid),
        who.feature,
      );
      for (const d of decisions) seen.add(d.id);
      const tail = decisions.length > 0 ? `: ${decisions.map((d) => d.text).join("; ")}` : "";
      entries.push({
        line: `- feature ${fid} "${name}"${tail}`,
        facts: decisions.map((d) => d.id),
      });
    }
    let shown = 0;
    for (const ref of refs) {
      const { kind, rest } = parts(ref);
      if (kind !== "fact" || shown === 8) continue;
      const fact = Number(rest);
      const ok = this.store.get(
        `SELECT 1 FROM fact f WHERE f.id = ? AND f.state = 'kept' AND ${NOT_OWN_FEATURE}`,
        fact,
        who.feature,
      );
      if (ok && !seen.has(fact)) {
        shown += 1;
        seen.add(fact);
        entries.push({ line: `- ${this.facts.line(fact)}`, facts: [fact] });
      }
    }
    return this.handOverMarkingRead(entries);
  }

  /** The brief as text: nothing when there are no lines; past the cap the rest is one line that says how many. It writes: only what is shown counts as read (`markUsed`). */
  private handOverMarkingRead(lines: readonly Entry[]): string {
    if (lines.length === 0) return "";
    let entries = lines;
    if (entries.length > BRIEF_LINES) {
      const hidden = entries.length - (BRIEF_LINES - 1);
      entries = [
        ...entries.slice(0, BRIEF_LINES - 1),
        { line: `...${hidden} more: recall(about=[...])`, facts: [] },
      ];
    }
    this.facts.markUsed(entries.flatMap((e) => e.facts));
    return `${BRIEF_HEAD}\n${entries.map((e) => e.line).join("\n")}`;
  }
}
