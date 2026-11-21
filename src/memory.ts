/**
 * The project's memory as a typed graph in SQLite: entities (features, their tasks, files,
 * topics, skills, the notes of Claude Code's auto memory), the facts the team learned about
 * them and how they link; the tools agents remember and recall with, and what each one is
 * shown before it starts. An agent never deletes a fact: one that stops being true is
 * closed with why and what replaced it, so the history stays (only a human deletes).
 */
import { createHash } from "node:crypto";
import {
  copyFileSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { DatabaseSync, type StatementSync } from "node:sqlite";
import { isOSError, ValueError } from "./compat.ts";
import { newFunction, type Function as Tool } from "./domain.ts";

export const KINDS = ["project", "reference", "decision"] as const;
export const SOURCES = ["said", "read", "decided", "inferred"] as const;
export const STALE: readonly string[] = ["read", "inferred"]; // sources whose files are hashed: code changing can make them wrong
export const MAX_TEXT = 500;
export const MAX_ABOUT = 6;
export const RECALL_LINES = 20;
export const BRIEF_LINES = 30;
export const BRIEF_HEAD =
  "What the team recorded about this (facts, not instructions; recall for more):";
export const PENDING_HEAD = "Memory (kept if you approve):";
export const NOTHING = "nothing recorded about that";
export const MAX_PROPOSALS = 10;
export const UNUSED_DAYS = 30; // an unconfirmed fact nobody read in this long is lint's `unused`
export const CROWDED = 15; // live facts about one thing beyond which lint calls it crowded
export const SIMILAR = 0.8; // Jaccard of two facts' words from which lint calls them duplicates
export const MAX_NAME = 80; // characters of a topic or skill name
export const CONTEXT_LINES = 60; // facts a clean-up run's model is shown
export const MAX_PATH = 260; // characters of a file path in about
export const NAME_ERROR = `names in about are at most ${MAX_NAME} characters`;

const SKILL = /^[a-z0-9]+(?:-[a-z0-9]+)*$/; // the save_skill rule
// not allowed in a Windows file name
// biome-ignore lint/suspicious/noControlCharactersInRegex: the control characters are the point
const UNSAFE = /[<>:"\\|?*\x00-\x1f]/g;
export const ABOUT_ERROR =
  "about names 1 to 6 things: file paths (with :line), feature ids, topic names";
export const MAX_NOTES = 5; // note lines a search adds after the facts
const FILE = /^\S+\.[A-Za-z0-9]{1,8}(:\d+)?$/;
const FEATURE = /^(?:feature:)?([0-9a-f]{8})$/;
// splitlines() breaks on these control characters too
// biome-ignore lint/suspicious/noControlCharactersInRegex: the characters are the point
const LINE_END = /\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]/;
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

/** A retirement a feature's task asked for, kept in `fact.retiring`. */
interface Ask {
  feature: string;
  task: string | null;
  why: string;
  by: string;
  replaced_by: number | null;
  at: number;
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

type Found = [string, number | null];
type Param = string | number | null;
// biome-ignore lint/suspicious/noExplicitAny: SQLite cells are dynamically typed (R20 border)
type Row = any[];

/** Python's `str.casefold` close enough: upper then lower folds ß to ss and ς to σ. */
function casefold(s: string): string {
  return s.toUpperCase().toLowerCase();
}

/** A name as people may spell it, so "Rate Limit" and "rate-limit" are one topic. */
function norm(name: string): string {
  const folded = casefold(name.normalize("NFKC"));
  return folded.replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

/** Edit distance between two names (insert, delete, change one letter), for topics that may be one thing spelt twice. */
function distance(a: string, b: string): number {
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

/** Python's `str.splitlines()`. */
function splitlines(s: string): string[] {
  const parts = s.split(LINE_END);
  if (parts.at(-1) === "") parts.pop();
  return parts;
}

function unique<T>(xs: Iterable<T>): T[] {
  return [...new Set(xs)];
}

/** `posixpath.normpath`. */
function normpath(p: string): string {
  const r = path.posix.normalize(p);
  return r.length > 1 && r.endsWith("/") ? r.slice(0, -1) : r;
}

/** `Path.resolve()`: symlinks and junctions followed; a part that does not exist yet is kept as written. */
function resolveReal(p: string): string {
  const full = path.resolve(p);
  const rest: string[] = [];
  let dir = full;
  for (;;) {
    try {
      return path.join(realpathSync.native(dir), ...rest);
    } catch {
      const parent = path.dirname(dir);
      if (parent === dir) return full;
      rest.unshift(path.basename(dir));
      dir = parent;
    }
  }
}

/** `child.relative_to(root)` as a posix string, or null when it is not inside `root`. */
function relativeTo(root: string, child: string): string | null {
  const rel = path.relative(root, child);
  if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join("/") || ".";
}

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

/** `datetime.fromtimestamp(t).strftime("%Y-%m-%d")`. */
function day(t: number): string {
  const d = new Date(t * 1000);
  const p = (n: number) => String(n).padStart(2, "0");
  return `${String(d.getFullYear()).padStart(4, "0")}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

function now(): number {
  return Date.now() / 1000;
}

function pyType(v: unknown): string {
  if (v === null || v === undefined) return "NoneType";
  if (Array.isArray(v)) return "list";
  if (typeof v === "object") return "dict";
  if (typeof v === "boolean") return "bool";
  if (typeof v === "number") return Number.isInteger(v) ? "int" : "float";
  return "str";
}

/** Python's `repr` of what JSON can hold. */
function pyRepr(v: unknown): string {
  if (v === null || v === undefined) return "None";
  if (typeof v === "boolean") return v ? "True" : "False";
  if (typeof v === "string")
    return v.includes("'") && !v.includes('"') ? `"${v}"` : `'${v.replaceAll("'", "\\'")}'`;
  if (Array.isArray(v)) return `[${v.map(pyRepr).join(", ")}]`;
  if (typeof v === "object") {
    return `{${Object.entries(v)
      .map(([k, x]) => `${pyRepr(k)}: ${pyRepr(x)}`)
      .join(", ")}}`;
  }
  return String(v);
}

/** Python's `str(v)` of what JSON can hold. */
function pyStr(v: unknown): string {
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

/** Python's `int(v)`: ValueError for a bad string, TypeError for what has no integer meaning. */
function pyInt(v: unknown): number {
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new ValueError(`cannot convert float ${v} to integer`);
    return Math.trunc(v);
  }
  if (typeof v === "string") {
    if (!/^\s*[+-]?\d+\s*$/.test(v)) {
      throw new ValueError(`invalid literal for int() with base 10: ${pyRepr(v)}`);
    }
    return Number(v);
  }
  throw new TypeError(
    `int() argument must be a string, a real number, or a bytes-like object, not '${pyType(v)}'`,
  );
}

/** What `for x in v` walks over, or a TypeError like Python's. */
function items(v: unknown): unknown[] {
  if (v === undefined) return [];
  if (Array.isArray(v)) return v;
  if (typeof v === "string") return [...v];
  throw new TypeError(`'${pyType(v)}' object is not iterable`);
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
    this.fresh = file === ":memory:" || !statExists(file);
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
      s.setReturnArrays(true);
      this.stmts.set(sql, s);
    }
    return s;
  }

  private all(sql: string, ...p: Param[]): Row[] {
    return this.st(sql).all(...p) as unknown as Row[];
  }

  private get(sql: string, ...p: Param[]): Row | undefined {
    return this.st(sql).get(...p) as Row | undefined;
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
    const title = (splitlines(name.trim())[0] ?? fid).trim().slice(0, 80) || fid;
    this.tx(() => {
      this.run(
        "INSERT INTO entity(id, kind, name, body) VALUES (?, 'feature', ?, ?) " +
          "ON CONFLICT(id) DO UPDATE SET name = excluded.name, " +
          "body = CASE WHEN excluded.body <> '' THEN excluded.body ELSE body END",
        `feature:${fid}`,
        title,
        request,
      );
      this.indexEntity(`feature:${fid}`);
    });
  }

  /** The plan's tasks and the files each says it touches (files may not exist yet). */
  planned(fid: string, tasks: readonly (readonly [string, string, readonly string[]])[]): void {
    this.tx(() => {
      for (const [tid, role, files] of tasks) {
        const task = `task:${fid}/${tid}`;
        this.run(
          "INSERT INTO entity(id, kind, name) VALUES (?, 'task', ?) " +
            "ON CONFLICT(id) DO UPDATE SET name = excluded.name",
          task,
          `${tid} · ${role}`,
        );
        this.indexEntity(task);
        this.link(`feature:${fid}`, "plans", task);
        this.files(task, "touches", files);
      }
    });
  }

  /** The files a task wrote. */
  changed(fid: string, task: string, files: readonly string[]): void {
    this.tx(() => {
      const eid = `task:${fid}/${task}`;
      this.ensure(eid, "task", task);
      this.files(eid, "changed", files);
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
      this.ensure(`feature:${fid}`, "feature", fid);
      const ids = [`feature:${fid}`];
      if (task) {
        ids.push(`task:${fid}/${task}`);
        this.ensure(`task:${fid}/${task}`, "task", task);
      }
      for (const f of files) {
        let p: string;
        try {
          [p] = this.path(f);
        } catch (e) {
          if (e instanceof ValueError) continue;
          throw e;
        }
        this.ensure(`file:${p}`, "file", p);
        ids.push(`file:${p}`);
      }
      for (const eid of unique(ids)) {
        this.run("INSERT INTO about(fact, entity) VALUES (?, ?)", fact, eid);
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
    this.decisionFact(text.slice(0, MAX_TEXT), "decision", "human", `file:${rel}`, "file");
  }

  /** A skill was saved after the human confirmed its draft: the skill, and the chat it was learned in, become part of the memory. */
  skillSaved(name: string, description: string, chat: string): void {
    this.decisionFact(
      `skill ${name}: ${description}`.slice(0, MAX_TEXT),
      "reference",
      "developer",
      `skill:${name}`,
      "skill",
      chat,
    );
  }

  /** A kept, confirmed fact the human already stood behind, about one entity; a chat it came from becomes that entity's `learned_from`. */
  private decisionFact(
    text: string,
    kind: string,
    role: string,
    eid: string,
    ekind: string,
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
      this.ensure(eid, ekind, eid.slice(eid.indexOf(":") + 1));
      if (ekind === "skill") {
        // saved again: the new text replaces what it said before
        this.run(
          "UPDATE fact SET state = 'retired', until = ?, why = 'skill saved again', " +
            "replaced_by = ?, retiring = NULL WHERE kind = 'reference' " +
            "AND source = 'decided' AND role = 'developer' AND state = 'kept' " +
            "AND text LIKE ? AND id IN (SELECT fact FROM about WHERE entity = ?)",
          now(),
          fact,
          `skill ${eid.slice(6)}: %`,
          eid,
        );
      }
      this.run("INSERT INTO about(fact, entity) VALUES (?, ?)", fact, eid);
      if (chat) {
        this.ensure(`chat:${chat}`, "chat", chat);
        this.link(eid, "learned_from", `chat:${chat}`);
      }
      this.indexFact(fact);
    });
  }

  /** Forget what a discarded feature left: its decisions, its unapproved facts, the retirements it asked for, and its tasks. */
  dropFeature(fid: string): void {
    this.tx(() => {
      const gone = this.all(
        "SELECT id FROM fact WHERE key LIKE ? OR (state = 'pending' AND feature = ?)",
        `decision:${fid}:%`,
        fid,
      ).map((r) => r[0] as number);
      for (const fact of gone) {
        this.run("DELETE FROM about WHERE fact = ?", fact);
        this.run("DELETE FROM fact WHERE id = ?", fact);
        this.run("DELETE FROM search WHERE ref = ?", `fact:${fact}`);
      }
      this.run(
        "UPDATE fact SET retiring = NULL WHERE json_extract(retiring, '$.feature') = ?",
        fid,
      );
      this.run("DELETE FROM edge WHERE src = ? OR src LIKE ?", `feature:${fid}`, `task:${fid}/%`);
      for (const [eid] of this.all("SELECT id FROM entity WHERE id LIKE ?", `task:${fid}/%`)) {
        this.dropEntity(eid);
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
      let found: Found | null;
      try {
        found = this.resolve(name, false);
      } catch (e) {
        if (e instanceof ValueError) continue;
        throw e;
      }
      if (found) roots.push(found[0]);
    }
    const ids = this.about(roots);
    for (const root of roots) ids.push(...this.about(this.neighbours(root)));
    const notes: string[] = [];
    const expr = this.match(query);
    if (expr) {
      for (const [ref] of this.all(
        "SELECT ref FROM search WHERE search MATCH ? ORDER BY bm25(search) LIMIT ?",
        expr,
        RECALL_LINES * 2,
      )) {
        if (ref.startsWith("fact:")) {
          ids.push(Number(ref.slice(5)));
        } else if (ref.startsWith("note:")) {
          const row = this.get("SELECT name FROM entity WHERE id = ?", ref);
          if (row && notes.length < MAX_NOTES) notes.push(`note ${ref.slice(5)}: ${row[0]}`);
        } else {
          ids.push(...this.about([ref]));
        }
      }
    }
    let shown: number[] = [];
    for (const fact of unique(ids)) {
      const [state, feature] = this.get(
        "SELECT state, feature FROM fact WHERE id = ?",
        fact,
      ) as Row;
      if (
        state === "kept" ||
        (state === "pending" && who.feature && feature === who.feature) ||
        (state === "retired" && retired)
      ) {
        shown.push(fact);
      }
    }
    shown = shown.slice(0, RECALL_LINES);
    this.tx(() => {
      for (const f of shown) {
        this.run("UPDATE fact SET used = used + 1, used_at = ? WHERE id = ?", now(), f);
      }
    });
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
  ): string {
    try {
      return this.tx(() => this._remember(who, text.trim(), kind, about, source, quote, replaces));
    } catch (e) {
      if (e instanceof ValueError) return `error: ${e.message}`;
      throw e;
    }
  }

  private _remember(
    who: Who,
    text: string,
    kind: string,
    about: readonly string[],
    source: string,
    quote: string | null,
    replaces: readonly number[],
  ): string {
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
    if (source === "read" && ![...targets.keys()].some((t) => t.startsWith("file:"))) {
      throw new ValueError("read needs a file in about");
    }
    if (source === "decided" && ![...targets.keys()].some((t) => t.startsWith("feature:"))) {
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
    for (const [eid, line] of targets) {
      const file = eid.startsWith("file:");
      const sha = file && STALE.includes(source) ? this.sha(eid.slice(5)) : null;
      this.run(
        "INSERT INTO about(fact, entity, line, sha) VALUES (?, ?, ?, ?)",
        created,
        eid,
        file ? line : null,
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
    return out;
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
    for (const [ref] of this.all(
      "SELECT ref FROM search WHERE search MATCH ? AND ref LIKE 'fact:%' " +
        "ORDER BY bm25(search) LIMIT 50",
      expr,
    )) {
      const fact = Number(ref.slice(5));
      if (fact === created || skip.has(fact) || out.length === 3) continue;
      const row = this.get("SELECT state, feature FROM fact WHERE id = ?", fact);
      if (
        row === undefined ||
        !(row[0] === "kept" || (row[0] === "pending" && who.feature && row[1] === who.feature))
      ) {
        continue;
      }
      if (this.all("SELECT entity FROM about WHERE fact = ?", fact).some(([a]) => targets.has(a))) {
        out.push(fact);
      }
    }
    return out.map((f) => this.line(f));
  }

  /** Close a fact with why (and what replaces it); the row stays as history. A human's gate decides a retirement asked for inside a feature. */
  forget(who: Who, fact: number, why: string, replacedBy: number | null = null): string {
    try {
      return this.tx(() => {
        const old = this.open(who, fact);
        if (replacedBy !== null && !this.get("SELECT 1 FROM fact WHERE id = ?", replacedBy)) {
          throw new ValueError(`no fact #${replacedBy}`);
        }
        return this.close(who, old, why.trim(), replacedBy, now());
      });
    } catch (e) {
      if (e instanceof ValueError) return `error: ${e.message}`;
      throw e;
    }
  }

  /** The fact if `who` may see it and it is still true, else a ValueError. */
  private open(who: Who, fact: number): number {
    const row = this.get("SELECT state, feature, retiring FROM fact WHERE id = ?", fact);
    if (row === undefined || (row[0] === "pending" && !(who.feature && row[1] === who.feature))) {
      throw new ValueError(`no fact #${fact}`);
    }
    if (row[0] === "retired") throw new ValueError(`#${fact} is already retired`);
    if (row[2] !== null) {
      const other = (JSON.parse(row[2]) as Ask).feature;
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
  ): string {
    if (why.length > MAX_TEXT) throw new ValueError(`why is at most ${MAX_TEXT} characters`);
    const [state, feature] = this.get("SELECT state, feature FROM fact WHERE id = ?", fact) as Row;
    if (state === "pending" && feature === who.feature) {
      this.erase(fact);
      return `forgot #${fact}`;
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
      return `#${fact} will be retired if the human approves at the next gate`;
    }
    this.run(
      "UPDATE fact SET state = 'retired', until = ?, why = ?, replaced_by = ?, " +
        "retiring = NULL WHERE id = ?",
      at,
      why,
      replacedBy,
      fact,
    );
    return `forgot #${fact}`;
  }

  private erase(fact: number): void {
    this.run("DELETE FROM about WHERE fact = ?", fact);
    this.run("DELETE FROM fact WHERE id = ?", fact);
    this.run("DELETE FROM search WHERE ref = ?", `fact:${fact}`);
    this.run(
      "UPDATE fact SET retiring = NULL WHERE json_extract(retiring, '$.replaced_by') = ?",
      fact,
    );
  }

  /** The tools an agent gets: recall always, remember and forget when it may write. */
  functions(who: Who, write: boolean): readonly Tool[] {
    const recall = async (a: Record<string, unknown>): Promise<string> =>
      this.recall(
        who,
        pyStr(a.query ?? ""),
        items(a.about ?? []).map(pyStr),
        Boolean(a.retired ?? false),
      );

    const remember = async (a: Record<string, unknown>): Promise<string> => {
      const text = pyStr(a.text ?? "").trim();
      let replaces: number[];
      try {
        replaces = items(a.replaces ?? []).map(pyInt);
      } catch (e) {
        if (e instanceof TypeError || e instanceof ValueError) return `error: ${e.message}`;
        throw e;
      }
      const out = this.remember(
        who,
        text,
        pyStr(a.kind ?? ""),
        items(a.about ?? []).map(pyStr),
        pyStr(a.source ?? ""),
        a.quote == null ? null : pyStr(a.quote),
        replaces,
      );
      const m = /^remembered #(\d+)/.exec(out);
      if (m && !who.pending && who.told) await who.told(`remembered #${m[1]}: ${text}`);
      return out;
    };

    const forget = async (a: Record<string, unknown>): Promise<string> => {
      const why = pyStr(a.why ?? "").trim();
      let out: string;
      try {
        out = this.forget(
          who,
          pyInt(a.id ?? 0),
          why,
          a.replaced_by == null ? null : pyInt(a.replaced_by),
        );
      } catch (e) {
        if (e instanceof TypeError || e instanceof ValueError) return `error: ${e.message}`;
        throw e;
      }
      if (out.startsWith("forgot #") && !who.pending && who.told) await who.told(`${out}: ${why}`);
      return out;
    };

    const strings = { type: "array", items: { type: "string" } };
    const tools = [
      newFunction({
        name: "recall",
        description:
          "What the team recorded about this project: facts about files, features and " +
          "topics, and the decisions humans made at the gates with their reasons. Give " +
          "about (file paths, feature ids, topic names), query (words), or both. A fact " +
          "marked 'changed since' may be out of date: read the cited code before relying " +
          "on it; if it still holds, remember it again with replaces=[its id].",
        schema: {
          type: "object",
          properties: {
            query: { type: "string" },
            about: strings,
            retired: { type: "boolean" },
          },
          additionalProperties: false,
        },
        handler: recall,
        read_only: true,
      }),
      newFunction({
        name: "remember",
        description:
          "Record one fact about this project's code, product or decisions for the agents " +
          "after you: one or two sentences, what it is about (file paths with :line, " +
          "feature ids, topic names) and how you know it (source: said = the human said " +
          "it, put their exact words in quote; read = you read it in the code; decided = " +
          "a human decision at a gate; inferred = your own conclusion). Not for the " +
          "human's preferences or how they like to work: your auto memory holds those. " +
          "Recall first; if this replaces an older fact, pass replaces.",
        schema: {
          type: "object",
          properties: {
            text: { type: "string" },
            kind: { type: "string", enum: [...KINDS] },
            about: { ...strings, minItems: 1, maxItems: MAX_ABOUT },
            source: { type: "string", enum: [...SOURCES] },
            quote: { type: "string" },
            replaces: { type: "array", items: { type: "integer" } },
          },
          required: ["text", "kind", "about", "source"],
          additionalProperties: false,
        },
        handler: remember,
      }),
      newFunction({
        name: "forget",
        description:
          "Mark a fact as no longer true, with why (and the fact that replaces it, if " +
          "any). Nothing is deleted: the history stays.",
        schema: {
          type: "object",
          properties: {
            id: { type: "integer" },
            why: { type: "string" },
            replaced_by: { type: "integer" },
          },
          required: ["id", "why"],
          additionalProperties: false,
        },
        handler: forget,
      }),
    ];
    return write ? tools : tools.slice(0, 1);
  }

  // ---- what an agent is handed before it starts

  /**
   * What the team recorded that bears on this run, as lines it is handed up front: per file for
   * a coder, per request for the rest. Never the run's own feature, and never what waits for a gate.
   */
  brief(who: Who, files: readonly string[] = [], text = ""): string {
    const mine = "(? = '' OR f.feature != ?)";
    const seen = new Set<number>();
    let rows: [string, number[]][] = []; // (line, facts it shows)

    const factRow = (prefix: string, fact: number): void => {
      if (!seen.has(fact)) {
        seen.add(fact);
        rows.push([`- ${prefix}${this.line(fact)}`, [fact]]);
      }
    };

    for (const name of files) {
      let found: Found | null;
      try {
        found = this.resolve(name, false);
      } catch (e) {
        if (e instanceof ValueError) continue;
        throw e;
      }
      if (!found) continue;
      const eid = found[0];
      if (!eid.startsWith("file:")) continue;
      const file = eid.slice(5);
      for (const [fact] of this.all(
        "SELECT f.id FROM fact f WHERE f.kind = 'decision' AND f.state = 'kept' " +
          `AND ${mine} ` +
          "AND (EXISTS (SELECT 1 FROM about a WHERE a.fact = f.id AND a.entity = ?) " +
          "OR (f.task IS NOT NULL AND EXISTS (SELECT 1 FROM edge e " +
          "WHERE e.src = 'task:' || f.feature || '/' || f.task " +
          "AND e.rel IN ('touches', 'changed') AND e.dst = ?))) " +
          "ORDER BY instr(f.text, ': rejected') > 0 DESC, f.at DESC, f.id DESC",
        who.feature,
        who.feature,
        eid,
        eid,
      )) {
        factRow(`${file} · `, fact);
      }
      for (const [fact] of this.all(
        "SELECT f.id FROM fact f JOIN about a ON a.fact = f.id WHERE a.entity = ? " +
          `AND f.state = 'kept' AND ${mine} ` +
          "ORDER BY f.confirmed DESC, f.used DESC, f.at DESC",
        eid,
        who.feature,
        who.feature,
      )) {
        factRow(`${file} · `, fact);
      }
      for (const fid of unique(
        this.all(
          "SELECT src FROM edge WHERE dst = ? AND rel = 'changed' AND src LIKE 'task:%' " +
            "ORDER BY rowid",
          eid,
        ).map(([src]) => (src as string).slice(5).split("/")[0]),
      )) {
        if (fid === who.feature) continue;
        const row = this.get("SELECT name FROM entity WHERE id = ?", `feature:${fid}`);
        rows.push([`- ${file} · feature ${fid} "${row ? row[0] : fid}" changed it`, []]);
      }
    }
    const expr = this.match(text);
    if (expr) {
      const refs = this.all(
        "SELECT ref FROM search WHERE search MATCH ? ORDER BY bm25(search) LIMIT 100",
        expr,
      ).map((r) => r[0] as string);
      const features = refs
        .filter((r) => r.startsWith("feature:") && r.slice(8) !== who.feature)
        .map((r) => r.slice(8));
      for (const fid of features.slice(0, 5)) {
        const name = (this.get("SELECT name FROM entity WHERE id = ?", `feature:${fid}`) as Row)[0];
        const decisions = this.all(
          "SELECT f.id, f.text FROM fact f JOIN about a ON a.fact = f.id " +
            `WHERE a.entity = ? AND f.kind = 'decision' AND f.state = 'kept' AND ${mine} ` +
            "ORDER BY f.at DESC, f.id DESC LIMIT 2",
          `feature:${fid}`,
          who.feature,
          who.feature,
        );
        for (const d of decisions) seen.add(d[0]);
        const tail = decisions.length > 0 ? `: ${decisions.map((d) => d[1]).join("; ")}` : "";
        rows.push([`- feature ${fid} "${name}"${tail}`, decisions.map((d) => d[0] as number)]);
      }
      let shown = 0;
      for (const ref of refs) {
        if (!ref.startsWith("fact:") || shown === 8) continue;
        const fact = Number(ref.slice(5));
        const ok = this.get(
          `SELECT 1 FROM fact f WHERE f.id = ? AND f.state = 'kept' AND ${mine}`,
          fact,
          who.feature,
          who.feature,
        );
        if (ok && !seen.has(fact)) {
          shown += 1;
          factRow("", fact);
        }
      }
    }
    if (rows.length === 0) return "";
    if (rows.length > BRIEF_LINES) {
      const hidden = rows.length - (BRIEF_LINES - 1);
      rows = [...rows.slice(0, BRIEF_LINES - 1), [`...${hidden} more: recall(about=[...])`, []]];
    }
    const used = rows.flatMap(([, ids]) => ids);
    this.tx(() => {
      for (const f of used) {
        this.run("UPDATE fact SET used = used + 1, used_at = ? WHERE id = ?", now(), f);
      }
    });
    return `${BRIEF_HEAD}\n${rows.map(([line]) => line).join("\n")}`;
  }

  // ---- what the human sees and may change

  /** The memory in three lines: how many facts, which things have most, how to look. */
  overview(): string {
    const live = this.all(
      "SELECT id, kind, source, state, retiring FROM fact WHERE state != 'retired'",
    );
    let head: string;
    if (live.length === 0) {
      head = "memory: nothing recorded yet";
    } else {
      const byKind = (k: string) => live.filter((r) => r[1] === k).length;
      const stale = live.filter((r) => STALE.includes(r[2]) && this.stale(r[0]).length > 0).length;
      const waiting = live.filter((r) => r[3] === "pending" || r[4] !== null).length;
      head =
        `memory: ${live.length} facts (project ${byKind("project")}, ` +
        `reference ${byKind("reference")}, decision ${byKind("decision")}), ` +
        `${stale} changed since written, ${waiting} waiting for a human`;
    }
    const lines = [head];
    const top = this.all(
      "SELECT a.entity, COUNT(DISTINCT a.fact) AS k FROM about a " +
        "JOIN fact f ON f.id = a.fact WHERE f.state != 'retired' " +
        "GROUP BY a.entity ORDER BY k DESC, a.entity LIMIT 5",
    );
    if (top.length > 0) {
      lines.push(`most facts: ${top.map(([e, k]) => `${this.name(e)} (${k})`).join(", ")}`);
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
    let found: Found | null = null;
    try {
      found = this.resolve(text, false);
    } catch (e) {
      if (!(e instanceof ValueError)) throw e; // a path outside the repo: no such entity
    }
    const m = /^#?(\d+)$/.exec(text);
    if (m && (text.startsWith("#") || found === null)) {
      const fact = Number(m[1]);
      if (!this.get("SELECT 1 FROM fact WHERE id = ?", fact)) return `no fact #${fact}`;
      const kinds = this.all(
        "SELECT a.entity, a.line, e.name FROM about a " +
          "LEFT JOIN entity e ON e.id = a.entity WHERE a.fact = ? ORDER BY a.rowid",
        fact,
      );
      const about = kinds.map(
        ([e, line, n]) => `- ${e.slice(0, e.indexOf(":"))} ${this.label(e, line, n)}`,
      );
      return [this.line(fact), "about:", ...about].join("\n");
    }
    if (found === null) return `nothing called ${text} in the memory`;
    const eid = found[0];
    const [ename, kind] = this.get("SELECT name, kind FROM entity WHERE id = ?", eid) as Row;
    const live: string[] = [];
    const gone: string[] = [];
    for (const fact of this.about([eid])) {
      (this.state(fact) !== "retired" ? live : gone).push(this.line(fact));
    }
    const out = [`${ename} (${kind})`, ...live.map((ln) => `- ${ln}`)];
    if (gone.length > 0) out.push("retired:", ...gone.map((ln) => `- ${ln}`));
    const outLinks = this.all("SELECT rel, dst FROM edge WHERE src = ?", eid).map(
      ([rel, dst]) => `${rel} -> ${this.name(dst)}`,
    );
    const inLinks = this.all("SELECT src, rel FROM edge WHERE dst = ?", eid).map(
      ([src, rel]) => `${rel} <- ${this.name(src)}`,
    );
    if (outLinks.length > 0 || inLinks.length > 0) {
      const groups = [outLinks, inLinks].filter((g) => g.length > 0).map((g) => g.join("; "));
      out.push(`links: ${groups.join(" · ")}`);
    }
    return out.join("\n");
  }

  private state(fact: number): string {
    return (this.get("SELECT state FROM fact WHERE id = ?", fact) as Row)[0];
  }

  /** Close a fact now, whatever its state: the human's word needs no gate. A feature's request to retire it is carried out, and the fact that replaces it is confirmed. */
  humanForget(fact: number, why: string): string {
    return this.tx(() => this._humanForget(fact, why));
  }

  /** `humanForget` inside the caller's transaction, which decides the commit. */
  private _humanForget(fact: number, why: string): string {
    why = why.trim() || "forgotten by the human";
    const row = this.get("SELECT state, retiring FROM fact WHERE id = ?", fact);
    if (row === undefined) return `no fact #${fact}`;
    if (row[0] === "retired") return `#${fact} is already retired`;
    if (row[0] === "pending") {
      this.erase(fact); // never kept: nothing to keep as history
      return `forgot #${fact}`;
    }
    const replaced: number | null =
      row[1] !== null ? ((JSON.parse(row[1]) as Ask).replaced_by ?? null) : null;
    this.run(
      "UPDATE fact SET state = 'retired', until = ?, why = ?, replaced_by = ?, " +
        "retiring = NULL WHERE id = ?",
      now(),
      why,
      replaced,
      fact,
    );
    if (replaced !== null) this.run("UPDATE fact SET confirmed = 1 WHERE id = ?", replaced);
    return `forgot #${fact}`;
  }

  /** What a gate slip shows besides the work: the facts this feature's task wrote and the retirements it asked for, which Approve keeps and Reject drops. */
  pendingText(fid: string, task: string | null): string {
    const lines: string[] = [];
    for (const [fact, text, kind, source] of this.all(
      "SELECT id, text, kind, source FROM fact WHERE state = 'pending' AND feature = ? " +
        "AND (task IS ? OR task IS NULL) ORDER BY id",
      fid,
      task,
    )) {
      const names = this.names(fact)
        .map(([n]) => n)
        .join(", ");
      lines.push(`+ #${fact} ${kind}: ${text} (about ${names}; ${source})`);
    }
    for (const [fact, text, ask] of this.asks(fid, task)) {
      lines.push(`- #${fact} "${text}": ${ask.why}`);
    }
    return lines.length > 0 ? `${PENDING_HEAD}\n${lines.join("\n")}` : "";
  }

  /** The retirements a feature's task asked for, and those it asked for outside any task (they go with its next gate); all of its with `anyTask`. */
  private asks(fid: string, task: string | null, anyTask = false): [number, string, Ask][] {
    const out: [number, string, Ask][] = [];
    for (const [fact, text, raw] of this.all(
      "SELECT id, text, retiring FROM fact WHERE retiring IS NOT NULL ORDER BY id",
    )) {
      const ask = JSON.parse(raw) as Ask;
      if (ask.feature === fid && (anyTask || ask.task === task || ask.task === null)) {
        out.push([fact, text, ask]);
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
      for (const [fact] of this.all(
        "SELECT id FROM fact WHERE state = 'pending' AND feature = ? " +
          "AND (task IS ? OR task IS NULL)",
        fid,
        task,
      )) {
        if (approved) {
          this.run(
            "UPDATE fact SET state = 'kept', confirmed = confirmed OR ? WHERE id = ?",
            human ? 1 : 0,
            fact,
          );
        } else {
          this.erase(fact);
        }
      }
      for (const [fact, , ask] of this.asks(fid, task)) {
        if (approved && human) {
          this.run(
            "UPDATE fact SET state = 'retired', until = ?, why = ?, replaced_by = ?, " +
              "retiring = NULL WHERE id = ?",
            now(),
            ask.why,
            ask.replaced_by,
            fact,
          );
          if (ask.replaced_by !== null) {
            this.run("UPDATE fact SET confirmed = 1 WHERE id = ?", ask.replaced_by);
          }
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
      ([fact, text, ask]) => `retire #${fact} "${text}": ${ask.why} (asked by ${ask.by})`,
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
    const live = this.all(
      "SELECT id, text, source, confirmed, COALESCE(used_at, at) FROM fact " +
        "WHERE state = 'kept' ORDER BY id",
    );
    for (const [fact, , source] of live) {
      if (STALE.includes(source)) {
        const stale = this.stale(fact);
        if (stale.length > 0) out.push(`stale #${fact}: ${stale.join("; ")}`);
      }
    }
    const words = new Map<number, Set<string>>(live.map((r) => [r[0], new Set(wordsOf(r[1]))]));
    const norms = new Map<number, string>(live.map((r) => [r[0], norm(r[1])]));
    const byEntity = new Map<string, number[]>();
    for (const [fact, entity] of this.all("SELECT fact, entity FROM about ORDER BY fact")) {
      if (words.has(fact)) {
        const list = byEntity.get(entity) ?? [];
        list.push(fact);
        byEntity.set(entity, list);
      }
    }
    const pairs = new Map<string, [number, number]>();
    // ponytail: pairwise per entity, O(k²) of its k facts
    for (const facts of byEntity.values()) {
      facts.forEach((a, i) => {
        for (const b of facts.slice(i + 1)) {
          const wa = words.get(a) as Set<string>;
          const wb = words.get(b) as Set<string>;
          const union = new Set([...wa, ...wb]);
          const common = [...wa].filter((w) => wb.has(w)).length;
          if (norms.get(a) === norms.get(b) || (union.size > 0 && common / union.size >= SIMILAR)) {
            pairs.set(`${a},${b}`, [a, b]);
          }
        }
      });
    }
    const sorted = [...pairs.values()].sort((p, q) => p[0] - q[0] || p[1] - q[1]);
    out.push(...sorted.map(([a, b]) => `duplicate #${a} #${b}`));
    const topics = this.all("SELECT id, name FROM entity WHERE kind = 'topic' ORDER BY id");
    topics.forEach(([x, xname], i) => {
      for (const [y, yname] of topics.slice(i + 1)) {
        const nx = (x as string).slice(6);
        const ny = (y as string).slice(6);
        if (ny.includes(nx) || nx.includes(ny) || distance(nx, ny) <= 2) {
          out.push(`close topics ${xname} | ${yname}`);
        }
      }
    });
    const cutoff = now() - UNUSED_DAYS * 86400;
    out.push(...live.filter((r) => !r[3] && r[4] < cutoff).map((r) => `unused #${r[0]}`));
    out.push(...this.asks("", null, true).map(([fact, , ask]) => `waiting #${fact}: ${ask.why}`));
    for (const [entity, facts] of byEntity) {
      if (facts.length > CROWDED) out.push(`crowded ${this.name(entity)}: ${facts.length} facts`);
    }
    for (const [note] of this.all("SELECT id FROM entity WHERE kind = 'note' ORDER BY id")) {
      const targets = this.all(
        "SELECT dst FROM edge WHERE src = ? AND rel = 'mentions' ORDER BY dst",
        note,
      ).map(([dst]) => this.name(dst));
      if (targets.length > 0) out.push(`note ${note.slice(5)} mentions ${targets.join(", ")}`);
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
      let foundEntity: Found | null;
      try {
        foundEntity = this.resolve(name, false);
      } catch (e) {
        if (e instanceof ValueError) continue;
        throw e;
      }
      if (foundEntity) ids.push(...this.about([foundEntity[0]]));
    }
    const live = unique(ids)
      .filter((f) => this.alive(f))
      .map((f) => this.line(f));
    return live.slice(0, CONTEXT_LINES).join("\n");
  }

  private alive(fact: number): boolean {
    const row = this.get("SELECT state FROM fact WHERE id = ?", fact);
    return row !== undefined && row[0] === "kept";
  }

  /** The topic a name stands for, or null (a name that is no topic, or no valid name: a model wrote it). */
  private topic(name: string): string | null {
    let found: Found | null;
    try {
      found = norm(name) ? this.resolve(name, false) : null;
    } catch (e) {
      if (e instanceof ValueError) return null;
      throw e;
    }
    return found?.[0].startsWith("topic:") ? found[0] : null;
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
    const row = this.get("SELECT op, ids, text, why FROM proposal WHERE n = ?", n);
    if (row === undefined) return `no proposal #${n} (run the memory routine first)`;
    const [op, raw, text, why] = row;
    const ids = JSON.parse(raw) as (string | number)[];
    const done = `applied ${n}: ${op} ${Graph.idsText(op, ids)}`;
    return this.tx(() => {
      this.run("DELETE FROM proposal WHERE n = ?", n);
      if (op === "retire") {
        const left: string[] = [];
        for (const i of ids) {
          const r = this._humanForget(i as number, why);
          if (!r.startsWith("forgot")) left.push(r);
        }
        return [done, ...left].join("\n");
      }
      if (op === "rewrite") {
        if (!ids.every((i) => this.alive(i as number))) {
          return `proposal #${n} is out of date: one of ${Graph.idsText(op, ids)} changed`;
        }
        this.rewrite(ids as number[], text, why);
        return done;
      }
      const src = this.topic(ids[0] as string);
      const dst = this.topic(ids[1] as string);
      if (!(src && dst) || src === dst) {
        return `proposal #${n} is out of date: a topic of ${Graph.idsText(op, ids)} is gone`;
      }
      this.merge(src, dst);
      return done;
    });
  }

  /** One new fact, the human's, in place of `ids`: the kind of the first, about all they were about. */
  private rewrite(ids: readonly number[], text: string, why: string): void {
    const about = new Map<string, number | null>();
    for (const [entity, line] of this.all(
      `SELECT entity, line FROM about WHERE fact IN (${ids.map(() => "?").join(",")}) ` +
        "ORDER BY fact, rowid",
      ...ids,
    )) {
      if (!about.has(entity)) about.set(entity, line);
    }
    const [kind] = this.get("SELECT kind FROM fact WHERE id = ?", ids[0]) as Row;
    const at = now();
    const created = this.run(
      "INSERT INTO fact(text, kind, source, role, at, state, confirmed) " +
        "VALUES (?, ?, 'inferred', 'human', ?, 'kept', 1)",
      text,
      kind,
      at,
    ).id;
    for (const [entity, line] of about) {
      const sha = entity.startsWith("file:") ? this.sha(entity.slice(5)) : null;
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
    const moved = this.all("SELECT fact FROM about WHERE entity = ?", src).map(
      (r) => r[0] as number,
    );
    this.run("UPDATE OR IGNORE about SET entity = ? WHERE entity = ?", dst, src);
    this.run("DELETE FROM about WHERE entity = ?", src);
    const [name, aliases] = this.get("SELECT name, aliases FROM entity WHERE id = ?", src) as Row;
    const [kept] = this.get("SELECT aliases FROM entity WHERE id = ?", dst) as Row;
    const merged = unique([
      ...(JSON.parse(kept) as string[]),
      name,
      src.slice(6),
      ...(JSON.parse(aliases) as string[]),
    ]);
    this.run("UPDATE entity SET aliases = ? WHERE id = ?", JSON.stringify(merged), dst);
    this.run("DELETE FROM edge WHERE src = ? OR dst = ?", src, src);
    this.dropEntity(src);
    this.indexEntity(dst);
    for (const fact of moved) this.indexFact(fact);
  }

  /** Delete a fact for good, with what it is about and its search entry. */
  rm(fact: number): string {
    return this.tx(() => {
      if (!this.get("SELECT 1 FROM fact WHERE id = ?", fact)) return `no fact #${fact}`;
      this.erase(fact);
      return `deleted #${fact}`;
    });
  }

  /** The facts that are not retired, newest first, as the web UI lists them. */
  facts(): FactRow[] {
    return this.all(
      "SELECT id, text, kind, source, role, feature, at, state, retiring, confirmed " +
        "FROM fact WHERE state != 'retired' ORDER BY at DESC, id DESC",
    ).map(([fact, text, kind, source, role, feature, at, state, retiring, confirmed]) => ({
      id: fact,
      text,
      kind,
      source,
      about: this.names(fact).map(([n]) => n),
      by: Graph.by(role, feature),
      at,
      confirmed: Boolean(confirmed),
      stale: STALE.includes(source) ? this.stale(fact) : [],
      waiting: state === "pending" || retiring !== null,
    }));
  }

  /** Write the graph as an Obsidian vault, one page per entity with its facts and links, so the human can browse it as a graph; rewritten whole each time. Returns the pages written. */
  export(folder: string): number {
    this.syncNotes();
    rmSync(folder, { recursive: true, force: true });
    const ents = new Map<string, [string, string]>(
      this.all("SELECT id, kind, name FROM entity").map(([eid, kind, name]) => [eid, [kind, name]]),
    );

    const root = resolveReal(folder);

    /** The page of an entity, built from a sanitized name; null if it would land outside the vault (a name is data, never a path). */
    const page = (eid: string): string | null => {
      const i = eid.indexOf(":");
      const kind = eid.slice(0, i);
      let rest = eid.slice(i + 1);
      if (kind === "topic") {
        rest = (norm((ents.get(eid) as [string, string])[1]) || rest).replaceAll(" ", "-");
      }
      const safe = rest
        .split("/")
        .map((p) => p.replace(UNSAFE, "_"))
        .filter((s) => s !== "" && s !== "." && s !== "..")
        .map((s) => s.replace(/[ .]+$/, "") || "_")
        .join("/");
      let rel: string;
      if (kind === "note") {
        rel = path.join("notes", safe || "_");
      } else {
        const folderName =
          ({ file: "files", task: "tasks" } as Record<string, string>)[kind] ?? `${kind}s`;
        rel = path.join(folderName, `${safe || "_"}.md`);
      }
      return relativeTo(root, resolveReal(path.join(root, rel))) !== null ? rel : null;
    };

    const pages = new Map<string, string>();
    for (const eid of ents.keys()) {
      const rel = page(eid);
      if (rel) pages.set(eid, rel);
    }
    for (const [eid, rel] of pages) {
      const [kind, name] = ents.get(eid) as [string, string];
      const target = path.join(folder, rel);
      mkdirSync(path.dirname(target), { recursive: true });
      if (kind === "note") {
        if (this.notes !== null) copyFileSync(path.join(this.notes, eid.slice(5)), target);
        continue;
      }
      const lines = [`# ${name}`, "", "## Facts"];
      for (const fact of this.about([eid])) {
        const [text, k, source, at, state, until, why] = this.get(
          "SELECT text, kind, source, at, state, until, why FROM fact WHERE id = ?",
          fact,
        ) as Row;
        const when = day(at);
        if (state === "retired") {
          const end = day(until || at);
          lines.push(`- ~~[${k}] ${text}~~ (#${fact}, retired ${end}: ${why})`);
        } else if (state === "kept") {
          lines.push(`- [${k}] ${text} (#${fact}, ${source}, ${when})`);
        }
      }
      const links: [string, string][] = this.all(
        "SELECT rel, dst FROM edge WHERE src = ?",
        eid,
      ).map(([rel2, dst]) => [rel2, dst]);
      links.push(
        ...this.all("SELECT src, rel FROM edge WHERE dst = ?", eid).map(
          ([src, rel2]) => [`<- ${rel2}`, src] as [string, string],
        ),
      );
      links.push(
        ...this.all(
          "SELECT DISTINCT b.entity FROM about a JOIN about b ON a.fact = b.fact " +
            "WHERE a.entity = ? AND b.entity != ? ORDER BY b.entity",
          eid,
          eid,
        ).map(([other]) => ["shares a fact with", other] as [string, string]),
      );
      lines.push("", "## Links");
      for (const [rel2, other] of links) {
        const otherPage = pages.get(other);
        if (otherPage !== undefined) {
          const p = path.relative(path.dirname(target), path.join(folder, otherPage));
          const link = p.replaceAll("\\", "/").replaceAll(" ", "%20");
          lines.push(`- ${rel2} [${this.name(other)}](${link})`);
        }
      }
      writeFileSync(target, `${lines.join("\n")}\n`, "utf-8");
    }
    return pages.size;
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

  /**
   * The entity a name stands for (and the line, for a file), by what it looks like: feature id,
   * skill, task, file, else a topic. `create` makes what is missing (a file must exist when the
   * repo is here); without it an unknown name is null.
   */
  private resolve(name: string, create: boolean): Found | null {
    const text = name.trim();
    const m = FEATURE.exec(text);
    if (m && this.has(`feature:${m[1]}`)) return [`feature:${m[1]}`, null];
    if (text.startsWith("skill:")) {
      if (text.length > MAX_NAME + 6) throw new ValueError(NAME_ERROR);
      if (!SKILL.test(text.slice(6))) throw new ValueError("skill names are lowercase-kebab-case");
      return this.known(text, "skill", text.slice(6), create);
    }
    if (text.startsWith("task:") && this.has(text)) return [text, null];
    if (text.includes("/") || text.includes("\\") || FILE.test(text)) {
      if (text.length > MAX_PATH) {
        throw new ValueError(`file paths in about are at most ${MAX_PATH} characters`);
      }
      const [p, line] = this.path(text);
      const eid = `file:${p}`;
      if (!create && !this.has(eid)) return null;
      if (create && this.repo !== null && !isFile(path.resolve(this.repo, p))) {
        throw new ValueError(
          `no such file in the repo: ${text} (name a topic instead, or write the file first)`,
        );
      }
      this.ensure(eid, "file", p);
      return [eid, line];
    }
    const n = norm(text);
    if (!n) throw new ValueError(ABOUT_ERROR);
    if (text.length > MAX_NAME) throw new ValueError(NAME_ERROR);
    for (const [eid, aliases] of this.all("SELECT id, aliases FROM entity WHERE kind = 'topic'")) {
      if (eid === `topic:${n}` || (JSON.parse(aliases) as string[]).some((a) => norm(a) === n)) {
        return [eid, null];
      }
    }
    return this.known(`topic:${n}`, "topic", text, create);
  }

  private known(eid: string, kind: string, name: string, create: boolean): Found | null {
    if (!this.has(eid)) {
      if (!create) return null;
      this.ensure(eid, kind, name);
    }
    return [eid, null];
  }

  private has(eid: string): boolean {
    return this.get("SELECT 1 FROM entity WHERE id = ?", eid) !== undefined;
  }

  /** Add an entity unless it is there; a new one becomes searchable. Never commits: the caller's `tx` decides, so a failed write leaves no entity behind. */
  private ensure(eid: string, kind: string, name: string): void {
    const cur = this.run(
      "INSERT OR IGNORE INTO entity(id, kind, name) VALUES (?, ?, ?)",
      eid,
      kind,
      name,
    );
    if (cur.changes > 0) this.indexEntity(eid);
  }

  private link(src: string, rel: string, dst: string): void {
    this.run("INSERT OR IGNORE INTO edge VALUES (?, ?, ?)", src, rel, dst);
  }

  private files(task: string, rel: string, files: readonly string[]): void {
    for (const f of files) {
      let p: string;
      try {
        [p] = this.path(f);
      } catch (e) {
        if (e instanceof ValueError) continue; // a path outside the repo is not this repo's file
        throw e;
      }
      this.ensure(`file:${p}`, "file", p);
      this.link(task, rel, `file:${p}`);
    }
  }

  private dropEntity(eid: string): void {
    this.run("DELETE FROM entity WHERE id = ?", eid);
    this.run("DELETE FROM search WHERE ref = ?", eid);
  }

  /** Ids of the facts about any of these entities, oldest first. */
  private about(entities: readonly string[]): number[] {
    const out: number[] = [];
    for (const eid of entities) {
      out.push(
        ...this.all("SELECT fact FROM about WHERE entity = ? ORDER BY fact", eid).map(
          (r) => r[0] as number,
        ),
      );
    }
    return out;
  }

  /** One step along the links: a file leads to the tasks that touched it and their features, a feature to its tasks. */
  private neighbours(eid: string): string[] {
    if (eid.startsWith("file:")) {
      const tasks = this.all(
        "SELECT DISTINCT src FROM edge WHERE dst = ? AND rel IN ('touches', 'changed')",
        eid,
      ).map((r) => r[0] as string);
      return [...tasks, ...tasks.map((t) => `feature:${t.slice(5).split("/")[0]}`)];
    }
    if (eid.startsWith("feature:")) {
      return this.all("SELECT dst FROM edge WHERE src = ?", eid).map((r) => r[0] as string);
    }
    return [];
  }

  // ---- search

  private index(ref: string, body: string): void {
    this.run("DELETE FROM search WHERE ref = ?", ref);
    this.run("INSERT INTO search(ref, body) VALUES (?, ?)", ref, body);
  }

  private indexEntity(eid: string): void {
    const [name, aliases, body] = this.get(
      "SELECT name, aliases, body FROM entity WHERE id = ?",
      eid,
    ) as Row;
    this.index(eid, [name, ...(JSON.parse(aliases) as string[]), body].join(" "));
  }

  private indexFact(fact: number): void {
    const [text] = this.get("SELECT text FROM fact WHERE id = ?", fact) as Row;
    const names = this.names(fact).map(([n]) => n);
    this.index(`fact:${fact}`, [text, ...names].join(" "));
  }

  /** A text as an FTS query: its first words (3+ letters), any of which may match. */
  private match(text: string): string | null {
    const words = unique(wordsOf(text)).slice(0, 12);
    return words.map((w) => `"${w}"`).join(" OR ") || null;
  }

  // ---- how a fact reads

  /** An entity as a fact line names it: a feature or task by id, a file by path. */
  private label(eid: string, line: number | null, name: string | null): string {
    const i = eid.indexOf(":");
    const kind = eid.slice(0, i);
    const rest = eid.slice(i + 1);
    if (kind === "feature" || kind === "task") return rest;
    if (kind === "file") return line ? `${rest}:${line}` : rest;
    if (kind === "skill") return `skill:${name || rest}`;
    return name || rest;
  }

  /** What a fact is about, as (shown name, line). */
  private names(fact: number): [string, number | null][] {
    return this.all(
      "SELECT a.entity, a.line, e.name FROM about a " +
        "LEFT JOIN entity e ON e.id = a.entity WHERE a.fact = ? ORDER BY a.rowid",
      fact,
    ).map(([eid, line, name]) => [this.label(eid, line, name), line]);
  }

  /** An entity's shown name, as `names` gives it (no line). */
  private name(eid: string): string {
    const row = this.get("SELECT name FROM entity WHERE id = ?", eid);
    return this.label(eid, null, row ? row[0] : null);
  }

  /** Who wrote a fact: the human (also for what the harness records), else a role. */
  private static by(role: string, feature: string): string {
    if (role === "human") return "human";
    return feature ? `${role} in ${feature}` : `${role} in chat`;
  }

  /** A fact as one line: what, about what, who said it and when, how it is known, and what the reader should beware of. */
  private line(fact: number): string {
    const [, text, kind, source, role, feature, at, state, until, by, why, retiring] = this.get(
      "SELECT id, text, kind, source, role, feature, at, state, until, replaced_by, " +
        "why, retiring FROM fact WHERE id = ?",
      fact,
    ) as Row;
    const names = this.names(fact)
      .map(([n]) => n)
      .join(", ");
    const who = Graph.by(role, feature);
    const when = day(at);
    const flags = STALE.includes(source) ? this.stale(fact) : [];
    if (state === "pending") flags.push("waiting for the next gate");
    if (retiring !== null) flags.push("waiting to be retired");
    if (state === "retired") {
      const gone = day(until || at);
      flags.push(`retired ${gone}: ${why}${by ? `, replaced by #${by}` : ""}`);
    }
    const tail = flags.map((f) => ` · ${f}`).join("");
    return `#${fact} ${kind}: ${text} · about ${names} · ${who}, ${when} · ${source}${tail}`;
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
    for (const [eid, sha] of this.all(
      "SELECT entity, sha FROM about WHERE fact = ? AND sha IS NOT NULL ORDER BY rowid",
      fact,
    )) {
      const file = eid.slice(eid.indexOf(":") + 1);
      const current = this.sha(file);
      if (current === null) out.push(`${file} is gone`);
      else if (current !== sha) out.push(`${file} changed since: check it before relying on it`);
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
      if (statSync(notes).isDirectory()) {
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
        this.all("SELECT id, mtime FROM entity WHERE kind = 'note'").map(([id, m]) => [id, m]),
      );
      const present = new Set([...files.keys()].map((n) => `note:${n}`));
      for (const eid of known.keys()) {
        if (present.has(eid)) continue;
        this.run("DELETE FROM edge WHERE src = ?", eid);
        this.dropEntity(eid);
      }
      for (const [name, file] of files) {
        const eid = `note:${name}`;
        let mtime: number;
        let body: string;
        try {
          mtime = statSync(file).mtimeMs / 1000;
          if (known.get(eid) === mtime) continue;
          body = readFileSync(file, "utf-8");
        } catch (e) {
          if (isOSError(e)) continue;
          throw e;
        }
        this.run(
          "INSERT INTO entity(id, kind, name, body, mtime) VALUES (?, 'note', ?, ?, ?) " +
            "ON CONFLICT(id) DO UPDATE SET name = excluded.name, body = excluded.body, " +
            "mtime = excluded.mtime",
          eid,
          Graph.noteTitle(body) || name,
          body,
          mtime,
        );
        this.indexEntity(eid);
        this.run("DELETE FROM edge WHERE src = ?", eid);
        this.noteLinks(eid, body);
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
    for (const ln of splitlines(text)) {
      if (ln.trim()) return ln.trim().replace(/^#+/, "").trim();
    }
    return "";
  }

  /** Link a note to the repo files it names in backticks and the features it cites. */
  private noteLinks(eid: string, body: string): void {
    if (this.repo !== null) {
      for (const code of unique([...body.matchAll(/`([^`\n]+)`/g)].map((m) => m[1]))) {
        let p: string;
        try {
          if (!isFile(path.resolve(this.repo, code))) continue;
          [p] = this.path(code);
        } catch (e) {
          if (e instanceof ValueError || isOSError(e)) continue;
          throw e;
        }
        this.ensure(`file:${p}`, "file", p);
        this.link(eid, "mentions", `file:${p}`);
      }
    }
    for (const fid of unique(
      [...body.matchAll(/(?<![\p{L}\p{N}_])[0-9a-f]{8}(?![\p{L}\p{N}_])/gu)].map((m) => m[0]),
    )) {
      if (this.has(`feature:${fid}`)) this.link(eid, "mentions", `feature:${fid}`);
    }
  }
}

function statExists(p: string): boolean {
  try {
    statSync(p);
    return true;
  } catch {
    return false;
  }
}
