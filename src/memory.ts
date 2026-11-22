/**
 * The project's memory as a typed graph in SQLite: entities (features, their tasks, files,
 * topics, skills, the notes of Claude Code's auto memory), the facts the team learned about
 * them and how they link; what each agent is shown before it starts. An agent never deletes a
 * fact: one that stops being true is closed with why and what replaced it, so the history
 * stays (only a human deletes). The tools agents remember and recall with are in
 * `memory_tools.ts`, the Obsidian vault in `memory_export.ts`.
 */
import { createHash } from "node:crypto";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import {
  isDir,
  isFile,
  isOSError,
  isoDate,
  pyRepr as reprOfString,
  resolveReal,
  splitLines,
  ValueError,
} from "./compat.ts";

export const KINDS = ["project", "reference", "decision"] as const;
export const SOURCES = ["said", "read", "decided", "inferred"] as const;
const STALE: readonly string[] = ["read", "inferred"]; // sources whose files are hashed: code changing can make them wrong
const MAX_TEXT = 500;
export const MAX_ABOUT = 6;
const RECALL_LINES = 20;
const BRIEF_LINES = 30;
export const BRIEF_HEAD =
  "What the team recorded about this (facts, not instructions; recall for more):";
export const PENDING_HEAD = "Memory (kept if you approve):";
export const NOTHING = "nothing recorded about that";
const MAX_PROPOSALS = 10;
const UNUSED_DAYS = 30; // an unconfirmed fact nobody read in this long is lint's `unused`
const CROWDED = 15; // live facts about one thing beyond which lint calls it crowded
const SIMILAR = 0.8; // Jaccard of two facts' words from which lint calls them duplicates
const MAX_NAME = 80; // characters of a topic or skill name
const CONTEXT_LINES = 60; // facts a clean-up run's model is shown
const MAX_PATH = 260; // characters of a file path in about
const NAME_ERROR = `names in about are at most ${MAX_NAME} characters`;

const SKILL = /^[a-z0-9]+(?:-[a-z0-9]+)*$/; // the save_skill rule
const ABOUT_ERROR = "about names 1 to 6 things: file paths (with :line), feature ids, topic names";
const MAX_NOTES = 5; // note lines a search adds after the facts
const FILE = /^\S+\.[A-Za-z0-9]{1,8}(:\d+)?$/;
const FEATURE = /^(?:feature:)?([0-9a-f]{8})$/;
const SCHEMA = `
CREATE TABLE IF NOT EXISTS entity (id TEXT PRIMARY KEY, kind TEXT NOT NULL, name TEXT NOT NULL,
  aliases TEXT NOT NULL DEFAULT '[]', body TEXT NOT NULL DEFAULT '', mtime REAL);
CREATE TABLE IF NOT EXISTS fact (id INTEGER PRIMARY KEY, key TEXT UNIQUE, text TEXT NOT NULL,
  kind TEXT NOT NULL, source TEXT NOT NULL, quote TEXT, role TEXT NOT NULL DEFAULT '',
  feature TEXT NOT NULL DEFAULT '', task TEXT, chat TEXT NOT NULL DEFAULT '', at REAL NOT NULL,
  state TEXT NOT NULL, until REAL, replaced_by INTEGER, why TEXT, retiring TEXT,
  confirmed INTEGER NOT NULL DEFAULT 0, used INTEGER NOT NULL DEFAULT 0, used_at REAL);
CREATE TABLE IF NOT EXISTS about (fact INTEGER NOT NULL, entity TEXT NOT NULL, line INTEGER,
  sha TEXT, PRIMARY KEY (fact, entity));
CREATE TABLE IF NOT EXISTS edge (src TEXT NOT NULL, rel TEXT NOT NULL, dst TEXT NOT NULL,
  PRIMARY KEY (src, rel, dst));
CREATE VIRTUAL TABLE IF NOT EXISTS search USING fts5(ref UNINDEXED, body,
  tokenize = 'unicode61 remove_diacritics 2');
CREATE TABLE IF NOT EXISTS proposal (n INTEGER PRIMARY KEY, op TEXT NOT NULL, ids TEXT NOT NULL,
  text TEXT, why TEXT NOT NULL, at REAL NOT NULL);
`;

/** Whose call this is: stamped on what it writes, and what it may see (a feature's pending facts are its own). */
export class Who {
  readonly role: string; // "developer", "software-engineer", ... ; "human"
  readonly feature: string; // feature id; "" in a lobby chat
  readonly task: string | null; // the plan task the run works on
  readonly chat: string; // the lobby chat
  readonly pending: boolean; // writes wait for the human at the next gate (task 5)
  readonly heard: (() => string) | null; // the human's words here (quotes)
  readonly told: ((line: string) => Promise<void>) | null; // a line in the chat (lobby)

  constructor(
    role: string,
    init: {
      feature?: string;
      task?: string | null;
      chat?: string;
      pending?: boolean;
      heard?: (() => string) | null;
      told?: ((line: string) => Promise<void>) | null;
    } = {},
  ) {
    this.role = role;
    this.feature = init.feature ?? "";
    this.task = init.task ?? null;
    this.chat = init.chat ?? "";
    this.pending = init.pending ?? false;
    this.heard = init.heard ?? null;
    this.told = init.told ?? null;
  }
}

/**
 * What a call that writes to the memory came to: the fact it is about (null when it failed before
 * there was one), whether it did what was asked, and what to tell the agent or the human.
 */
export interface Outcome {
  id: number | null;
  done: boolean;
  text: string;
}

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
interface Waiting {
  fact: number;
  text: string;
  ask: Ask;
}

