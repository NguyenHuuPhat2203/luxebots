/**
 * What the harness reads of a repo without a model: a fingerprint of its files, to tell a
 * tree that changed from one that did not, and a short map of them for an agent's first
 * turn. The fingerprint needs git; outside a repository there is none, and the map comes
 * from a walk that skips the usual dependency and build folders.
 */
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import type { Dirent } from "node:fs";
import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { compareCodePoints, which } from "../std/compat.ts";

const execFileAsync = promisify(execFile);

const SKIP = new Set([
  ".git", ".luxebots", ".venv", "venv", "node_modules", "__pycache__", ".mypy_cache",
  ".pytest_cache", ".ruff_cache", "dist", "build", ".next", "target", ".idea", ".vs",
]); // biome-ignore format: one line per few names
const WALK_LIMIT = 20_000; // files listed outside git before the walk stops
const MAP_LINES = 150;
/** What is listed though git ignores it, the kind that counts most first. */
const DATA_EXTS = [
  ["csv", "tsv", "xlsx", "xlsm", "parquet", "sqlite", "sqlite3", "db", "ipynb"],
  ["pdf", "png", "jpg", "jpeg", "gif", "webp", "svg"],
];
const DATA_LIMIT = 500;
/** What a data file is called: an analysis reads it and leaves it as it is. */
const RAW_EXTS = [
  "csv",
  "tsv",
  "xls",
  "xlsx",
  "xlsm",
  "parquet",
  "feather",
  "sqlite",
  "sqlite3",
  "db",
];
export const RAW_DATA = new RegExp(`\\.(${RAW_EXTS.join("|")})$`, "i");
const maps = new Map<string, [string, string]>(); // repo -> (fingerprint, its map)

let gitExe: string | null | undefined; // `which("git")`, looked up once; a missing git stays null for the process on purpose (installing one means a restart)

/** What a git command gave: its output, or the reason it gave none (as a note a person can read). */
type GitResult = { out: Buffer } | { why: string };

/**
 * Run a read-only git query in `cwd`; `git` and the routines' reports share it. What reaches the
 * network or changes the repo runs in `worktree.ts`, which can stop git's whole process tree.
 */
export async function gitRun(args: string[], cwd: string): Promise<GitResult> {
  gitExe ??= which("git");
  if (gitExe === null) return { why: "(git is not installed)" };
  try {
    const { stdout } = await execFileAsync(gitExe, ["-C", cwd, ...args], {
      encoding: "buffer",
      timeout: 30_000,
      windowsHide: true,
      maxBuffer: 1 << 30,
    });
    return { out: stdout };
  } catch (e) {
    const err = e as {
      code?: unknown;
      killed?: boolean;
      stderr?: Buffer | string;
      message: string;
    };
    if (typeof err.code === "number" && !err.killed) {
      return {
        why: `(git: ${String(err.stderr ?? "")
          .trim()
          .slice(0, 200)})`,
      };
    }
    return { why: `(git did not run: ${err.message})` };
  }
}

/** A git command's output, null when git is missing, fails, or `cwd` is no repository. */
export async function git(args: string[], cwd: string): Promise<Buffer | null> {
  const r = await gitRun(args, cwd);
  return "out" in r ? r.out : null;
}

// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control chars in git refs is intentional
const BAD_REF_CHARS = /[\x00-\x20\x7f~^:?*[\\]|\.\.|@\{|\/\//;

/** A git remote name that cannot be read as an option or a path. */
export function safeRemote(name: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) && !name.includes("..");
}

/** A branch name git accepts and that cannot be read as an option. */
export function safeRef(name: string): boolean {
  return !(
    name === "" ||
    /^[-./]/.test(name) ||
    /[./]$|\.lock$/.test(name) ||
    BAD_REF_CHARS.test(name)
  );
}

function nulList(out: Buffer): string[] {
  return out
    .toString("utf-8")
    .split("\0")
    .filter((p) => p !== "");
}

/**
 * sha256 of what is in the folder as git sees it: HEAD, the index, the worktree's
 * changes to tracked files and every untracked file that is not ignored, name and bytes.
 * Equal fingerprints mean equal files (ignored ones aside: dependencies, build output).
 * null when `repo` is not in a git repository.
 */
export async function fingerprint(repo: string): Promise<string | null> {
  const [head, index, changes, others] = await Promise.all([
    git(["rev-parse", "--verify", "-q", "HEAD"], repo),
    git(["ls-files", "-s", "-z"], repo),
    git(["diff", "--binary", "--no-color", "--no-ext-diff"], repo),
    git(["ls-files", "-z", "--others", "--exclude-standard"], repo),
  ]);
  if (index === null || changes === null || others === null) return null;
  const parts = [
    head !== null && head.length > 0 ? head : Buffer.from("no commit"),
    index,
    changes,
  ];
  const h = createHash("sha256");
  for (const p of parts) h.update(Buffer.concat([p, Buffer.from("\0")]));
  for (const name of nulList(others).sort(compareCodePoints)) {
    h.update(Buffer.concat([Buffer.from(name), Buffer.from("\0")]));
    try {
      h.update(
        createHash("sha256")
          .update(await readFile(path.join(repo, name)))
          .digest(),
      );
    } catch {
      h.update("unreadable");
    }
  }
  return h.digest("hex");
}

/** Git's files of `repo` that are there (tracked and untracked, not ignored), sorted; null outside git. */
async function gitFiles(repo: string): Promise<string[] | null> {
  const [listed, gone] = await Promise.all([
    git(["ls-files", "-z", "--cached", "--others", "--exclude-standard"], repo),
    git(["ls-files", "-z", "--deleted"], repo), // git lists one deleted by hand until that is committed
  ]);
  if (listed === null) return null;
  const without = new Set(nulList(gone ?? Buffer.alloc(0)));
  return nulList(listed)
    .filter((f) => !without.has(f))
    .sort(compareCodePoints);
}

/**
 * Relative paths, forward slashes: git's (tracked and untracked, not ignored), else a
 * walk that skips `SKIP` and stops at `WALK_LIMIT` files.
 */
export async function files(repo: string): Promise<string[]> {
  const tracked = await gitFiles(repo);
  if (tracked !== null) return tracked;
  const found: string[] = [];
  const walk = async (dir: string, rel: string): Promise<boolean> => {
    const dirs: string[] = [];
    const names: string[] = [];
    let entries: Dirent[];
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return true; // os.walk has no onerror: an unreadable folder is skipped
    }
    for (const e of entries) {
      let isDir = e.isDirectory();
      if (e.isSymbolicLink()) {
        try {
          isDir = (await stat(path.join(dir, e.name))).isDirectory();
        } catch {
          isDir = false;
        }
        if (isDir) continue; // os.walk lists a link to a folder with the folders, never follows it
      }
      (isDir ? dirs : names).push(e.name);
    }
    for (const n of names.sort(compareCodePoints)) found.push(rel === "" ? n : `${rel}/${n}`);
    if (found.length >= WALK_LIMIT) return false;
    for (const d of dirs.filter((x) => !SKIP.has(x)).sort(compareCodePoints)) {
      if (!(await walk(path.join(dir, d), rel === "" ? d : `${rel}/${d}`))) return false;
    }
    return true;
  };
  await walk(repo, "");
  return found;
}

/**
 * The tables, notebooks, PDFs and pictures git ignores, relative and with forward slashes: data is often kept out of git, and its
 * human looks at it all the same. A dependency's own (`SKIP`) are none of the project's. At most `DATA_LIMIT`, tables and notebooks before the rest.
 */
export async function ignoredData(repo: string): Promise<string[]> {
  const specs = DATA_EXTS.flat().map((ext) => `:(icase)*.${ext}`);
  const found = await git(
    ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--", ...specs],
    repo,
  );
  const own = nulList(found ?? Buffer.alloc(0)).filter(
    (f) => !f.split("/").some((part) => SKIP.has(part) || part === "site-packages"),
  );
  const first = (f: string) => DATA_EXTS[0].includes(f.slice(f.lastIndexOf(".") + 1).toLowerCase());
  return [...own.filter(first), ...own.filter((f) => !first(f))].slice(0, DATA_LIMIT);
}

