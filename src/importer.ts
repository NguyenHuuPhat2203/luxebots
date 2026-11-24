/**
 * `luxebots import`: copy an hrstcrew home into a luxebots home. The source is only read.
 *
 * Copied: settings.json, agents/, users.json, anthropic_api_key, session_costs.json, inbox.json,
 * inbox-mock/, inbox.db (the inbox's mail store, as a snapshot), each project under projects/
 * and under users/<name>/projects/ (events.db and memory.db as snapshots, sessions.json,
 * links.json, routines.json, repo.txt, memory/, undo/, shots/, cwd/) and claude/ without its
 * credential files: the Claude login is not copied, /login again in the web UI.
 * Copied but off: telegram.json (one bot is polled from one place only).
 * Not copied: inbox.token (log in again with /inbox login outlook) and anything else, which is listed.
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";
import { isDir } from "./compat.ts";

interface ImportReport {
  copied: string[];
  skipped: string[];
  notes: string[];
}

const FILES = [
  "settings.json",
  "users.json",
  "anthropic_api_key",
  "session_costs.json",
  "inbox.json",
];
const DIRS = ["agents", "inbox-mock"];
const ROOT_DBS = ["inbox.db"];
const PROJECT_FILES = ["sessions.json", "links.json", "routines.json", "repo.txt"];
const PROJECT_DIRS = ["memory", "undo", "shots", "cwd"]; // cwd: a company server's, kept empty
const PROJECT_DBS = ["events.db", "memory.db"];
const SECRET = /credential|token/i;

const BOTH_RUNNING =
  "Do not run luxebots and hrstcrew at the same time on this data: routines and digests would be posted twice.";

/** Copies pieces of one home into another, one piece at a time, and notes each in its report. */
class Copy {
  readonly report: ImportReport = { copied: [], skipped: [], notes: [] };
  private readonly source: string;
  private readonly target: string;

  constructor(source: string, target: string) {
    this.source = source;
    this.target = target;
  }

  has(rel: string): boolean {
    return existsSync(path.join(this.source, rel));
  }

  isSub(rel: string): boolean {
    return isDir(path.join(this.source, rel));
  }

  file(rel: string): void {
    mkdirSync(path.dirname(path.join(this.target, rel)), { recursive: true });
    copyFileSync(path.join(this.source, rel), path.join(this.target, rel));
    this.report.copied.push(rel);
  }

  /** A folder with everything in it; `secrets`: leave out the credential and token files. */
  tree(rel: string, secrets = false): void {
    const entries = readdirSync(path.join(this.source, rel), { withFileTypes: true });
    for (const e of entries) {
      const sub = `${rel}/${e.name}`;
      if (secrets && SECRET.test(e.name)) this.report.skipped.push(sub);
      else if (e.isDirectory()) this.tree(sub, secrets);
      else this.file(sub);
    }
    mkdirSync(path.join(this.target, rel), { recursive: true });
    if (entries.length === 0) this.report.copied.push(rel); // an empty folder, made
  }

  /** A SQLite file, as a consistent snapshot. */
  snapshot(rel: string): void {
    const dest = path.join(this.target, rel);
    mkdirSync(path.dirname(dest), { recursive: true });
    rmSync(dest, { force: true });
    // VACUUM INTO: a consistent snapshot, also while hrstcrew is writing (the sync twin of backup())
    const db = new DatabaseSync(path.join(this.source, rel), { readOnly: true, timeout: 5000 });
    try {
      db.exec(`VACUUM INTO '${dest.replaceAll("'", "''")}'`);
    } finally {
      db.close();
    }
    this.report.copied.push(rel);
  }

  /** One project folder (`dir` under the source): its databases, files and folders; the rest is listed as skipped. */
  project(dir: string): void {
    for (const db of PROJECT_DBS) if (this.has(`${dir}/${db}`)) this.snapshot(`${dir}/${db}`);
    for (const f of PROJECT_FILES) if (this.has(`${dir}/${f}`)) this.file(`${dir}/${f}`);
    for (const d of PROJECT_DIRS) if (this.isSub(`${dir}/${d}`)) this.tree(`${dir}/${d}`);
    for (const e of readdirSync(path.join(this.source, dir))) {
      const rel = `${dir}/${e}`;
      if (!this.report.copied.some((c) => c === rel || c.startsWith(`${rel}/`))) {
        this.report.skipped.push(rel);
      }
    }
  }

  /** Each folder of `base` (projects/ or users/<name>/projects/) is one project. */
  projects(base: string): void {
    for (const p of readdirSync(path.join(this.source, base), { withFileTypes: true })) {
      const dir = `${base}/${p.name}`;
      if (p.isDirectory()) this.project(dir);
      else this.report.skipped.push(dir);
    }
  }
}

export function importHome(
  source: string,
  target: string,
  opts: { force?: boolean } = {},
): ImportReport {
  if (!isDir(source)) {
    throw new Error(`no hrstcrew home at ${source}`);
  }
  if (path.resolve(source) === path.resolve(target)) {
    throw new Error("source and target are the same folder");
  }
  if (existsSync(target) && !opts.force) {
    throw new Error(`${target} already exists (use --force to copy over it)`);
  }
  mkdirSync(target, { recursive: true });
  const copy = new Copy(source, target);
  const r = copy.report;

  for (const f of FILES) if (copy.has(f)) copy.file(f);
  for (const db of ROOT_DBS) if (copy.has(db)) copy.snapshot(db);
  for (const d of DIRS) if (copy.isSub(d)) copy.tree(d);
  if (copy.isSub("claude")) copy.tree("claude", true);

  if (copy.has("telegram.json")) {
    const cfg = JSON.parse(readFileSync(path.join(source, "telegram.json"), "utf-8"));
    cfg.on = false;
    writeFileSync(path.join(target, "telegram.json"), JSON.stringify(cfg, null, 2), "utf-8");
    r.copied.push("telegram.json");
    r.notes.push(
      "telegram.json copied with on=false: turn it on in luxebots when hrstcrew stops polling.",
    );
  }

  if (copy.isSub("projects")) copy.projects("projects");
  if (copy.isSub("users")) {
    for (const u of readdirSync(path.join(source, "users"), { withFileTypes: true })) {
      const dir = `users/${u.name}`;
      if (copy.isSub(dir) && copy.isSub(`${dir}/projects`)) copy.projects(`${dir}/projects`);
      for (const e of copy.isSub(dir) ? readdirSync(path.join(source, dir)) : [""]) {
        if (e !== "projects") r.skipped.push(e === "" ? dir : `${dir}/${e}`);
      }
    }
  }

  const done = new Set(r.copied.map((c) => c.split("/")[0]));
  for (const e of readdirSync(source)) if (!done.has(e)) r.skipped.push(e);
  if (copy.has("inbox.token")) {
    r.notes.push("inbox.token not copied: run /inbox login outlook again.");
  }
  if (r.skipped.includes("claude/.credentials.json")) {
    r.notes.push("claude/.credentials.json not copied: /login again in the web UI");
  }
  r.notes.push(BOTH_RUNNING);
  return r;
}
