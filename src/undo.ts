/**
 * The files a coder's task changed, as they were before it: kept on disk until a human
 * decides the change, so a Reject puts them back (after a restart too). Writes made with
 * Claude Code's own file tools (the brain's PreToolUse hook) and with an editor's file tools
 * (`HarnessTool.writes`, before the editor gets the call) are seen as they are about to
 * happen; what a shell command changed is handed in once it ran, with the content from before
 * it (`shadow.ts`). What the change shows a reviewer is read from `diffs()` (`flow.signals`).
 */
import { mkdirSync, readFileSync, rmdirSync, rmSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { isFile, readJson, relativeTo, resolveReal, sha256Hex, splitLines } from "./compat.ts";
import { type FileDiff, SequenceMatcher } from "./difflib.ts";

type Manifest = Record<string, { before: string | null; after: string | null }>;

/**
 * One task's kept files in `folder`: `manifest.json` maps each file the task wrote
 * (repo-relative) to the hash of its content before the task's first write (null: it did
 * not exist) and after the task's last run; the old contents sit in `blobs/`.
 */
export class Undo {
  private readonly folder: string;
  private readonly cwd: string;
  private manifest: string;

  constructor(folder: string, cwd: string) {
    this.folder = folder;
    this.cwd = cwd;
    this.manifest = path.join(folder, "manifest.json");
  }

  private load(): Manifest {
    return readJson<Manifest>(this.manifest, {});
  }

  private save(files: Manifest): void {
    writeFileSync(this.manifest, JSON.stringify(files, null, 1), "utf-8");
  }

  private hash(rel: string): string | null {
    const p = path.join(this.cwd, rel);
    return isFile(p) ? sha256Hex(readFileSync(p)) : null;
  }

  /**
   * Before a write: the file as it is now, the first time the task writes it; returns its
   * repo-relative name then, null when it was kept already or is outside the repo. `before`: the
   * content it had before a shell command changed it (null: it did not exist), when the file
   * on disk no longer holds it. `replace`: the file is kept already, but what it was kept as is
   * not its content before the task (a file tool kept it after a shell command had changed it),
   * so `before` is the content to put back.
   */
  keep(file: string, before?: Buffer | null, replace = false): string | null {
    const posix = relativeTo(resolveReal(this.cwd), resolveReal(path.resolve(this.cwd, file)));
    if (posix === null || posix === ".") return null;
    const files = this.load();
    const known = posix in files;
    if (known && !replace) return null;
    const p = path.join(this.cwd, posix);
    const data = before !== undefined ? before : isFile(p) ? readFileSync(p) : null;
    let hash: string | null = null;
    if (data !== null) {
      hash = sha256Hex(data);
      mkdirSync(path.join(this.folder, "blobs"), { recursive: true });
      writeFileSync(path.join(this.folder, "blobs", hash), data);
    }
    mkdirSync(this.folder, { recursive: true });
    this.save({ ...files, [posix]: { before: hash, after: null } });
    return known ? null : posix;
  }

  /**
   * After a run: what the task left in each file it wrote, so a file someone changed
   * after it is told apart (and left alone by `restore`).
   */
  seal(): void {
    const files = this.load();
    if (Object.keys(files).length === 0) return;
    this.save(
      Object.fromEntries(
        Object.entries(files).map(([rel, f]) => [rel, { ...f, after: this.hash(rel) }]),
      ),
    );
  }

  /**
   * Every kept file back as it was before the task -> `put`: put back; `left`: left as they
   * are because they changed after the task's last run. A file the task made is removed, and so
   * are the folders it leaves empty (any empty folder above it, up to the repo's root). The
   * kept copies are dropped.
   */
  restore(): { put: string[]; left: string[] } {
    const put: string[] = [];
    const left: string[] = [];
    for (const [rel, f] of Object.entries(this.load())) {
      const now = this.hash(rel);
      if (now === f.before) continue;
      if (now !== f.after) {
        left.push(rel);
        continue;
      }
      const p = path.join(this.cwd, rel);
      if (f.before === null) {
        unlinkSync(p);
        pruneEmpty(path.dirname(p), this.cwd);
      } else {
        mkdirSync(path.dirname(p), { recursive: true }); // a shell command may have removed the folder
        writeFileSync(p, readFileSync(path.join(this.folder, "blobs", f.before)));
      }
      put.push(rel);
    }
    this.drop();
    return { put, left };
  }

  drop(): void {
    rmSync(this.folder, { recursive: true, force: true });
  }

  /** The repo-relative files the task wrote (the binary ones too: `diffs` leaves those out). */
  files(): string[] {
    return Object.keys(this.load());
  }

  /** The kept files whose content now differs from before the task: a write that was denied or failed leaves none. */
  changed(): string[] {
    return Object.entries(this.load())
      .filter(([rel, f]) => this.hash(rel) !== f.before)
      .map(([rel]) => rel);
  }

  /**
   * What the changed files hold now, as one string: it differs once a write took effect. A file
   * that is only kept (its write was denied or failed) is not in it.
   */
  stamp(): string {
    return Object.entries(this.load())
      .flatMap(([rel, f]) => {
        const h = this.hash(rel);
        return h === f.before ? [] : [`${rel}:${h ?? "-"}`];
      })
      .join("\n");
  }

  /** What a kept file held before the task and holds now (empty: it did not exist, or is gone). */
  private sides(rel: string, f: Manifest[string]): { old: Buffer; now: Buffer } {
    const old = f.before
      ? readFileSync(path.join(this.folder, "blobs", f.before))
      : Buffer.alloc(0);
    const p = path.join(this.cwd, rel);
    return { old, now: isFile(p) ? readFileSync(p) : Buffer.alloc(0) };
  }

  /**
   * Each kept file's lines removed and added, from before the task to now. A file that is
   * not text is left out.
   */
  diffs(): FileDiff[] {
    const out: FileDiff[] = [];
    for (const [rel, f] of Object.entries(this.load())) {
      const { old, now } = this.sides(rel, f);
      if (old.includes(0) || now.includes(0)) continue;
      const a = splitLines(old.toString("utf-8"));
      const b = splitLines(now.toString("utf-8"));
      const removed: string[] = [];
      const added: string[] = [];
      for (const [tag, i1, i2, j1, j2] of new SequenceMatcher(a, b, false).getOpcodes()) {
        if (tag !== "equal") {
          removed.push(...a.slice(i1, i2));
          added.push(...b.slice(j1, j2));
        }
      }
      out.push({ file: rel, removed, added });
    }
    return out;
  }

  /**
   * A kept file from before the task to now as the lines of a unified diff (three lines of
   * context), the same text Claude Code's Edit shows; what a Reject would put back. `binary`: it
   * is not text and has no lines. Null: the task did not keep that file.
   */
  patch(rel: string): { lines: string[]; binary: boolean } | null {
    const files = this.load();
    if (!Object.hasOwn(files, rel)) return null;
    const { old, now } = this.sides(rel, files[rel]);
    if (old.includes(0) || now.includes(0)) return { lines: [], binary: true };
    const a = splitLines(old.toString("utf-8"));
    const b = splitLines(now.toString("utf-8"));
    return { lines: [`--- ${rel}`, `+++ ${rel}`, ...unified(a, b)], binary: false };
  }
}

const CONTEXT = 3;

/** The hunks of a unified diff of `a` into `b` (Python's `difflib.unified_diff` without the file header). */
function unified(a: string[], b: string[]): string[] {
  const codes = new SequenceMatcher(a, b, false).getOpcodes();
  if (codes.length === 0) return [];
  const [t0, p0, q0, r0, s0] = codes[0];
  if (t0 === "equal")
    codes[0] = [t0, Math.max(p0, q0 - CONTEXT), q0, Math.max(r0, s0 - CONTEXT), s0];
  const end = codes.length - 1;
  const [t1, p1, q1, r1, s1] = codes[end];
  if (t1 === "equal")
    codes[end] = [t1, p1, Math.min(q1, p1 + CONTEXT), r1, Math.min(s1, r1 + CONTEXT)];
  const groups: (typeof codes)[] = [];
  let group: typeof codes = [];
  for (const [tag, i1, i2, j1, j2] of codes) {
    let [from, to] = [i1, j1];
    // a long run of unchanged lines ends the hunk
    if (tag === "equal" && i2 - i1 > 2 * CONTEXT) {
      group.push([tag, i1, Math.min(i2, i1 + CONTEXT), j1, Math.min(j2, j1 + CONTEXT)]);
      groups.push(group);
      group = [];
      [from, to] = [Math.max(i1, i2 - CONTEXT), Math.max(j1, j2 - CONTEXT)];
    }
    group.push([tag, from, i2, to, j2]);
  }
  if (group.length > 0 && !(group.length === 1 && group[0][0] === "equal")) groups.push(group);
  const out: string[] = [];
  for (const g of groups) {
    const [i1, i2] = [g[0][1], g[g.length - 1][2]];
    const [j1, j2] = [g[0][3], g[g.length - 1][4]];
    // an empty side starts at the line before it: `@@ -0,0 +1,3 @@` for a new file
    out.push(`@@ -${i2 === i1 ? i1 : i1 + 1},${i2 - i1} +${j2 === j1 ? j1 : j1 + 1},${j2 - j1} @@`);
    for (const [tag, x1, x2, y1, y2] of g) {
      if (tag === "equal") out.push(...a.slice(x1, x2).map((l) => ` ${l}`));
      else out.push(...a.slice(x1, x2).map((l) => `-${l}`), ...b.slice(y1, y2).map((l) => `+${l}`));
    }
  }
  return out;
}

/**
 * `dir` and the folders above it, up to `root` (not included), removed while they are empty: the
 * folders a removed new file leaves empty, whether the task made them or they were empty before
 * it. A folder that holds anything stops the walk.
 */
function pruneEmpty(dir: string, root: string): void {
  for (
    let d = dir;
    relativeTo(root, d) !== null && relativeTo(root, d) !== ".";
    d = path.dirname(d)
  ) {
    try {
      rmdirSync(d);
    } catch {
      return; // not empty, or gone already
    }
  }
}
