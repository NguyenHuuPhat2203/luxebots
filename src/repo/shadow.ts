/**
 * What a shell command changed in a repo, found with git and without touching the repo's own
 * git state. `Shadow.open` snapshots the files under `cwd` as one git tree and `close` snapshots
 * them again and lists the files that differ, each with its content from the first snapshot.
 *
 * The snapshots live in a folder of our own: a bare git dir (`GIT_DIR`, so the repo's `.git`
 * config, `info/attributes` and shared index files are not read), an index (`GIT_INDEX_FILE`)
 * and an object store (`GIT_OBJECT_DIRECTORY`) that reads the repo's objects through
 * alternates; the repo's `.git` is only read for its objects and its `info/exclude`, which is
 * copied. Nothing may change a byte on the way in: attributes are read from the empty tree and
 * `core.autocrlf` is off, so a CRLF file stays CRLF whatever the repo's `.gitattributes` and
 * the user's git config say.
 * What `.gitignore` leaves out (`node_modules/`) is not seen, nor is anything outside a git work
 * tree, nor a symlink or a submodule.
 */
import { execFile } from "node:child_process";
import { copyFileSync, type Dirent, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Lock } from "../std/aio.ts";
import { relativeTo, resolveReal, which } from "../std/compat.ts";

/** A file a shell command changed (`file`: relative to the folder, with slashes), as it was before it (null: it did not exist). */
export interface ShellChange {
  file: string;
  before: Buffer | null;
}

/** One watched command: `close` says what it changed (a second call says nothing). */
export interface ShadowWindow {
  close(): Promise<ShellChange[]>;
}

/** git 2.40 is the first with `GIT_ATTR_SOURCE`: an older one would convert line endings by the repo's attributes. */
const MIN_GIT: [number, number] = [2, 40];
const EMPTY_TREE = "4b825dc642cb6eb9a060e54bf8d69288fbee4904"; // a sha1 repo's; sha256 repos are left alone
const GITLINK = "160000";
const SYMLINK = "120000";
const NONE = "000000"; // the mode of a side that is not there
const TIMEOUT_MS = 120_000;
// ponytail: the objects only grow; past 512 MB they are deleted (and the next snapshot hashes the tree again) once no command is being watched. They are looked at when the first window opens, every 50 snapshots after that, and when a turn that watched a command ends. A real prune if a repo of many large changing files makes that slow.
const MAX_BYTES = 512 * 1024 * 1024;
const TRIM_EVERY = 50; // snapshots between two looks at the size of the objects

class GitError extends Error {
  readonly code: unknown;
  readonly stderr: string;

  constructor(args: string[], stderr: string, code: unknown) {
    super(`git ${args[0]}: ${stderr.trim().slice(0, 200)}`);
    this.code = code;
    this.stderr = stderr;
  }
}

