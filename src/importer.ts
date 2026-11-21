/**
 * `luxebots import`: copy an hrstcrew home into a luxebots home. The source is only read.
 *
 * Copied: settings.json, agents/, users.json, anthropic_api_key, session_costs.json, inbox.json,
 * inbox-mock/, inbox.db (the inbox's mail store, as a snapshot), each project under projects/
 * and under users/<name>/projects/ (events.db and memory.db as snapshots, sessions.json,
 * links.json, routines.json, repo.txt, memory/, undo/, shots/, cwd/) and claude/ without its
 * credential files: the Claude login is not copied, /login again in the web UI.
 * Copied but off: telegram.json (one bot is polled from one place only).
 * Not copied: inbox.token (log in again with /inbox login) and anything else, which is listed.
 */
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { DatabaseSync } from "node:sqlite";

export interface ImportReport {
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

export function importHome(
  source: string,
  target: string,
  opts: { force?: boolean } = {},
): ImportReport {
  if (!existsSync(source) || !statSync(source).isDirectory()) {
    throw new Error(`no hrstcrew home at ${source}`);
  }
  if (path.resolve(source) === path.resolve(target)) {
    throw new Error("source and target are the same folder");
  }
  if (existsSync(target) && !opts.force) {
    throw new Error(`${target} already exists (use --force to copy over it)`);
  }
  const r: ImportReport = { copied: [], skipped: [], notes: [] };
  mkdirSync(target, { recursive: true });

  const file = (rel: string) => {
    mkdirSync(path.dirname(path.join(target, rel)), { recursive: true });
    copyFileSync(path.join(source, rel), path.join(target, rel));
    r.copied.push(rel);
  };
  const tree = (rel: string, secrets = false) => {
    const entries = readdirSync(path.join(source, rel), { withFileTypes: true });
    for (const e of entries) {
      const sub = `${rel}/${e.name}`;
      if (secrets && SECRET.test(e.name)) r.skipped.push(sub);
      else if (e.isDirectory()) tree(sub, secrets);
      else file(sub);
    }
    mkdirSync(path.join(target, rel), { recursive: true });
    if (entries.length === 0) r.copied.push(rel); // an empty folder, made
  };
  const snapshot = (rel: string) => {
    const dest = path.join(target, rel);
    mkdirSync(path.dirname(dest), { recursive: true });
    rmSync(dest, { force: true });
    // VACUUM INTO: a consistent snapshot, also while hrstcrew is writing (the sync twin of backup())
    const db = new DatabaseSync(path.join(source, rel), { readOnly: true, timeout: 5000 });
    try {
      db.exec(`VACUUM INTO '${dest.replaceAll("'", "''")}'`);
    } finally {
      db.close();
    }
    r.copied.push(rel);
  };
  const has = (rel: string) => existsSync(path.join(source, rel));
  const isDir = (rel: string) => has(rel) && statSync(path.join(source, rel)).isDirectory();

  for (const f of FILES) if (has(f)) file(f);
  for (const db of ROOT_DBS) if (has(db)) snapshot(db);
  for (const d of DIRS) if (isDir(d)) tree(d);
  if (isDir("claude")) tree("claude", true);

  if (has("telegram.json")) {
    const cfg = JSON.parse(readFileSync(path.join(source, "telegram.json"), "utf-8"));
    cfg.on = false;
    writeFileSync(path.join(target, "telegram.json"), JSON.stringify(cfg, null, 2), "utf-8");
    r.copied.push("telegram.json");
    r.notes.push(
      "telegram.json copied with on=false: turn it on in luxebots when hrstcrew stops polling.",
    );
  }

  /** Each folder of `base` (projects/ or users/<name>/projects/) is one project. */
  const projects = (base: string) => {
    for (const p of readdirSync(path.join(source, base), { withFileTypes: true })) {
      const dir = `${base}/${p.name}`;
      if (!p.isDirectory()) {
        r.skipped.push(dir);
        continue;
      }
      for (const db of PROJECT_DBS) if (has(`${dir}/${db}`)) snapshot(`${dir}/${db}`);
      for (const f of PROJECT_FILES) if (has(`${dir}/${f}`)) file(`${dir}/${f}`);
      for (const d of PROJECT_DIRS) if (isDir(`${dir}/${d}`)) tree(`${dir}/${d}`);
      for (const e of readdirSync(path.join(source, dir))) {
        const rel = `${dir}/${e}`;
        if (!r.copied.some((c) => c === rel || c.startsWith(`${rel}/`))) r.skipped.push(rel);
      }
    }
  };
  if (isDir("projects")) projects("projects");
  if (isDir("users")) {
    for (const u of readdirSync(path.join(source, "users"), { withFileTypes: true })) {
      const dir = `users/${u.name}`;
      if (isDir(dir) && isDir(`${dir}/projects`)) projects(`${dir}/projects`);
      for (const e of isDir(dir) ? readdirSync(path.join(source, dir)) : [""]) {
        if (e !== "projects") r.skipped.push(e === "" ? dir : `${dir}/${e}`);
      }
    }
  }

  const done = new Set(r.copied.map((c) => c.split("/")[0]));
  for (const e of readdirSync(source)) if (!done.has(e)) r.skipped.push(e);
  if (has("inbox.token")) r.notes.push("inbox.token not copied: run /inbox login again.");
  if (r.skipped.includes("claude/.credentials.json")) {
    r.notes.push("claude/.credentials.json not copied: /login again in the web UI");
  }
  r.notes.push(BOTH_RUNNING);
  return r;
}
