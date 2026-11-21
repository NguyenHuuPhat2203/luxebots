/**
 * The files a coder's task changed, as they were before it: kept on disk until a human
 * decides the change, so a Reject puts them back (after a restart too). Only writes made with
 * Claude Code's own file tools are seen (the brain's PreToolUse hook): an editor's tools have
 * their own undo, and a file a shell command changes is not seen at all, as with Claude
 * Code's checkpoints. From the same copies: what the change shows a reviewer (`signals`).
 */
import {
  mkdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { sha256Hex } from "./compat.ts";
import { SequenceMatcher } from "./difflib.ts";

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

type Manifest = Record<string, { before: string | null; after: string | null }>;

function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

// splitlines() breaks on these control characters too
// biome-ignore lint/suspicious/noControlCharactersInRegex: the characters are the point
const LINE_END = /\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]/;

/** Python's `bytes.decode("utf-8", "replace").splitlines()`. */
function splitLines(buf: Buffer): string[] {
  const text = buf.toString("utf-8");
  const lines = text.split(LINE_END);
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/**
 * One task's kept files in `folder`: `manifest.json` maps each file the task wrote
 * (repo-relative) to the hash of its content before the task's first write (null: it did
 * not exist) and after the task's last run; the old contents sit in `blobs/`.
 */
export class Undo {
  folder: string;
  cwd: string;
  private manifest: string;

  constructor(folder: string, cwd: string) {
    this.folder = folder;
    this.cwd = cwd;
    this.manifest = path.join(folder, "manifest.json");
  }

  private load(): Manifest {
    if (!isFile(this.manifest)) return {};
    return JSON.parse(readFileSync(this.manifest, "utf-8"));
  }

  private save(files: Manifest): void {
    writeFileSync(this.manifest, JSON.stringify(files, null, 1), "utf-8");
  }

  private hash(rel: string): string | null {
    const p = path.join(this.cwd, rel);
    return isFile(p) ? sha256Hex(readFileSync(p)) : null;
  }

  /**
   * Before a write: the file as it is now, the first time the task writes it. A file
   * outside the repo is not kept.
   */
  keep(file: string): void {
    const full = resolveReal(path.resolve(this.cwd, file));
    const rel = path.relative(resolveReal(this.cwd), full);
    if (rel === "" || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) {
      return;
    }
    const posix = rel.split(path.sep).join("/");
    const files = this.load();
    if (posix in files) return;
    let before: string | null = null;
    const p = path.join(this.cwd, posix);
    if (isFile(p)) {
      const data = readFileSync(p);
      before = sha256Hex(data);
      mkdirSync(path.join(this.folder, "blobs"), { recursive: true });
      writeFileSync(path.join(this.folder, "blobs", before), data);
    }
    mkdirSync(this.folder, { recursive: true });
    this.save({ ...files, [posix]: { before, after: null } });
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
   * Every kept file back as it was before the task -> (put back, left as they are
   * because they changed after the task's last run). The kept copies are dropped.
   */
  restore(): [string[], string[]] {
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
      if (f.before === null) unlinkSync(p);
      else writeFileSync(p, readFileSync(path.join(this.folder, "blobs", f.before)));
      put.push(rel);
    }
    this.drop();
    return [put, left];
  }

  drop(): void {
    rmSync(this.folder, { recursive: true, force: true });
  }

  /**
   * Each kept file -> (its path, the lines the task removed, the lines it added),
   * from before the task to now. A file that is not text is left out.
   */
  diffs(): [string, string[], string[]][] {
    const out: [string, string[], string[]][] = [];
    for (const [rel, f] of Object.entries(this.load())) {
      const old = f.before
        ? readFileSync(path.join(this.folder, "blobs", f.before))
        : Buffer.alloc(0);
      const p = path.join(this.cwd, rel);
      const now = isFile(p) ? readFileSync(p) : Buffer.alloc(0);
      if (old.includes(0) || now.includes(0)) continue;
      const a = splitLines(old);
      const b = splitLines(now);
      const removed: string[] = [];
      const added: string[] = [];
      for (const [tag, i1, i2, j1, j2] of new SequenceMatcher(a, b, false).getOpcodes()) {
        if (tag !== "equal") {
          removed.push(...a.slice(i1, i2));
          added.push(...b.slice(j1, j2));
        }
      }
      out.push([rel, removed, added]);
    }
    return out;
  }
}

// A test file, or one in a tests folder
const TESTS =
  /(^|\/)(tests?|__tests__|spec)\/|(^|\/)(test_[^/]+|conftest\.py)$|_test\.[\p{L}\p{N}_]+$|\.(test|spec)\.[\p{L}\p{N}_]+$/u;
// A line that switches a check off for some code: the exceptions an agent adds are where
// a review starts (Böckeler, "Maintainability sensors for coding agents", 2026-05-27).
const SILENCED =
  /noqa|type:\s*ignore|pyright:\s*ignore|pylint:\s*disable|eslint-disable|@ts-(ignore|expect-error|nocheck)|nolint|#\[allow\(|@SuppressWarnings|pragma: no cover|(?<![\p{L}\p{N}_])(it|test|describe)\.skip(?![\p{L}\p{N}_])|(?<![\p{L}\p{N}_])x(it|describe)\(|pytest\.mark\.(skip|xfail)|unittest\.skip|@(Disabled|Ignore)(?![\p{L}\p{N}_])/u;
// Where checks are tuned: thresholds, rules, what a test run covers.
const CONFIG = [
  "pyproject.toml", "setup.cfg", "tox.ini", "pytest.ini", "mypy.ini", ".coveragerc", ".flake8",
  ".pylintrc", "ruff.toml", ".ruff.toml", ".eslintrc*", "eslint.config.*", ".prettierrc*",
  "jest.config.*", "vitest.config.*", "tsconfig*.json", "biome.json*", ".golangci.y*ml",
  "phpunit.xml*",
]; // biome-ignore format: patterns packed as in Python
const SHOWN = 5; // silenced lines listed on a slip, at most

/** `fnmatch` for the `*` patterns above (case-sensitive: `fnmatch`'s case rule on POSIX, not Windows). */
function fnmatch(name: string, pattern: string): boolean {
  const re = pattern.replace(/[.+^${}()|[\]\\?]/g, "\\$&").replaceAll("*", ".*");
  return new RegExp(`^${re}$`, "s").test(name);
}

/**
 * What a human should look at in a change, read from its diff alone -> (what keeps it
 * at its gate for a human: an existing test changed, a check silenced, a check's config
 * edited; what is only worth knowing: tests added).
 */
export function signals(diffs: [string, string[], string[]][]): [string[], string[]] {
  const held: string[] = [];
  const hints: string[] = [];
  const silenced: string[] = [];
  for (const [file, removed, added] of diffs) {
    const size = `(-${removed.length} +${added.length})`;
    if (TESTS.test(file)) {
      if (removed.length > 0) held.push(`edits tests: ${file} ${size}`);
      else if (added.length > 0) hints.push(`adds tests: ${file} (+${added.length})`);
    }
    const base = file.slice(file.lastIndexOf("/") + 1);
    if (CONFIG.some((c) => fnmatch(base, c)) && (removed.length > 0 || added.length > 0)) {
      held.push(`edits check config: ${file} ${size}`);
    }
    for (const ln of added) {
      if (SILENCED.test(ln)) silenced.push(`silences a check: ${file}: ${ln.trim().slice(0, 120)}`);
    }
  }
  const more = silenced.length - SHOWN;
  return [
    [...held, ...silenced.slice(0, SHOWN), ...(more > 0 ? [`...and ${more} more silenced`] : [])],
    hints,
  ];
}