/** What `add --ignore-errors` says of a file it could not read, before it exits 1. */
const UNREADABLE = /error: open\(|unable to index file|unable to read/;

/** Git's messages are read here (`UNREADABLE`): never translated, whatever the user's language. */
const UNTRANSLATED = { LC_ALL: "C", LANGUAGE: "" };

/** An open window: the tree of its first snapshot and the chat whose command it watches. */
interface Window {
  tree: string;
  owner: string;
}

/** A file that differs between two trees, with its blob in the older one (null: it was not there). */
interface ChangedBlob {
  file: string;
  blob: string | null;
}

/** Where git runs for one folder: its executable, environment and fixed options. */
interface ShadowGit {
  exe: string;
  /** the folder's path in the work tree, with slashes ("." when it is the root) */
  prefix: string;
  /** the repo's `info/exclude`, and where our own git dir reads it from */
  exclude: [from: string, to: string];
  env: NodeJS.ProcessEnv;
  options: string[];
}

const slashed = (p: string): string => p.replaceAll("\\", "/");

/** Run git with `repo`'s executable and environment in `cwd`; `input` goes to its stdin. */
function shadowGit(
  repo: { exe: string; env: NodeJS.ProcessEnv },
  args: string[],
  cwd: string,
  input?: string,
): Promise<Buffer> {
  const { promise, resolve, reject } = Promise.withResolvers<Buffer>();
  const child = execFile(
    repo.exe,
    args,
    {
      cwd,
      env: repo.env,
      encoding: "buffer",
      timeout: TIMEOUT_MS,
      windowsHide: true,
      maxBuffer: 1 << 30,
    },
    (err, stdout, stderr) => {
      if (err === null) resolve(stdout);
      else reject(new GitError(args, stderr.toString("utf-8") || err.message, err.code));
    },
  );
  child.stdin?.end(input);
  return promise;
}

/** The size of the files under `dir`, in bytes, read without blocking (0 when there is none). */
async function folderSize(dir: string): Promise<number> {
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  const sizes = await Promise.all(
    entries.map((e) =>
      e.isDirectory()
        ? folderSize(path.join(dir, e.name))
        : stat(path.join(dir, e.name)).then((s) => s.size),
    ),
  );
  return sizes.reduce((n, size) => n + size, 0);
}

/** The blobs `cat-file --batch` printed for `ids`, in order. */
function parseBlobs(out: Buffer, ids: string[]): Map<string, Buffer> {
  const blobs = new Map<string, Buffer>();
  let at = 0;
  for (const id of ids) {
    const eol = out.indexOf(10, at);
    const [, type, size] = out.toString("latin1", at, eol).split(" ");
    if (type !== "blob") throw new Error(`git cat-file: no blob ${id}`);
    const end = eol + 1 + Number(size);
    blobs.set(id, out.subarray(eol + 1, end));
    at = end + 1;
  }
  return blobs;
}

export class ShellChangeWatcher {
  private readonly folder: string;
  private readonly cwd: string;
  /** every git command runs under it: two windows never use the index at once */
  private readonly lock = new Lock();
  /** the windows open now, oldest first: their snapshots' trees and whose command each watches */
  private readonly windows: Window[] = [];
  private found: Promise<ShadowGit | null> | null = null;
  private snapshots = TRIM_EVERY;
  private readonly limit: number;

  /**
   * `folder`: where the snapshots are kept (ours alone); `cwd`: the folder watched, in a git work
   * tree or not; `limit`: the size of the objects, in bytes, past which they are deleted.
   */
  constructor(folder: string, cwd: string, limit = MAX_BYTES) {
    this.folder = path.resolve(folder);
    this.cwd = cwd;
    this.limit = limit;
  }

  /**
   * A window on the files under `cwd` from now, for a command of `owner` (a chat): the folder as
   * it is now is snapshotted. null when there is nothing to watch with (no git, a git older than
   * 2.40, `cwd` outside a work tree); that is found out once. A failed git command rejects.
   */
  async open(owner: string): Promise<ShadowWindow | null> {
    const repo = await this.locate();
    if (repo === null) return null;
    return this.lock.run(async () => {
      await this.trim(false);
      const win = { tree: await this.snapshot(repo), owner };
      this.windows.push(win);
      return { close: () => this.close(repo, win) };
    });
  }

  /**
   * A look at the size of the objects, for when a turn is over (a command run in the background
   * keeps `open` from looking): they are deleted when past the limit and no window is open.
   */
  async settle(): Promise<void> {
    await this.lock.run(() => this.trim(true));
  }

  private close(repo: ShadowGit, win: Window): Promise<ShellChange[]> {
    return this.lock.run(async () => {
      if (!this.windows.includes(win)) return [];
      try {
        const now = await this.snapshot(repo);
        if (now === win.tree) return [];
        // The files are the ones that differ since this window opened (what another owner's
        // command did before it is not this one's). Each one's content from before is the one
        // of the owner's oldest window still open: a command of the same chat that began
        // earlier may have written the file before this one began.
        const own = await this.diff(repo, win.tree, now);
        const oldest = this.windows.find((w) => w.owner === win.owner) ?? win;
        const wide = oldest === win ? own : await this.diff(repo, oldest.tree, now);
        const names = new Set(own.map((f) => f.file));
        return await this.contents(
          repo,
          wide.filter((f) => names.has(f.file)),
        );
      } finally {
        this.windows.splice(this.windows.indexOf(win), 1);
      }
    });
  }

  private locate(): Promise<ShadowGit | null> {
    this.found ??= this.find().catch((e) => {
      this.found = null; // a folder that could not be made may be next time
      throw e;
    });
    return this.found;
  }

  private async find(): Promise<ShadowGit | null> {
    const exe = which("git");
    if (exe === null) return null;
    const plain = { exe, env: { ...process.env, ...UNTRANSLATED } };
    let said: string;
    try {
      const version = await shadowGit(plain, ["--version"], this.cwd);
      const [, major, minor] = /(\d+)\.(\d+)/.exec(version.toString("utf-8")) ?? [];
      if (Number(major) * 1000 + Number(minor) < MIN_GIT[0] * 1000 + MIN_GIT[1]) return null;
      const parts = [
        "--show-toplevel",
        "--absolute-git-dir",
        "--git-common-dir",
        "--show-object-format",
      ];
      said = (await shadowGit(plain, ["rev-parse", ...parts], this.cwd)).toString("utf-8");
    } catch {
      return null; // not a repository (or git does not run here)
    }
    const [top, , common, format] = said.split(/\r?\n/);
    const prefix = relativeTo(resolveReal(top), resolveReal(this.cwd));
    if (format !== "sha1" || prefix === null) return null;
    // Git runs in a bare repository of our own, over the repo's work tree: the repo's own
    // `.git` (its config, `info/attributes`, shared index files) is never read for anything but
    // its objects and its `info/exclude`.
    const gitDir = path.join(this.folder, "git");
    if (!existsSync(path.join(gitDir, "HEAD"))) {
      mkdirSync(this.folder, { recursive: true });
      await shadowGit(plain, ["init", "--bare", "-q", "--template=", slashed(gitDir)], this.cwd);
    }
    const attributes = path.join(this.folder, "attributes");
    writeFileSync(attributes, ""); // no file of the repo's or the user's says how to convert
    const commonDir = path.resolve(this.cwd, common);
    return {
      exe,
      prefix,
      exclude: [path.join(commonDir, "info", "exclude"), path.join(gitDir, "info", "exclude")],
      env: {
        ...process.env,
        ...UNTRANSLATED,
        GIT_DIR: slashed(gitDir),
        GIT_WORK_TREE: slashed(top),
        GIT_INDEX_FILE: slashed(path.join(this.folder, "index")),
        GIT_OBJECT_DIRECTORY: slashed(path.join(this.folder, "objects")),
        GIT_ALTERNATE_OBJECT_DIRECTORIES: slashed(path.join(commonDir, "objects")),
        GIT_ATTR_SOURCE: EMPTY_TREE,
        GIT_OPTIONAL_LOCKS: "0",
      },
      options: ["-c", "core.autocrlf=false", "-c", `core.attributesFile=${slashed(attributes)}`],
    };
  }

  /**
   * The objects are deleted (with the index) when they have grown past the limit, once no window
   * is open: `force`, or every `TRIM_EVERY` snapshots. The lock is held. The size is read from
   * the folder with async calls: no git process, and the server thread is never blocked.
   */
  private async trim(force: boolean): Promise<void> {
    if (this.windows.length > 0 || (!force && this.snapshots < TRIM_EVERY)) return;
    this.snapshots = 0;
    const objects = path.join(this.folder, "objects");
    if ((await folderSize(objects)) <= this.limit) return;
    await rm(objects, { recursive: true, force: true });
    await rm(path.join(this.folder, "index"), { force: true });
  }

  /** The files under `cwd` as a tree id: the private index brought up to date, then written out. */
  private async snapshot(repo: ShadowGit): Promise<string> {
    mkdirSync(path.join(this.folder, "objects"), { recursive: true });
    const [from, to] = repo.exclude; // the repo's own excludes still apply
    mkdirSync(path.dirname(to), { recursive: true });
    if (existsSync(from)) copyFileSync(from, to);
    else rmSync(to, { force: true });
    this.snapshots += 1;
    try {
      await shadowGit(repo, [...repo.options, "add", "-A", "--ignore-errors", "--", "."], this.cwd);
    } catch (e) {
      // exit 1 with git's words for it: a file it could not read (a database a server holds
      // open) was left out and the rest is in; any other failure is the snapshot's
      if (!(e instanceof GitError && e.code === 1 && UNREADABLE.test(e.stderr))) throw e;
    }
    return (await shadowGit(repo, [...repo.options, "write-tree"], this.cwd))
      .toString("utf-8")
      .trim();
  }

  /** The files of `cwd` that differ between two trees, with the blob each had in `base` (null: it was not there). */
  private async diff(repo: ShadowGit, base: string, now: string): Promise<ChangedBlob[]> {
    const args = ["diff-tree", "-r", "-z", "--no-renames", base, now];
    const out = await shadowGit(repo, [...repo.options, ...args], this.cwd);
    const parts = out.toString("utf-8").split("\0");
    const found: ChangedBlob[] = [];
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const [from, to, blob, after] = parts[i].slice(1).split(" ");
      if ([from, to].some((m) => m === GITLINK || m === SYMLINK) || blob === after) continue;
      const file = this.inside(repo, parts[i + 1]);
      if (file !== null) found.push({ file, blob: from === NONE ? null : blob });
    }
    return found;
  }

  /** `found` with each blob read. */
  private async contents(repo: ShadowGit, found: ChangedBlob[]): Promise<ShellChange[]> {
    const ids = [...new Set(found.flatMap((f) => (f.blob === null ? [] : [f.blob])))];
    const batch =
      ids.length === 0
        ? null
        : await shadowGit(
            repo,
            [...repo.options, "cat-file", "--batch"],
            this.cwd,
            `${ids.join("\n")}\n`,
          );
    const blobs = batch === null ? new Map<string, Buffer>() : parseBlobs(batch, ids);
    return found.map((f) => ({
      file: f.file,
      before: f.blob === null ? null : (blobs.get(f.blob) ?? null),
    }));
  }

  /** `file` (relative to the work tree's root) relative to `cwd`; null: it is not under it. */
  private inside(repo: ShadowGit, file: string): string | null {
    if (repo.prefix === ".") return file;
    return file.startsWith(`${repo.prefix}/`) ? file.slice(repo.prefix.length + 1) : null;
  }
}