/** The data files of the folder `repo` (`RAW_DATA`), git's, ignored ones and any outside git; none of a dependency's. */
export async function dataFiles(repo: string): Promise<string[]> {
  const specs = RAW_EXTS.map((ext) => `:(icase)*.${ext}`);
  const listed = await git(["ls-files", "-z", "--cached", "--others", "--", ...specs], repo);
  return (listed === null ? await files(repo) : nulList(listed)).filter((f) => {
    const parts = f.split("/");
    // `~$sales.xlsx` is what Excel leaves beside a book it has open
    return (
      RAW_DATA.test(f) &&
      !(parts.at(-1) ?? "").startsWith("~$") &&
      !parts.some((p) => SKIP.has(p) || p === "site-packages")
    );
  });
}

/**
 * The `@` list of the composer: up to 30 of git's files (tracked and untracked, not ignored)
 * whose path holds `q`'s letters in order, any case; those whose file name holds `q` come
 * first. Outside git: none.
 */
export async function searchFiles(repo: string, q: string): Promise<string[]> {
  const own = await gitFiles(repo);
  if (own === null) return [];
  const want = [...q.toLowerCase()];
  const inOrder = (s: string): boolean => {
    let at = 0;
    for (const c of s) if (c === want[at] && ++at === want.length) return true;
    return want.length === 0;
  };
  const hits = own.filter((p) => inOrder(p.toLowerCase()));
  const named = (p: string): boolean =>
    p
      .slice(p.lastIndexOf("/") + 1)
      .toLowerCase()
      .includes(q.toLowerCase());
  return [...hits.filter(named), ...hits.filter((p) => !named(p))].slice(0, 30);
}

/**
 * `files` as an indented tree of at most `lines` lines: as many levels as fit, and a
 * folder below the last one shown as one line with how many files it holds.
 */
export function tree(fileList: string[], lines: number = MAP_LINES): string {
  if (fileList.length === 0) return "(no files)";
  const count = new Map<string, number>(); // folder -> files anywhere below it
  const children = new Map<string, Set<string>>();
  for (const f of fileList) {
    const parts = f.split("/");
    // the path itself, then each parent up to "."
    const chain = parts.map((_, i) => parts.slice(0, parts.length - i).join("/"));
    chain.push(".");
    for (const parent of chain.slice(1)) count.set(parent, (count.get(parent) ?? 0) + 1);
    for (let i = 0; i < chain.length - 1; i++) {
      const kids = children.get(chain[i + 1]) ?? new Set<string>();
      kids.add(chain[i]);
      children.set(chain[i + 1], kids);
    }
  }
  const atDepth = new Map<number, number>();
  for (const kids of children.values()) {
    for (const x of kids) {
      const d = x.split("/").length;
      atDepth.set(d, (atDepth.get(d) ?? 0) + 1);
    }
  }
  const at = (d: number) => atDepth.get(d) ?? 0;
  const maxDepth = Math.max(...atDepth.keys());
  let depth = 1;
  while (depth < maxDepth) {
    let sum = 0;
    for (let d = 1; d <= depth + 1; d++) sum += at(d);
    if (sum > lines) break;
    depth++;
  }
  let out: string[] = [];
  const name = (x: string) => x.slice(x.lastIndexOf("/") + 1);
  const walk = (folder: string, level: number): void => {
    const kids = [...(children.get(folder) ?? [])].sort(
      (a, b) =>
        Number(!children.has(a)) - Number(!children.has(b)) || compareCodePoints(name(a), name(b)),
    );
    for (const x of kids) {
      const pad = "  ".repeat(level - 1);
      if (children.has(x)) {
        const n = count.get(x) ?? 0;
        const said = level >= depth ? ` (${n} file${n !== 1 ? "s" : ""})` : "";
        out.push(`${pad}${name(x)}/${said}`);
        if (level < depth) walk(x, level + 1);
      } else {
        out.push(`${pad}${name(x)}`);
      }
    }
  };
  walk(".", 1);
  if (out.length > lines) out = [...out.slice(0, lines), `… ${out.length - lines} more lines`];
  return out.join("\n");
}

/**
 * The repo's map (`tree`), kept per repo while its fingerprint holds (outside git:
 * walked again every time).
 */
export async function mapOf(repo: string): Promise<string> {
  const fp = await fingerprint(repo);
  const hit = maps.get(repo);
  if (fp !== null && hit !== undefined && hit[0] === fp) return hit[1];
  const text = tree(await files(repo));
  if (fp !== null) maps.set(repo, [fp, text]);
  return text;
}