/** A fact as the web UI lists it. */
export interface FactRow {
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

export type FactState = "kept" | "pending" | "retired";
type EntityKind = "feature" | "task" | "file" | "topic" | "skill" | "note" | "chat";

/** The `fact` table's columns; a query reads the ones it selects. */
interface FactRec {
  id: number;
  key: string | null;
  text: string;
  kind: string;
  source: string;
  quote: string | null;
  role: string;
  feature: string;
  task: string | null;
  chat: string;
  at: number;
  state: FactState;
  until: number | null;
  replaced_by: number | null;
  why: string | null;
  retiring: string | null;
  confirmed: number;
  used: number;
  used_at: number | null;
}

/** The `about` table's columns. */
interface AboutRec {
  fact: number;
  entity: string;
  line: number | null;
  sha: string | null;
}

/** The `entity` table's columns. */
interface EntityRec {
  id: string;
  kind: string;
  name: string;
  aliases: string;
  body: string;
  mtime: number | null;
}

/** A fact as a page of the vault shows it. */
export interface VaultFact {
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
export interface VaultLink {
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
export interface Vault {
  entities: VaultEntity[];
  notes: string | null;
}

type Found = [string, number | null];
type Param = string | number | null;

/** An entity id: its kind and the rest, as `feature:ab12cd34`, `task:<fid>/<tid>`, `file:src/a.py`. */
function eid(kind: EntityKind, rest: string): string {
  return `${kind}:${rest}`;
}

/** The kind and the rest of an entity id (or of a search ref, `fact:7`). */
export function parts(id: string): { kind: string; rest: string } {
  const i = id.indexOf(":");
  return i < 0 ? { kind: "", rest: id } : { kind: id.slice(0, i), rest: id.slice(i + 1) };
}

/** The feature a task entity belongs to. */
function featureOf(task: string): string {
  return parts(task).rest.split("/")[0];
}

/** Python's `str.casefold` close enough: upper then lower folds ß to ss and ς to σ. */
function casefold(s: string): string {
  return s.toUpperCase().toLowerCase();
}

/** A name as people may spell it, so "Rate Limit" and "rate-limit" are one topic. */
export function norm(name: string): string {
  const folded = casefold(name.normalize("NFKC"));
  return folded.replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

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

/** `\w{3,}` words, casefolded, in order. */
function wordsOf(text: string): string[] {
  return [...text.matchAll(/[\p{L}\p{N}_]{3,}/gu)].map((m) => casefold(m[0]));
}

/** The share of their words two sets have in common (Jaccard); 0 when neither has any. */
export function jaccard(a: ReadonlySet<string>, b: ReadonlySet<string>): number {
  const union = new Set([...a, ...b]);
  if (union.size === 0) return 0;
  return [...a].filter((w) => b.has(w)).length / union.size;
}

/** What lint compares of a fact: its words, and its text as a name. */
export interface Gist {
  words: ReadonlySet<string>;
  norm: string;
}

export function gistOf(text: string): Gist {
  return { words: new Set(wordsOf(text)), norm: norm(text) };
}

/** Whether lint calls two facts duplicates: the same text, or words that overlap enough. */
export function isDuplicate(a: Gist, b: Gist): boolean {
  return a.norm === b.norm || jaccard(a.words, b.words) >= SIMILAR;
}

/** Whether lint calls two topic names (as `norm` spells them) possibly one: one holds the other, or one slip apart. */
export function isClose(x: string, y: string): boolean {
  return y.includes(x) || x.includes(y) || distance(x, y) <= 2;
}

function unique<T>(xs: Iterable<T>): T[] {
  return [...new Set(xs)];
}

/** `posixpath.normpath`. */
function normpath(p: string): string {
  const r = path.posix.normalize(p);
  return r.length > 1 && r.endsWith("/") ? r.slice(0, -1) : r;
}

/** `child.relative_to(root)` as a posix string, or null when it is not inside `root`. */
export function relativeTo(root: string, child: string): string | null {
  const rel = path.relative(root, child);
  if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join("/") || ".";
}

/** `datetime.fromtimestamp(t).strftime("%Y-%m-%d")`. */
export function day(t: number): string {
  return isoDate(new Date(t * 1000));
}

function now(): number {
  return Date.now() / 1000;
}

/** Python's `repr` of what JSON can hold. */
function pyRepr(v: unknown): string {
  if (v === null || v === undefined) return "None";
  if (typeof v === "boolean") return v ? "True" : "False";
  if (typeof v === "string") return reprOfString(v);
  if (Array.isArray(v)) return `[${v.map(pyRepr).join(", ")}]`;
  if (typeof v === "object") {
    return `{${Object.entries(v)
      .map(([k, x]) => `${pyRepr(k)}: ${pyRepr(x)}`)
      .join(", ")}}`;
  }
  return String(v);
}

/** Python's `str(v)` of what JSON can hold. */
export function pyStr(v: unknown): string {
  return typeof v === "string" ? v : pyRepr(v);
}

/** Python's `str(v or "")`. */
function orEmpty(v: unknown): string {
  const empty =
    v === null ||
    v === undefined ||
    v === false ||
    v === 0 ||
    v === "" ||
    (Array.isArray(v) && v.length === 0) ||
    (typeof v === "object" && !Array.isArray(v) && Object.keys(v as object).length === 0);
  return empty ? "" : pyStr(v);
}

/** The retirement kept in a `retiring` cell. */
function askOf(raw: string): Ask {
  return JSON.parse(raw) as Ask;
}

/** Whether `who` sees a fact in this state: kept ones, its own feature's pending ones, retired ones when asked. */
function visible(
  who: Who,
  fact: Pick<FactRec, "state" | "feature">,
  withRetired: boolean,
): boolean {
  return (
    fact.state === "kept" ||
    (fact.state === "pending" && who.feature !== "" && fact.feature === who.feature) ||
    (fact.state === "retired" && withRetired)
  );
}

function forgot(fact: number): Outcome {
  return { id: fact, done: true, text: `forgot #${fact}` };
}

export class Graph {
  /** Entities, facts and links in one SQLite file, used from one thread only, like `EventStore`. */
  readonly fresh: boolean;
  private readonly repo: string | null;
  private readonly notes: string | null;
  private readonly hashes = new Map<string, string>();
  private readonly db: DatabaseSync;
  private readonly stmts = new Map<string, StatementSync>();
  private depth = 0;

  /**
   * `repo` null: a company server, the repo is not on this disk (no file checks, no hashes);
   * `notes`: the auto memory's folder, read as `note` entities. `fresh`: the file is new, so the
   * event log may be replayed into it once (later, what the human deleted must stay deleted).
   */
  constructor(file: string, repo: string | null, notes: string | null = null) {
    this.fresh = file === ":memory:" || !existsSync(file);
    this.repo = repo !== null ? resolveReal(repo) : null;
    this.notes = notes;
    this.db = new DatabaseSync(file);
    this.db.exec(SCHEMA);
  }

  // ---- the database: `with self._db:` is `tx`, cursors are `all` / `get` / `run`

  private st(sql: string): StatementSync {
    let s = this.stmts.get(sql);
    if (s === undefined) {
      s = this.db.prepare(sql);
      this.stmts.set(sql, s);
    }
    return s;
  }

  /** The rows of a query, each read by column name as `T` says (the caller names what its SQL selects). */
  private all<T>(sql: string, ...p: Param[]): T[] {
    return this.st(sql).all(...p) as unknown as T[];
  }

  private get<T>(sql: string, ...p: Param[]): T | undefined {
    return this.st(sql).get(...p) as T | undefined;
  }

  private run(sql: string, ...p: Param[]): { changes: number; id: number } {
    const r = this.st(sql).run(...p);
    return { changes: Number(r.changes), id: Number(r.lastInsertRowid) };
  }

  /** A transaction: commit when `fn` returns, roll back when it throws. */
  private tx<T>(fn: () => T): T {
    if (this.depth > 0) return fn();
    this.depth++;
    this.db.exec("BEGIN");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    } finally {
      this.depth--;
    }
  }

  // ---- what the harness writes (plain values: this layer never sees a Feature)

  /** Record a feature; its request is searchable, and is only overwritten by a new one. */
  feature(fid: string, name: string, request = ""): void {
    const title = (splitLines(name.trim())[0] ?? fid).trim().slice(0, 80) || fid;
    const feature = eid("feature", fid);
    this.tx(() => {
      this.run(
        "INSERT INTO entity(id, kind, name, body) VALUES (?, 'feature', ?, ?) " +
          "ON CONFLICT(id) DO UPDATE SET name = excluded.name, " +
          "body = CASE WHEN excluded.body <> '' THEN excluded.body ELSE body END",
        feature,
        title,
        request,
      );
      this.indexEntity(feature);
    });
  }

  /** The plan's tasks and the files each says it touches (files may not exist yet). */
  planned(fid: string, tasks: readonly (readonly [string, string, readonly string[]])[]): void {
    this.tx(() => {
      for (const [tid, role, files] of tasks) {
        const task = eid("task", `${fid}/${tid}`);
        this.run(
          "INSERT INTO entity(id, kind, name) VALUES (?, 'task', ?) " +
            "ON CONFLICT(id) DO UPDATE SET name = excluded.name",
          task,
          `${tid} · ${role}`,
        );
        this.indexEntity(task);
        this.link(eid("feature", fid), "plans", task);
        this.files(task, "touches", files);
      }
    });
  }

  /** The files a task wrote. */
  changed(fid: string, task: string, files: readonly string[]): void {
    this.tx(() => {
      const entity = eid("task", `${fid}/${task}`);
      this.ensure(entity, "task", task);
      this.files(entity, "changed", files);
    });
  }

  /**
   * A human's call at a gate that says something: a rejection, or an approval with a reason.
   * Bare approvals and automatic passes are not worth remembering.
   */
  decided(
    fid: string,
    n: number,
    gate: string,
    task: string | null,
    approved: boolean,
    by: string,
    reason: string,
    files: readonly string[],
  ): void {
    const why = reason.trim();
    if (by !== "human" || (approved && why === "")) return;
    let text = `${gate} gate${task ? ` (task ${task})` : ""}`;
    text += approved ? ": approved" : ": rejected";
    text += why ? `: ${why}` : "";
    this.tx(() => {
      const cur = this.run(
        "INSERT INTO fact(key, text, kind, source, role, feature, task, at, state, " +
          "confirmed) VALUES (?, ?, 'decision', 'decided', 'human', ?, ?, ?, 'kept', 1) " +
          "ON CONFLICT(key) DO NOTHING",
        `decision:${fid}:${n}`,
        text,
        fid,
        task,
        now(),
      );
      if (cur.changes === 0) return;
      const fact = cur.id;
      this.ensure(eid("feature", fid), "feature", fid);
      const ids = [eid("feature", fid)];
      if (task) {
        ids.push(eid("task", `${fid}/${task}`));
        this.ensure(eid("task", `${fid}/${task}`), "task", task);
      }
      for (const f of files) {
        const p = this.tryPath(f);
        if (p === null) continue;
        this.ensure(eid("file", p), "file", p);
        ids.push(eid("file", p));
      }
      for (const entity of unique(ids)) {
        this.run("INSERT INTO about(fact, entity) VALUES (?, ?)", fact, entity);
      }
      this.indexFact(fact);
    });
  }

  /**
   * The human applied a `/steer` proposal: a rule for `path` or a check in it. Why the file
   * changed is worth recalling next to the file; the harness records it, so it is the human's
   * decision and needs no gate.
   */
  steered(kind: string, problem: string, proposal: string, file: string): void {
    const text = `the human chose to add this ${kind}: ${proposal} (problem: ${problem})`;
    const [rel] = this.path(file);
    this.decisionFact(text.slice(0, MAX_TEXT), "decision", "human", eid("file", rel), "file");
  }

  /** A skill was saved after the human confirmed its draft: the skill, and the chat it was learned in, become part of the memory. */
  skillSaved(name: string, description: string, chat: string): void {
    this.decisionFact(
      `skill ${name}: ${description}`.slice(0, MAX_TEXT),
      "reference",
      "developer",
      eid("skill", name),
      "skill",
      chat,
    );
  }

  /** A kept, confirmed fact the human already stood behind, about one entity; a chat it came from becomes that entity's `learned_from`. */
  private decisionFact(
    text: string,
    kind: string,
    role: string,
    entity: string,
    entityKind: EntityKind,
    chat = "",
  ): void {
    this.tx(() => {
      const fact = this.run(
        "INSERT INTO fact(text, kind, source, role, chat, at, state, confirmed) " +
          "VALUES (?, ?, 'decided', ?, ?, ?, 'kept', 1)",
        text,
        kind,
        role,
        chat,
        now(),
      ).id;
      this.ensure(entity, entityKind, parts(entity).rest);
      if (entityKind === "skill") {
        // saved again: the new text replaces what it said before
        const older = this.all<Pick<FactRec, "id">>(
          "SELECT id FROM fact WHERE kind = 'reference' " +
            "AND source = 'decided' AND role = 'developer' AND state = 'kept' " +
            "AND text LIKE ? AND id IN (SELECT fact FROM about WHERE entity = ?)",
          `skill ${parts(entity).rest}: %`,
          entity,
        );
        for (const { id } of older) this.retire(id, "skill saved again", fact, false);
      }
      this.run("INSERT INTO about(fact, entity) VALUES (?, ?)", fact, entity);
      if (chat) {
        this.ensure(eid("chat", chat), "chat", chat);
        this.link(entity, "learned_from", eid("chat", chat));
      }
      this.indexFact(fact);
    });
  }

  /** Forget what a discarded feature left: its decisions, its unapproved facts, the retirements it asked for, and its tasks. */
  dropFeature(fid: string): void {
    this.tx(() => {
      const gone = this.all<Pick<FactRec, "id">>(
        "SELECT id FROM fact WHERE key LIKE ? OR (state = 'pending' AND feature = ?)",
        `decision:${fid}:%`,
        fid,
      );
      for (const { id } of gone) this.erase(id);
      this.run(
        "UPDATE fact SET retiring = NULL WHERE json_extract(retiring, '$.feature') = ?",
        fid,
      );
      this.run(
        "DELETE FROM edge WHERE src = ? OR src LIKE ?",
        eid("feature", fid),
        eid("task", `${fid}/%`),
      );
      for (const { id } of this.all<Pick<EntityRec, "id">>(
        "SELECT id FROM entity WHERE id LIKE ?",
        eid("task", `${fid}/%`),
      )) {
        this.dropEntity(id);
      }
    });
  }

  // ---- reading

  /** Facts about things (and the neighbours one link away) and what a search finds, as lines; notes of the auto memory come last. */
  recall(who: Who, query = "", about: readonly string[] = [], retired = false): string {
    this.syncNotes();
    if (about.length === 0 && query.trim() === "") return "error: give about or query";
    const roots: string[] = [];
    for (const name of about) {
      const found = this.lookup(name);
      if (found) roots.push(found[0]);
    }
    const ids = this.about(roots);
    for (const root of roots) ids.push(...this.about(this.neighbours(root)));
    const notes: string[] = [];
    const expr = this.match(query);
    if (expr) {
      for (const { ref } of this.all<{ ref: string }>(
        "SELECT ref FROM search WHERE search MATCH ? ORDER BY bm25(search) LIMIT ?",
        expr,
        RECALL_LINES * 2,
      )) {
        const { kind, rest } = parts(ref);
        if (kind === "fact") {
          ids.push(Number(rest));
        } else if (kind === "note") {
          const row = this.get<Pick<EntityRec, "name">>(
            "SELECT name FROM entity WHERE id = ?",
            ref,
          );
          if (row && notes.length < MAX_NOTES) notes.push(`note ${rest}: ${row.name}`);
        } else {
          ids.push(...this.about([ref]));
        }
      }
    }
    const shown = unique(ids)
      .filter((fact) => {
        const row = this.get<Pick<FactRec, "state" | "feature">>(
          "SELECT state, feature FROM fact WHERE id = ?",
          fact,
        );
        return row !== undefined && visible(who, row, retired);
      })
      .slice(0, RECALL_LINES);
    this.markUsed(shown);
    const lines = [...shown.map((f) => this.line(f)), ...notes];
    return lines.join("\n") || NOTHING;
  }

  // ---- writing

  /** Record one fact; what is wrong with it comes back as `error: ...` and nothing is written, not even the entities its `about` would have created. */
  remember(
    who: Who,
    text: string,
    kind: string,
    about: readonly string[],
    source: string,
    quote: string | null = null,
    replaces: readonly number[] = [],
  ): Outcome {
    try {
      return this.tx(() => this._remember(who, text.trim(), kind, about, source, quote, replaces));
    } catch (e) {
      return Graph.failed(e, null);
    }
  }

  /** What a failed write says, as an outcome: a ValueError is the caller's mistake, anything else is a bug. */
  private static failed(e: unknown, id: number | null): Outcome {
    if (e instanceof ValueError) return { id, done: false, text: `error: ${e.message}` };
    throw e;
  }

  private _remember(
    who: Who,
    text: string,
    kind: string,
    about: readonly string[],
    source: string,
    quote: string | null,
    replaces: readonly number[],
  ): Outcome {
    if (!(text.length >= 1 && text.length <= MAX_TEXT)) {
      throw new ValueError(`text is 1 to ${MAX_TEXT} characters`);
    }
    if (!(KINDS as readonly string[]).includes(kind)) {
      throw new ValueError(
        "kind is project, reference or decision; " +
          "the human and how they like to work go in your auto memory",
      );
    }
    if (!(SOURCES as readonly string[]).includes(source)) {
      throw new ValueError("source is said, read, decided or inferred");
    }
    if (!(about.length >= 1 && about.length <= MAX_ABOUT)) throw new ValueError(ABOUT_ERROR);
    const targets = new Map<string, number | null>();
    for (const name of about) {
      const found = this.resolve(name, true) as Found;
      if (!targets.has(found[0])) targets.set(found[0], found[1]);
    }
    const aboutKind = (k: EntityKind) => [...targets.keys()].some((t) => parts(t).kind === k);
    if (source === "read" && !aboutKind("file")) throw new ValueError("read needs a file in about");
    if (source === "decided" && !aboutKind("feature")) {
      throw new ValueError("decided needs a feature id in about");
    }
    if (source === "said") {
      if ((quote ?? "").trim() === "")
        throw new ValueError("said needs quote: the human's exact words");
      const squash = (s: string) => s.split(/\s+/).filter(Boolean).join(" ");
      const heard = casefold(squash(who.heard ? who.heard() : ""));
      if (!heard.includes(casefold(squash(quote ?? "")))) {
        throw new ValueError(
          "that quote is not in what the human wrote here; " +
            "use source inferred, or quote them exactly",
        );
      }
    }
    const old = unique(replaces).map((fact) => this.open(who, fact));
    const at = now();
    const created = this.run(
      "INSERT INTO fact(text, kind, source, quote, role, feature, task, chat, at, state, " +
        "confirmed) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
      text,
      kind,
      source,
      quote,
      who.role,
      who.feature,
      who.task,
      who.chat,
      at,
      who.pending ? "pending" : "kept",
      source === "said" ? 1 : 0,
    ).id;
    for (const [target, line] of targets) {
      const { kind: entityKind, rest } = parts(target);
      const onFile = entityKind === "file";
      const sha = onFile && STALE.includes(source) ? this.sha(rest) : null;
      this.run(
        "INSERT INTO about(fact, entity, line, sha) VALUES (?, ?, ?, ?)",
        created,
        target,
        onFile ? line : null,
        sha,
      );
    }
    this.indexFact(created);
    for (const fact of old) this.close(who, fact, `replaced by #${created}`, created, at);
    let out = `remembered #${created}`;
    if (who.pending) out += " (waiting for the human at the next gate)";
    const similar = this.similar(who, created, text, targets, new Set(replaces));
    if (similar.length > 0) {
      out +=
        "\nSimilar facts already recorded " +
        "(if one is now wrong, forget it, or pass replaces next time):\n" +
        similar.join("\n");
    }
    return { id: created, done: true, text: out };
  }

  /** The live facts that share a thing with the new one and read like it (at most 3). */
  private similar(
    who: Who,
    created: number,
    text: string,
    targets: Map<string, number | null>,
    skip: Set<number>,
  ): string[] {
    const expr = this.match(text);
    if (!expr) return [];
    const out: number[] = [];
    for (const { ref } of this.all<{ ref: string }>(
      "SELECT ref FROM search WHERE search MATCH ? AND ref LIKE 'fact:%' " +
        "ORDER BY bm25(search) LIMIT 50",
      expr,
    )) {
      const fact = Number(parts(ref).rest);
      if (fact === created || skip.has(fact) || out.length === 3) continue;
      const row = this.get<Pick<FactRec, "state" | "feature">>(
        "SELECT state, feature FROM fact WHERE id = ?",
        fact,
      );
      if (row === undefined || !visible(who, row, false)) continue;
      if (
        this.all<Pick<AboutRec, "entity">>("SELECT entity FROM about WHERE fact = ?", fact).some(
          (a) => targets.has(a.entity),
        )
      ) {
        out.push(fact);
      }
    }
    return out.map((f) => this.line(f));
  }

  /** Close a fact with why (and what replaces it); the row stays as history. A human's gate decides a retirement asked for inside a feature. */
  forget(who: Who, fact: number, why: string, replacedBy: number | null = null): Outcome {
    try {
      return this.tx(() => {
        const old = this.open(who, fact);
        if (replacedBy !== null && !this.hasFact(replacedBy)) {
          throw new ValueError(`no fact #${replacedBy}`);
        }
        return this.close(who, old, why.trim(), replacedBy, now());
      });
    } catch (e) {
      return Graph.failed(e, fact);
    }
  }

  private hasFact(fact: number): boolean {
    return this.get("SELECT 1 FROM fact WHERE id = ?", fact) !== undefined;
  }

  /** The fact if `who` may see it and it is still true, else a ValueError. */
  private open(who: Who, fact: number): number {
    const row = this.get<Pick<FactRec, "state" | "feature" | "retiring">>(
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
    return fact;
  }

  /** Retire a fact now, or ask to at the next gate; a feature's own unapproved fact was never kept, so it is simply dropped. */
  private close(
    who: Who,
    fact: number,
    why: string,
    replacedBy: number | null,
    at: number,
  ): Outcome {
    if (why.length > MAX_TEXT) throw new ValueError(`why is at most ${MAX_TEXT} characters`);
    const row = this.get<Pick<FactRec, "state" | "feature">>(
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
      this.run("UPDATE fact SET retiring = ? WHERE id = ?", JSON.stringify(ask), fact);
      return {
        id: fact,
        done: false,
        text: `#${fact} will be retired if the human approves at the next gate`,
      };
    }
    this.retire(fact, why, replacedBy, who.role === "human", at);
    return forgot(fact);
  }

  /** Close a fact for good as history, with why and what replaces it; a human's word also confirms the replacement. */
  private retire(
    fact: number,
    why: string,
    replacedBy: number | null,
    human: boolean,
    at = now(),
  ): void {
    this.run(
      "UPDATE fact SET state = 'retired', until = ?, why = ?, replaced_by = ?, " +
        "retiring = NULL WHERE id = ?",
      at,
      why,
      replacedBy,
      fact,
    );
    if (human && replacedBy !== null) {
      this.run("UPDATE fact SET confirmed = 1 WHERE id = ?", replacedBy);
    }
  }

  /** Delete a fact and what hangs on it: what it is about, its search entry, and retirements that named it as the replacement. */
  private erase(fact: number): void {
    this.run("DELETE FROM about WHERE fact = ?", fact);
    this.run("DELETE FROM fact WHERE id = ?", fact);
    this.run("DELETE FROM search WHERE ref = ?", `fact:${fact}`);
    this.run(
      "UPDATE fact SET retiring = NULL WHERE json_extract(retiring, '$.replaced_by') = ?",
      fact,
    );
  }

  /** Add one to the reads of these facts. */
  private markUsed(facts: readonly number[]): void {
    this.tx(() => {
      for (const f of facts) {
        this.run("UPDATE fact SET used = used + 1, used_at = ? WHERE id = ?", now(), f);
      }
    });
  }

  // ---- what an agent is handed before it starts

  /**
   * What the team recorded that bears on this run, as lines it is handed up front: per file for
   * a coder, per request for the rest. Never the run's own feature, and never what waits for a gate.
   */
  brief(who: Who, files: readonly string[] = [], text = ""): string {
    const mine = "(? = '' OR f.feature != ?)";
    const seen = new Set<number>();
    let entries: { line: string; facts: number[] }[] = [];

    const factEntry = (prefix: string, fact: number): void => {
      if (!seen.has(fact)) {
        seen.add(fact);
        entries.push({ line: `- ${prefix}${this.line(fact)}`, facts: [fact] });
      }
    };

    for (const name of files) {
      const found = this.lookup(name);
      if (!found) continue;
      const target = found[0];
      const { kind, rest: file } = parts(target);
      if (kind !== "file") continue;
      for (const { id } of this.all<Pick<FactRec, "id">>(
        "SELECT f.id FROM fact f WHERE f.kind = 'decision' AND f.state = 'kept' " +
          `AND ${mine} ` +
          "AND (EXISTS (SELECT 1 FROM about a WHERE a.fact = f.id AND a.entity = ?) " +
          "OR (f.task IS NOT NULL AND EXISTS (SELECT 1 FROM edge e " +
          "WHERE e.src = 'task:' || f.feature || '/' || f.task " +
          "AND e.rel IN ('touches', 'changed') AND e.dst = ?))) " +
          "ORDER BY instr(f.text, ': rejected') > 0 DESC, f.at DESC, f.id DESC",
        who.feature,
        who.feature,
        target,
        target,
      )) {
        factEntry(`${file} · `, id);
      }
      for (const { id } of this.all<Pick<FactRec, "id">>(
        "SELECT f.id FROM fact f JOIN about a ON a.fact = f.id WHERE a.entity = ? " +
          `AND f.state = 'kept' AND ${mine} ` +
          "ORDER BY f.confirmed DESC, f.used DESC, f.at DESC",
        target,
        who.feature,
        who.feature,
      )) {
        factEntry(`${file} · `, id);
      }
      for (const fid of unique(
        this.all<{ src: string }>(
          "SELECT src FROM edge WHERE dst = ? AND rel = 'changed' AND src LIKE 'task:%' " +
            "ORDER BY rowid",
          target,
        ).map((e) => featureOf(e.src)),
      )) {
        if (fid === who.feature) continue;
        const row = this.get<Pick<EntityRec, "name">>(
          "SELECT name FROM entity WHERE id = ?",
          eid("feature", fid),
        );
        entries.push({
          line: `- ${file} · feature ${fid} "${row ? row.name : fid}" changed it`,
          facts: [],
        });
      }
    }
    const expr = this.match(text);
    if (expr) {
      const refs = this.all<{ ref: string }>(
        "SELECT ref FROM search WHERE search MATCH ? ORDER BY bm25(search) LIMIT 100",
        expr,
      ).map((r) => r.ref);
      const features = refs
        .map(parts)
        .filter((r) => r.kind === "feature" && r.rest !== who.feature)
        .map((r) => r.rest);
      for (const fid of features.slice(0, 5)) {
        const name = this.get<Pick<EntityRec, "name">>(
          "SELECT name FROM entity WHERE id = ?",
          eid("feature", fid),
        )?.name;
        const decisions = this.all<Pick<FactRec, "id" | "text">>(
          "SELECT f.id, f.text FROM fact f JOIN about a ON a.fact = f.id " +
            `WHERE a.entity = ? AND f.kind = 'decision' AND f.state = 'kept' AND ${mine} ` +
            "ORDER BY f.at DESC, f.id DESC LIMIT 2",
          eid("feature", fid),
          who.feature,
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
        const ok = this.get(
          `SELECT 1 FROM fact f WHERE f.id = ? AND f.state = 'kept' AND ${mine}`,
          fact,
          who.feature,
          who.feature,
        );
        if (ok && !seen.has(fact)) {
          shown += 1;
          factEntry("", fact);
        }
      }
    }
    if (entries.length === 0) return "";
    if (entries.length > BRIEF_LINES) {
      const hidden = entries.length - (BRIEF_LINES - 1);
      entries = [
        ...entries.slice(0, BRIEF_LINES - 1),
        { line: `...${hidden} more: recall(about=[...])`, facts: [] },
      ];
    }
    this.markUsed(entries.flatMap((e) => e.facts));
    return `${BRIEF_HEAD}\n${entries.map((e) => e.line).join("\n")}`;
  }

  // ---- what the human sees and may change

  /** The memory in three lines: how many facts, which things have most, how to look. */
  overview(): string {
    const live = this.all<Pick<FactRec, "id" | "kind" | "source" | "state" | "retiring">>(
      "SELECT id, kind, source, state, retiring FROM fact WHERE state != 'retired'",
    );
    let head: string;
    if (live.length === 0) {
      head = "memory: nothing recorded yet";
    } else {
      const byKind = (k: string) => live.filter((r) => r.kind === k).length;
      const stale = live.filter(
        (r) => STALE.includes(r.source) && this.stale(r.id).length > 0,
      ).length;
      const waiting = live.filter((r) => r.state === "pending" || r.retiring !== null).length;
      head =
        `memory: ${live.length} facts (project ${byKind("project")}, ` +
        `reference ${byKind("reference")}, decision ${byKind("decision")}), ` +
        `${stale} changed since written, ${waiting} waiting for a human`;
    }
    const lines = [head];
    const top = this.all<{ entity: string; k: number }>(
      "SELECT a.entity, COUNT(DISTINCT a.fact) AS k FROM about a " +
        "JOIN fact f ON f.id = a.fact WHERE f.state != 'retired' " +
        "GROUP BY a.entity ORDER BY k DESC, a.entity LIMIT 5",
    );
    if (top.length > 0) {
      lines.push(`most facts: ${top.map((t) => `${this.name(t.entity)} (${t.k})`).join(", ")}`);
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
    const found = this.lookup(text); // a path outside the repo: no such entity
    const m = /^#?(\d+)$/.exec(text);
    if (m && (text.startsWith("#") || found === null)) {
      const fact = Number(m[1]);
      if (!this.hasFact(fact)) return `no fact #${fact}`;
      const about = this.all<Pick<AboutRec, "entity" | "line"> & Pick<EntityRec, "name">>(
        "SELECT a.entity, a.line, e.name FROM about a " +
          "LEFT JOIN entity e ON e.id = a.entity WHERE a.fact = ? ORDER BY a.rowid",
        fact,
      ).map((a) => `- ${parts(a.entity).kind} ${this.label(a.entity, a.line, a.name)}`);
      return [this.line(fact), "about:", ...about].join("\n");
    }
    if (found === null) return `nothing called ${text} in the memory`;
    const target = found[0];
    const entity = this.get<Pick<EntityRec, "name" | "kind">>(
      "SELECT name, kind FROM entity WHERE id = ?",
      target,
    ) as Pick<EntityRec, "name" | "kind">;
    const live: string[] = [];
    const gone: string[] = [];
    for (const fact of this.about([target])) {
      (this.state(fact) !== "retired" ? live : gone).push(this.line(fact));
    }
    const out = [`${entity.name} (${entity.kind})`, ...live.map((ln) => `- ${ln}`)];
    if (gone.length > 0) out.push("retired:", ...gone.map((ln) => `- ${ln}`));
    const outLinks = this.all<{ rel: string; dst: string }>(
      "SELECT rel, dst FROM edge WHERE src = ?",
      target,
    ).map((e) => `${e.rel} -> ${this.name(e.dst)}`);
    const inLinks = this.all<{ src: string; rel: string }>(
      "SELECT src, rel FROM edge WHERE dst = ?",
      target,
    ).map((e) => `${e.rel} <- ${this.name(e.src)}`);
    if (outLinks.length > 0 || inLinks.length > 0) {
      const groups = [outLinks, inLinks].filter((g) => g.length > 0).map((g) => g.join("; "));
      out.push(`links: ${groups.join(" · ")}`);
    }
    return out.join("\n");
  }

  private state(fact: number): FactState {
    return (
      this.get<Pick<FactRec, "state">>("SELECT state FROM fact WHERE id = ?", fact) as Pick<
        FactRec,
        "state"
      >
    ).state;
  }

  /** Close a fact now, whatever its state: the human's word needs no gate. A feature's request to retire it is carried out, and the fact that replaces it is confirmed. */
  humanForget(fact: number, why: string): Outcome {
    return this.tx(() => this._humanForget(fact, why));
  }

  /** `humanForget` inside the caller's transaction, which decides the commit. */
  private _humanForget(fact: number, why: string): Outcome {
    const reason = why.trim() || "forgotten by the human";
    const row = this.get<Pick<FactRec, "state" | "retiring">>(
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
    this.retire(fact, reason, replaced, true);
    return forgot(fact);
  }

  /** What a gate slip shows besides the work: the facts this feature's task wrote and the retirements it asked for, which Approve keeps and Reject drops. */
  pendingText(fid: string, task: string | null): string {
    const lines: string[] = [];
    for (const f of this.all<Pick<FactRec, "id" | "text" | "kind" | "source">>(
      "SELECT id, text, kind, source FROM fact WHERE state = 'pending' AND feature = ? " +
        "AND (task IS ? OR task IS NULL) ORDER BY id",
      fid,
      task,
    )) {
      const names = this.names(f.id).join(", ");
      lines.push(`+ #${f.id} ${f.kind}: ${f.text} (about ${names}; ${f.source})`);
    }
    for (const { fact, text, ask } of this.asks(fid, task)) {
      lines.push(`- #${fact} "${text}": ${ask.why}`);
    }
    return lines.length > 0 ? `${PENDING_HEAD}\n${lines.join("\n")}` : "";
  }

  /** The retirements a feature's task asked for, and those it asked for outside any task (they go with its next gate); all of its with `anyTask`. */
  private asks(fid: string, task: string | null, anyTask = false): Waiting[] {
    const out: Waiting[] = [];
    for (const f of this.all<Pick<FactRec, "id" | "text" | "retiring">>(
      "SELECT id, text, retiring FROM fact WHERE retiring IS NOT NULL ORDER BY id",
    )) {
      const ask = askOf(f.retiring as string);
      if (ask.feature === fid && (anyTask || ask.task === task || ask.task === null)) {
        out.push({ fact: f.id, text: f.text, ask });
      }
    }
    return out;
  }

  /**
   * A gate was answered: Approve keeps the task's pending facts (a human's word also confirms
   * them), Reject drops them. A retirement is carried out only on a human's approval; a gate
   * that passed on its own leaves it waiting for a human.
   */
  settle(fid: string, task: string | null, approved: boolean, human: boolean): void {
    this.tx(() => {
      for (const { id } of this.all<Pick<FactRec, "id">>(
        "SELECT id FROM fact WHERE state = 'pending' AND feature = ? " +
          "AND (task IS ? OR task IS NULL)",
        fid,
        task,
      )) {
        if (approved) {
          this.run(
            "UPDATE fact SET state = 'kept', confirmed = confirmed OR ? WHERE id = ?",
            human ? 1 : 0,
            id,
          );
        } else {
          this.erase(id);
        }
      }
      for (const { fact, ask } of this.asks(fid, task)) {
        if (approved && human) {
          this.retire(fact, ask.why, ask.replaced_by, true);
        } else if (approved) {
          ask.feature = "";
          this.run("UPDATE fact SET retiring = ? WHERE id = ?", JSON.stringify(ask), fact);
        } else {
          this.run("UPDATE fact SET retiring = NULL WHERE id = ?", fact);
        }
      }
    });
  }

  /** The human declines a waiting retirement: the fact stays. */
  keep(fact: number): string {
    const cur = this.tx(() =>
      this.run("UPDATE fact SET retiring = NULL WHERE id = ? AND retiring IS NOT NULL", fact),
    );
    return cur.changes > 0 ? `#${fact} stays` : `#${fact} is not waiting to be retired`;
  }

  /** The retirements no feature owns any more, which only a human can settle. */
  waiting(): string[] {
    return this.asks("", null, true).map(
      ({ fact, text, ask }) => `retire #${fact} "${text}": ${ask.why} (asked by ${ask.by})`,
    );
  }

  // ---- the clean-up: what a routine finds, proposes, and the human applies

  /**
   * What looks wrong in the memory, found without a model: stale and duplicate facts, topics
   * that may be one, facts nobody read, retirements waiting for a human, things with too many
   * facts, and auto-memory notes that hold something about code. Each line starts with its
   * kind, so a model (or a human) can act on it.
   */
  lint(): string[] {
    this.syncNotes();
    const out: string[] = [];
    const live = this.all<
      Pick<FactRec, "id" | "text" | "source" | "confirmed"> & { touched: number }
    >(
      "SELECT id, text, source, confirmed, COALESCE(used_at, at) AS touched FROM fact " +
        "WHERE state = 'kept' ORDER BY id",
    );
    for (const f of live) {
      if (STALE.includes(f.source)) {
        const stale = this.stale(f.id);
        if (stale.length > 0) out.push(`stale #${f.id}: ${stale.join("; ")}`);
      }
    }
    const gists = new Map<number, Gist>(live.map((f) => [f.id, gistOf(f.text)]));
    const byEntity = new Map<string, number[]>();
    for (const a of this.all<Pick<AboutRec, "fact" | "entity">>(
      "SELECT fact, entity FROM about ORDER BY fact",
    )) {
      if (gists.has(a.fact)) {
        const list = byEntity.get(a.entity) ?? [];
        list.push(a.fact);
        byEntity.set(a.entity, list);
      }
    }
    const pairs = new Map<string, [number, number]>();
    // ponytail: pairwise per entity, O(k²) of its k facts
    for (const facts of byEntity.values()) {
      facts.forEach((a, i) => {
        for (const b of facts.slice(i + 1)) {
          if (isDuplicate(gists.get(a) as Gist, gists.get(b) as Gist))
            pairs.set(`${a},${b}`, [a, b]);
        }
      });
    }
    const sorted = [...pairs.values()].sort((p, q) => p[0] - q[0] || p[1] - q[1]);
    out.push(...sorted.map(([a, b]) => `duplicate #${a} #${b}`));
    const topics = this.all<Pick<EntityRec, "id" | "name">>(
      "SELECT id, name FROM entity WHERE kind = 'topic' ORDER BY id",
    );
    topics.forEach((x, i) => {
      for (const y of topics.slice(i + 1)) {
        if (isClose(parts(x.id).rest, parts(y.id).rest)) {
          out.push(`close topics ${x.name} | ${y.name}`);
        }
      }
    });
    const cutoff = now() - UNUSED_DAYS * 86400;
    out.push(
      ...live.filter((f) => !f.confirmed && f.touched < cutoff).map((f) => `unused #${f.id}`),
    );
    out.push(...this.asks("", null, true).map(({ fact, ask }) => `waiting #${fact}: ${ask.why}`));
    for (const [entity, facts] of byEntity) {
      if (facts.length > CROWDED) out.push(`crowded ${this.name(entity)}: ${facts.length} facts`);
    }
    for (const note of this.all<Pick<EntityRec, "id">>(
      "SELECT id FROM entity WHERE kind = 'note' ORDER BY id",
    )) {
      const targets = this.all<{ dst: string }>(
        "SELECT dst FROM edge WHERE src = ? AND rel = 'mentions' ORDER BY dst",
        note.id,
      ).map((e) => this.name(e.dst));
      if (targets.length > 0) {
        out.push(`note ${parts(note.id).rest} mentions ${targets.join(", ")}`);
      }
    }
    return out;
  }

  /**
   * The lines of the live facts that lint lines concern, for the model to judge: the facts they
   * name by `#id` and every fact about the topics of `close topics`, the thing that is `crowded`,
   * and what a `note` mentions (a line that names no fact is of no use to a model that must
   * decide whether two topics are one). At most `CONTEXT_LINES`.
   */
  context(found: readonly string[]): string {
    const ids = [...found.join("\n").matchAll(/#(\d+)/g)].map((m) => Number(m[1]));
    const names: string[] = [];
    for (const line of found) {
      if (line.startsWith("close topics ")) {
        names.push(...line.slice(13).split(" | "));
        continue;
      }
      const crowded = /^crowded (.*): \d+ facts$/.exec(line);
      const note = /^note \S+ mentions (.*)$/.exec(line);
      if (crowded) names.push(crowded[1]);
      else if (note) names.push(...note[1].split(", "));
    }
    for (const name of names) {
      const entity = this.lookup(name);
      if (entity) ids.push(...this.about([entity[0]]));
    }
    const live = unique(ids)
      .filter((f) => this.alive(f))
      .map((f) => this.line(f));
    return live.slice(0, CONTEXT_LINES).join("\n");
  }

  private alive(fact: number): boolean {
    return (
      this.get<Pick<FactRec, "state">>("SELECT state FROM fact WHERE id = ?", fact)?.state ===
      "kept"
    );
  }

  /** The topic a name stands for, or null (a name that is no topic, or no valid name: a model wrote it). */
  private topic(name: string): string | null {
    const found = norm(name) ? this.lookup(name) : null;
    return found && parts(found[0]).kind === "topic" ? found[0] : null;
  }

  private static idsText(op: string, ids: readonly (string | number)[]): string {
    return op === "merge" ? ids.join(" | ") : ids.map((i) => `#${i}`).join(" ");
  }

  /**
   * Keep the clean-up the model proposes, numbered from 1, for the human to `apply` one by one;
   * the earlier proposals are dropped, since the memory moved on. What does not hold (an unknown
   * op, a fact that is not live, no why) is left out, so what is shown is what `apply` can do.
   * Returns the lines to show.
   */
  propose(proposals: readonly unknown[]): string[] {
    const shown: string[] = [];
    this.tx(() => {
      this.run("DELETE FROM proposal");
      for (const item of proposals) {
        if (typeof item !== "object" || item === null || Array.isArray(item)) continue;
        const rec = item as Record<string, unknown>;
        if (!Array.isArray(rec.ids)) continue;
        const op = rec.op;
        const why = orEmpty(rec.why).trim().slice(0, MAX_TEXT);
        const raw = rec.ids.map((i) => pyStr(i).trim());
        const text = orEmpty(rec.text).trim();
        if (
          (op !== "retire" && op !== "merge" && op !== "rewrite") ||
          raw.length === 0 ||
          why === ""
        ) {
          continue;
        }
        let ids: (string | number)[];
        if (op === "merge") {
          ids = raw;
          if (ids.length !== 2 || !ids.every((i) => this.topic(i as string))) continue;
          if (this.topic(ids[0] as string) === this.topic(ids[1] as string)) continue;
        } else {
          if (!raw.every((i) => /^#?\d+$/.test(i))) continue;
          ids = unique(raw.map((i) => Number(i.replace(/^#+/, ""))));
          if (!ids.every((i) => this.alive(i as number))) continue;
          if (op === "rewrite" && !(text.length >= 1 && text.length <= MAX_TEXT)) continue;
        }
        if (shown.length === MAX_PROPOSALS) break;
        const n = shown.length + 1;
        this.run(
          "INSERT INTO proposal(n, op, ids, text, why, at) VALUES (?, ?, ?, ?, ?, ?)",
          n,
          op,
          JSON.stringify(ids),
          text,
          why,
          now(),
        );
        const line = `${n}. ${op} ${Graph.idsText(op, ids)}: ${why}`;
        shown.push(line + (op === "rewrite" ? ` → ${text}` : ""));
      }
    });
    return shown;
  }

  /**
   * Carry out proposal `n` as the human's word, so what it writes is confirmed. It runs on one
   * thread and finishes before the next call starts, so two applies never touch one thing at
   * once and no lock is needed.
   */
  apply(n: number): string {
    const row = this.get<{ op: string; ids: string; text: string | null; why: string }>(
      "SELECT op, ids, text, why FROM proposal WHERE n = ?",
      n,
    );
    if (row === undefined) return `no proposal #${n} (run the memory routine first)`;
    const { op, why } = row;
    const text = row.text ?? "";
    const ids = JSON.parse(row.ids) as (string | number)[];
    const applied = `applied ${n}: ${op} ${Graph.idsText(op, ids)}`;
    return this.tx(() => {
      this.run("DELETE FROM proposal WHERE n = ?", n);
      if (op === "retire") {
        const left: string[] = [];
        for (const i of ids) {
          const r = this._humanForget(i as number, why);
          if (!r.done) left.push(r.text);
        }
        return [applied, ...left].join("\n");
      }
      if (op === "rewrite") {
        if (!ids.every((i) => this.alive(i as number))) {
          return `proposal #${n} is out of date: one of ${Graph.idsText(op, ids)} changed`;
        }
        this.rewrite(ids as number[], text, why);
        return applied;
      }
      const src = this.topic(ids[0] as string);
      const dst = this.topic(ids[1] as string);
      if (!(src && dst) || src === dst) {
        return `proposal #${n} is out of date: a topic of ${Graph.idsText(op, ids)} is gone`;
      }
      this.merge(src, dst);
      return applied;
    });
  }

  /** One new fact, the human's, in place of `ids`: the kind of the first, about all they were about. */
  private rewrite(ids: readonly number[], text: string, why: string): void {
    const about = new Map<string, number | null>();
    for (const a of this.all<Pick<AboutRec, "entity" | "line">>(
      `SELECT entity, line FROM about WHERE fact IN (${ids.map(() => "?").join(",")}) ` +
        "ORDER BY fact, rowid",
      ...ids,
    )) {
      if (!about.has(a.entity)) about.set(a.entity, a.line);
    }
    const { kind } = this.get<Pick<FactRec, "kind">>(
      "SELECT kind FROM fact WHERE id = ?",
      ids[0],
    ) as Pick<FactRec, "kind">;
    const at = now();
    const created = this.run(
      "INSERT INTO fact(text, kind, source, role, at, state, confirmed) " +
        "VALUES (?, ?, 'inferred', 'human', ?, 'kept', 1)",
      text,
      kind,
      at,
    ).id;
    for (const [entity, line] of about) {
      const file = parts(entity);
      const sha = file.kind === "file" ? this.sha(file.rest) : null;
      this.run(
        "INSERT INTO about(fact, entity, line, sha) VALUES (?, ?, ?, ?)",
        created,
        entity,
        line,
        sha,
      );
    }
    this.indexFact(created);
    for (const fact of ids) this.close(new Who("human"), fact, why, created, at);
  }

  /** Topic `src` becomes `dst`: its facts move over, and its names become aliases of `dst`, so the old spelling still finds them. */
  private merge(src: string, dst: string): void {
    const moved = this.all<Pick<AboutRec, "fact">>(
      "SELECT fact FROM about WHERE entity = ?",
      src,
    ).map((a) => a.fact);
    this.run("UPDATE OR IGNORE about SET entity = ? WHERE entity = ?", dst, src);
    this.run("DELETE FROM about WHERE entity = ?", src);
    const from = this.get<Pick<EntityRec, "name" | "aliases">>(
      "SELECT name, aliases FROM entity WHERE id = ?",
      src,
    ) as Pick<EntityRec, "name" | "aliases">;
    const into = this.get<Pick<EntityRec, "aliases">>(
      "SELECT aliases FROM entity WHERE id = ?",
      dst,
    ) as Pick<EntityRec, "aliases">;
    const merged = unique([
      ...(JSON.parse(into.aliases) as string[]),
      from.name,
      parts(src).rest,
      ...(JSON.parse(from.aliases) as string[]),
    ]);
    this.run("UPDATE entity SET aliases = ? WHERE id = ?", JSON.stringify(merged), dst);
    this.run("DELETE FROM edge WHERE src = ? OR dst = ?", src, src);
    this.dropEntity(src);
    this.indexEntity(dst);
    for (const fact of moved) this.indexFact(fact);
  }

  /** Delete a fact for good, with what it is about and its search entry. */
  rm(fact: number): Outcome {
    return this.tx(() => {
      if (!this.hasFact(fact)) return { id: null, done: false, text: `no fact #${fact}` };
      this.erase(fact);
      return { id: fact, done: true, text: `deleted #${fact}` };
    });
  }

  /** The facts that are not retired, newest first, as the web UI lists it. */
  facts(): FactRow[] {
    return this.all<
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
    ).map((f) => ({
      id: f.id,
      text: f.text,
      kind: f.kind,
      source: f.source,
      about: this.names(f.id),
      by: Graph.by(f.role, f.feature),
      at: f.at,
      confirmed: Boolean(f.confirmed),
      stale: STALE.includes(f.source) ? this.stale(f.id) : [],
      waiting: f.state === "pending" || f.retiring !== null,
    }));
  }

  /** Everything the Obsidian vault is written from: each entity with its facts and links (notes of the auto memory brought up to date first). */
  vault(): Vault {
    this.syncNotes();
    const entities = this.all<Pick<EntityRec, "id" | "kind" | "name">>(
      "SELECT id, kind, name FROM entity",
    ).map((e) => ({
      id: e.id,
      kind: e.kind,
      name: e.name,
      facts: this.about([e.id]).map((f) => this.vaultFact(f)),
      links: this.links(e.id),
    }));
    return { entities, notes: this.notes };
  }

  private vaultFact(fact: number): VaultFact {
    return this.get<VaultFact>(
      "SELECT id, text, kind, source, at, state, until, why FROM fact WHERE id = ?",
      fact,
    ) as VaultFact;
  }

  /** What an entity links to, what links to it, and what shares a fact with it. */
  private links(entity: string): VaultLink[] {
    const links = [
      ...this.all<{ rel: string; dst: string }>(
        "SELECT rel, dst FROM edge WHERE src = ?",
        entity,
      ).map((e) => ({ rel: e.rel, to: e.dst })),
      ...this.all<{ src: string; rel: string }>(
        "SELECT src, rel FROM edge WHERE dst = ?",
        entity,
      ).map((e) => ({ rel: `<- ${e.rel}`, to: e.src })),
      ...this.all<Pick<AboutRec, "entity">>(
        "SELECT DISTINCT b.entity FROM about a JOIN about b ON a.fact = b.fact " +
          "WHERE a.entity = ? AND b.entity != ? ORDER BY b.entity",
        entity,
        entity,
      ).map((e) => ({ rel: "shares a fact with", to: e.entity })),
    ];
    return links.map((l) => ({ ...l, label: this.name(l.to) }));
  }

  // ---- entities

  /** A file name as a posix path relative to the repo, and its line if it has one. */
  private path(name: string): [string, number | null] {
    let text = name.trim();
    let line: number | null = null;
    const m = /:(\d+)$/.exec(text);
    if (m) {
      text = text.slice(0, m.index);
      line = Number(m[1]);
    }
    text = text.replaceAll("\\", "/");
    if (this.repo === null) return [normpath(text), line];
    const rel = relativeTo(this.repo, resolveReal(path.resolve(this.repo, text)));
    if (rel === null) throw new ValueError(`${name.trim()} is outside the repo`);
    return [rel, line];
  }

  /** `path` for a file that may be outside the repo: such a path is not this repo's file, so null. */
  private tryPath(name: string): string | null {
    try {
      return this.path(name)[0];
    } catch (e) {
      if (e instanceof ValueError) return null;
      throw e;
    }
  }

  /** The entity a name stands for if it is known, else null (also for a name that is no valid name, such as a path outside the repo). */
  private lookup(name: string): Found | null {
    try {
      return this.resolve(name, false);
    } catch (e) {
      if (e instanceof ValueError) return null;
      throw e;
    }
  }

  /**
   * The entity a name stands for (and the line, for a file), by what it looks like: feature id,
   * skill, task, file, else a topic. `create` makes what is missing (a file must exist when the
   * repo is here); without it an unknown name is null.
   */
  private resolve(name: string, create: boolean): Found | null {
    const text = name.trim();
    const m = FEATURE.exec(text);
    if (m && this.has(eid("feature", m[1]))) return [eid("feature", m[1]), null];
    const { kind, rest } = parts(text);
    if (kind === "skill") {
      if (rest.length > MAX_NAME) throw new ValueError(NAME_ERROR);
      if (!SKILL.test(rest)) throw new ValueError("skill names are lowercase-kebab-case");
      return this.known(text, "skill", rest, create);
    }
    if (kind === "task" && this.has(text)) return [text, null];
    if (text.includes("/") || text.includes("\\") || FILE.test(text)) {
      if (text.length > MAX_PATH) {
        throw new ValueError(`file paths in about are at most ${MAX_PATH} characters`);
      }
      const [p, line] = this.path(text);
      const file = eid("file", p);
      if (!create && !this.has(file)) return null;
      if (create && this.repo !== null && !isFile(path.resolve(this.repo, p))) {
        throw new ValueError(
          `no such file in the repo: ${text} (name a topic instead, or write the file first)`,
        );
      }
      this.ensure(file, "file", p);
      return [file, line];
    }
    const n = norm(text);
    if (!n) throw new ValueError(ABOUT_ERROR);
    if (text.length > MAX_NAME) throw new ValueError(NAME_ERROR);
    for (const t of this.all<Pick<EntityRec, "id" | "aliases">>(
      "SELECT id, aliases FROM entity WHERE kind = 'topic'",
    )) {
      if (
        t.id === eid("topic", n) ||
        (JSON.parse(t.aliases) as string[]).some((a) => norm(a) === n)
      ) {
        return [t.id, null];
      }
    }
    return this.known(eid("topic", n), "topic", text, create);
  }

  private known(id: string, kind: EntityKind, name: string, create: boolean): Found | null {
    if (!this.has(id)) {
      if (!create) return null;
      this.ensure(id, kind, name);
    }
    return [id, null];
  }

  private has(id: string): boolean {
    return this.get("SELECT 1 FROM entity WHERE id = ?", id) !== undefined;
  }

  /** Add an entity unless it is there; a new one becomes searchable. Never commits: the caller's `tx` decides, so a failed write leaves no entity behind. */
  private ensure(id: string, kind: EntityKind, name: string): void {
    const cur = this.run(
      "INSERT OR IGNORE INTO entity(id, kind, name) VALUES (?, ?, ?)",
      id,
      kind,
      name,
    );
    if (cur.changes > 0) this.indexEntity(id);
  }

  private link(src: string, rel: string, dst: string): void {
    this.run("INSERT OR IGNORE INTO edge VALUES (?, ?, ?)", src, rel, dst);
  }

  private files(task: string, rel: string, files: readonly string[]): void {
    for (const f of files) {
      const p = this.tryPath(f); // a path outside the repo is not this repo's file
      if (p === null) continue;
      this.ensure(eid("file", p), "file", p);
      this.link(task, rel, eid("file", p));
    }
  }

  private dropEntity(id: string): void {
    this.run("DELETE FROM entity WHERE id = ?", id);
    this.run("DELETE FROM search WHERE ref = ?", id);
  }

  /** Ids of the facts about any of these entities, oldest first. */
  private about(entities: readonly string[]): number[] {
    const out: number[] = [];
    for (const entity of entities) {
      out.push(
        ...this.all<Pick<AboutRec, "fact">>(
          "SELECT fact FROM about WHERE entity = ? ORDER BY fact",
          entity,
        ).map((a) => a.fact),
      );
    }
    return out;
  }

  /** One step along the links: a file leads to the tasks that touched it and their features, a feature to its tasks. */
  private neighbours(entity: string): string[] {
    const { kind } = parts(entity);
    if (kind === "file") {
      const tasks = this.all<{ src: string }>(
        "SELECT DISTINCT src FROM edge WHERE dst = ? AND rel IN ('touches', 'changed')",
        entity,
      ).map((e) => e.src);
      return [...tasks, ...tasks.map((t) => eid("feature", featureOf(t)))];
    }
    if (kind === "feature") {
      return this.all<{ dst: string }>("SELECT dst FROM edge WHERE src = ?", entity).map(
        (e) => e.dst,
      );
    }
    return [];
  }

  // ---- search

  private index(ref: string, body: string): void {
    this.run("DELETE FROM search WHERE ref = ?", ref);
    this.run("INSERT INTO search(ref, body) VALUES (?, ?)", ref, body);
  }

  private indexEntity(id: string): void {
    const e = this.get<Pick<EntityRec, "name" | "aliases" | "body">>(
      "SELECT name, aliases, body FROM entity WHERE id = ?",
      id,
    ) as Pick<EntityRec, "name" | "aliases" | "body">;
    this.index(id, [e.name, ...(JSON.parse(e.aliases) as string[]), e.body].join(" "));
  }

  private indexFact(fact: number): void {
    const { text } = this.get<Pick<FactRec, "text">>(
      "SELECT text FROM fact WHERE id = ?",
      fact,
    ) as Pick<FactRec, "text">;
    this.index(`fact:${fact}`, [text, ...this.names(fact)].join(" "));
  }

  /** A text as an FTS query: its first words (3+ letters), any of which may match. */
  private match(text: string): string | null {
    const words = unique(wordsOf(text)).slice(0, 12);
    return words.map((w) => `"${w}"`).join(" OR ") || null;
  }

  // ---- how a fact reads

  /** An entity as a fact line names it: a feature or task by id, a file by path. */
  private label(id: string, line: number | null, name: string | null): string {
    const { kind, rest } = parts(id);
    if (kind === "feature" || kind === "task") return rest;
    if (kind === "file") return line ? `${rest}:${line}` : rest;
    if (kind === "skill") return `skill:${name || rest}`;
    return name || rest;
  }

  /** What a fact is about, as shown (a file with its line). */
  private names(fact: number): string[] {
    return this.all<Pick<AboutRec, "entity" | "line"> & Pick<EntityRec, "name">>(
      "SELECT a.entity, a.line, e.name FROM about a " +
        "LEFT JOIN entity e ON e.id = a.entity WHERE a.fact = ? ORDER BY a.rowid",
      fact,
    ).map((a) => this.label(a.entity, a.line, a.name));
  }

  /** An entity's shown name, as `names` gives it (no line). */
  private name(id: string): string {
    const row = this.get<Pick<EntityRec, "name">>("SELECT name FROM entity WHERE id = ?", id);
    return this.label(id, null, row ? row.name : null);
  }

  /** Who wrote a fact: the human (also for what the harness records), else a role. */
  private static by(role: string, feature: string): string {
    if (role === "human") return "human";
    return feature ? `${role} in ${feature}` : `${role} in chat`;
  }

  /** A fact as one line: what, about what, who said it and when, how it is known, and what the reader should beware of. */
  private line(fact: number): string {
    const f = this.get<
      Pick<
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
      >
    >(
      "SELECT text, kind, source, role, feature, at, state, until, replaced_by, " +
        "why, retiring FROM fact WHERE id = ?",
      fact,
    ) as Pick<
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
    const names = this.names(fact).join(", ");
    const who = Graph.by(f.role, f.feature);
    const when = day(f.at);
    const flags = STALE.includes(f.source) ? this.stale(fact) : [];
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

  /** Hash of a repo file's bytes (null: gone, or no repo), kept per (path, mtime, size) so an unchanged file is read once. */
  private sha(file: string): string | null {
    if (this.repo === null) return null;
    try {
      const full = path.join(this.repo, file);
      const st = statSync(full, { bigint: true });
      const key = `${file}\0${st.mtimeNs}\0${st.size}`;
      let sum = this.hashes.get(key);
      if (sum === undefined) {
        sum = createHash("sha256").update(readFileSync(full)).digest("hex");
        this.hashes.set(key, sum);
      }
      return sum;
    } catch (e) {
      if (isOSError(e)) return null;
      throw e;
    }
  }

  /** The files a fact was hashed against that are gone or changed since. */
  private stale(fact: number): string[] {
    if (this.repo === null) return [];
    const out: string[] = [];
    for (const a of this.all<Pick<AboutRec, "entity" | "sha">>(
      "SELECT entity, sha FROM about WHERE fact = ? AND sha IS NOT NULL ORDER BY rowid",
      fact,
    )) {
      const file = parts(a.entity).rest;
      const current = this.sha(file);
      if (current === null) out.push(`${file} is gone`);
      else if (current !== a.sha) out.push(`${file} changed since: check it before relying on it`);
    }
    return out;
  }

  // ---- the auto memory's notes

  /** Bring the `note` entities in line with the auto memory's folder: new and edited files read again, deleted ones forgotten. */
  private syncNotes(): void {
    if (this.notes === null) return;
    const notes = this.notes;
    const files = new Map<string, string>();
    try {
      if (isDir(notes)) {
        const win = process.platform === "win32";
        for (const n of readdirSync(notes)) {
          if ((win ? n.toLowerCase() : n).endsWith(".md")) files.set(n, path.join(notes, n));
        }
      }
    } catch (e) {
      if (!isOSError(e)) throw e;
    }
    this.tx(() => {
      const known = new Map<string, number | null>(
        this.all<Pick<EntityRec, "id" | "mtime">>(
          "SELECT id, mtime FROM entity WHERE kind = 'note'",
        ).map((e) => [e.id, e.mtime]),
      );
      const present = new Set([...files.keys()].map((n) => eid("note", n)));
      for (const note of known.keys()) {
        if (present.has(note)) continue;
        this.run("DELETE FROM edge WHERE src = ?", note);
        this.dropEntity(note);
      }
      for (const [name, file] of files) {
        const note = eid("note", name);
        let mtime: number;
        let body: string;
        try {
          mtime = statSync(file).mtimeMs / 1000;
          if (known.get(note) === mtime) continue;
          body = readFileSync(file, "utf-8");
        } catch (e) {
          if (isOSError(e)) continue;
          throw e;
        }
        this.run(
          "INSERT INTO entity(id, kind, name, body, mtime) VALUES (?, 'note', ?, ?, ?) " +
            "ON CONFLICT(id) DO UPDATE SET name = excluded.name, body = excluded.body, " +
            "mtime = excluded.mtime",
          note,
          Graph.noteTitle(body) || name,
          body,
          mtime,
        );
        this.indexEntity(note);
        this.run("DELETE FROM edge WHERE src = ?", note);
        this.noteLinks(note, body);
      }
    });
  }

  /** A note's `description:` from its front matter, else its first line of text. */
  private static noteTitle(body: string): string {
    let head = "";
    let text = body;
    if (body.startsWith("---")) {
      const after = body.slice(3);
      const i = after.indexOf("\n---");
      const rest = i < 0 ? "" : after.slice(i + 4);
      head = body.slice(3, body.length - rest.length);
      text = rest;
    }
    const m = /^description:\s*(.+)$/m.exec(head);
    if (m) return m[1].trim();
    for (const ln of splitLines(text)) {
      if (ln.trim()) return ln.trim().replace(/^#+/, "").trim();
    }
    return "";
  }

  /** Link a note to the repo files it names in backticks and the features it cites. */
  private noteLinks(note: string, body: string): void {
    if (this.repo !== null) {
      for (const code of unique([...body.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]))) {
        if (!isFile(path.resolve(this.repo, code))) continue;
        const p = this.tryPath(code);
        if (p === null) continue;
        this.ensure(eid("file", p), "file", p);
        this.link(note, "mentions", eid("file", p));
      }
    }
    for (const fid of unique(
      [...body.matchAll(/(?<![\p{L}\p{N}_])[0-9a-f]{8}(?![\p{L}\p{N}_])/gu)].map((m) => m[0]),
    )) {
      if (this.has(eid("feature", fid))) this.link(note, "mentions", eid("feature", fid));
    }
  }
}
