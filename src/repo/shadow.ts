import { execFile } from "node:child_process";
import { copyFileSync, type Dirent, existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { readdir, rm, stat } from "node:fs/promises";
import path from "node:path";
import { Lock } from "../std/aio.ts";
import { relativeTo, resolveReal } from "../std/compat.ts";
import { gitExecutable, SAFE_GIT_FLAGS } from "./repo.ts";

export interface ShellChange {
  file: string;
  before: Buffer | null;
}

export interface ShadowWindow {
  close(): Promise<ShellChange[]>;
}

const FIRST_GIT_WITH_ATTR_SOURCE: { major: number; minor: number } = { major: 2, minor: 40 };
const EMPTY_TREE_SHA1 = "4b825dc642cb6eb9a060e54bf8d69288fbee4904";
const GITLINK_MODE = "160000";
const SYMLINK_MODE = "120000";
const ABSENT_MODE = "000000";
const GIT_TIMEOUT_MS = 120_000;
const MAX_GIT_OUTPUT_BYTES: number = 1 << 30;
const MAX_OBJECTS_BYTES: number = 512 * 1024 * 1024;
const SNAPSHOTS_BETWEEN_SIZE_CHECKS = 50;
const MAX_GIT_ERROR_CHARS = 200;

class GitError extends Error {
  readonly code: unknown;
  readonly stderr: string;

  constructor(args: string[], stderr: string, code: unknown) {
    super(`git ${args[0]}: ${stderr.trim().slice(0, MAX_GIT_ERROR_CHARS)}`);
    this.code = code;
    this.stderr = stderr;
  }
}

const UNREADABLE_FILE_MESSAGE = /error: open\(|unable to index file|unable to read/;

const UNTRANSLATED_MESSAGES: Readonly<Record<string, string>> = { LC_ALL: "C", LANGUAGE: "" };

interface OpenWindow {
  readonly tree: string;
  readonly owner: string;
}

interface ChangedBlob {
  readonly file: string;
  readonly blob: string | null;
}

interface GitProgram {
  readonly executable: string;
  readonly env: NodeJS.ProcessEnv;
}

interface ShadowGit extends GitProgram {
  readonly prefix: string;
  readonly exclude: { readonly source: string; readonly target: string };
  readonly options: string[];
}

function slashed(file: string): string {
  return file.replaceAll("\\", "/");
}

interface GitCall {
  readonly args: string[];
  readonly cwd: string;
  readonly input?: string;
}

function shadowGit(git: GitProgram, { args, cwd, input }: GitCall): Promise<Buffer> {
  const { promise, resolve, reject } = Promise.withResolvers<Buffer>();
  const child = execFile(
    git.executable,
    [...SAFE_GIT_FLAGS, ...args],
    {
      cwd,
      env: git.env,
      encoding: "buffer",
      timeout: GIT_TIMEOUT_MS,
      windowsHide: true,
      maxBuffer: MAX_GIT_OUTPUT_BYTES,
    },
    (error, stdout, stderr) => {
      if (error === null) resolve(stdout);
      else reject(new GitError(args, stderr.toString("utf-8") || error.message, error.code));
    },
  );
  child.stdin?.end(input);
  return promise;
}

async function folderSize(dir: string): Promise<number> {
  let entries: Dirent[];
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch {
    return 0;
  }
  const sizes = await Promise.all(
    entries.map((entry) =>
      entry.isDirectory()
        ? folderSize(path.join(dir, entry.name))
        : stat(path.join(dir, entry.name)).then((stats) => stats.size),
    ),
  );
  return sizes.reduce((total, size) => total + size, 0);
}

function parseBlobs(output: Buffer, ids: string[]): Map<string, Buffer> {
  const blobs = new Map<string, Buffer>();
  let position = 0;
  for (const id of ids) {
    const lineEnd = output.indexOf(10, position);
    const [, type, size] = output.toString("latin1", position, lineEnd).split(" ");
    if (type !== "blob") throw new Error(`git cat-file: no blob ${id}`);
    const end = lineEnd + 1 + Number(size);
    blobs.set(id, output.subarray(lineEnd + 1, end));
    position = end + 1;
  }
  return blobs;
}

interface WorkTree {
  readonly top: string;
  readonly commonDir: string;
  readonly prefix: string;
}

async function isGitNewEnough(git: GitProgram, cwd: string): Promise<boolean> {
  const version = await shadowGit(git, { args: ["--version"], cwd });
  const [, major, minor] = /(\d+)\.(\d+)/.exec(version.toString("utf-8")) ?? [];
  const { major: firstMajor, minor: firstMinor } = FIRST_GIT_WITH_ATTR_SOURCE;
  return Number(major) * 1000 + Number(minor) >= firstMajor * 1000 + firstMinor;
}

async function workTreeAt(git: GitProgram, cwd: string): Promise<WorkTree | null> {
  let described: string;
  try {
    if (!(await isGitNewEnough(git, cwd))) return null;
    const parts = [
      "--show-toplevel",
      "--absolute-git-dir",
      "--git-common-dir",
      "--show-object-format",
    ];
    described = (await shadowGit(git, { args: ["rev-parse", ...parts], cwd })).toString("utf-8");
  } catch {
    return null;
  }
  const [top, , common, format] = described.split(/\r?\n/);
  const prefix = relativeTo(resolveReal(top), resolveReal(cwd));
  if (format !== "sha1" || prefix === null) return null;
  return { top, commonDir: path.resolve(cwd, common), prefix };
}

export class ShellChangeWatcher {
  private readonly folder: string;
  private readonly cwd: string;
  private readonly lock: Lock = new Lock();
  private readonly windows: OpenWindow[] = [];
  private found: Promise<ShadowGit | null> | null = null;
  private snapshotsSinceSizeCheck: number = SNAPSHOTS_BETWEEN_SIZE_CHECKS;
  private readonly maxObjectsBytes: number;

  constructor(folder: string, cwd: string, maxObjectsBytes: number = MAX_OBJECTS_BYTES) {
    this.folder = path.resolve(folder);
    this.cwd = cwd;
    this.maxObjectsBytes = maxObjectsBytes;
  }

  async open(owner: string): Promise<ShadowWindow | null> {
    const shadow = await this.locate();
    if (shadow === null) return null;
    return this.lock.run(async () => {
      await this.trim({ force: false });
      const window = { tree: await this.snapshot(shadow), owner };
      this.windows.push(window);
      return { close: () => this.close(shadow, window) };
    });
  }

  async settle(): Promise<void> {
    await this.lock.run(() => this.trim({ force: true }));
  }

  private close(shadow: ShadowGit, window: OpenWindow): Promise<ShellChange[]> {
    return this.lock.run(async () => {
      if (!this.windows.includes(window)) return [];
      try {
        return await this.changesOf(shadow, window);
      } finally {
        this.windows.splice(this.windows.indexOf(window), 1);
      }
    });
  }

  private async changesOf(shadow: ShadowGit, window: OpenWindow): Promise<ShellChange[]> {
    const tree = await this.snapshot(shadow);
    if (tree === window.tree) return [];
    const own = await this.diff(shadow, window.tree, tree);
    const ownersOldest = this.windows.find((open) => open.owner === window.owner) ?? window;
    const wide = ownersOldest === window ? own : await this.diff(shadow, ownersOldest.tree, tree);
    const ownFiles = new Set(own.map((changed) => changed.file));
    return await this.contents(
      shadow,
      wide.filter((changed) => ownFiles.has(changed.file)),
    );
  }

  private locate(): Promise<ShadowGit | null> {
    this.found ??= this.find().catch((error: unknown) => {
      this.found = null;
      throw error;
    });
    return this.found;
  }

  private async find(): Promise<ShadowGit | null> {
    const executable = gitExecutable();
    if (executable === null) return null;
    const plain = { executable, env: { ...process.env, ...UNTRANSLATED_MESSAGES } };
    const workTree = await workTreeAt(plain, this.cwd);
    return workTree === null ? null : await this.privateGit(plain, workTree);
  }

  private async privateGit(plain: GitProgram, workTree: WorkTree): Promise<ShadowGit> {
    const gitDir = path.join(this.folder, "git");
    if (!existsSync(path.join(gitDir, "HEAD"))) {
      mkdirSync(this.folder, { recursive: true });
      const args = ["init", "--bare", "-q", "--template=", slashed(gitDir)];
      await shadowGit(plain, { args, cwd: this.cwd });
    }
    const attributes = path.join(this.folder, "attributes");
    writeFileSync(attributes, "");
    const { top, commonDir, prefix } = workTree;
    return {
      executable: plain.executable,
      prefix,
      exclude: {
        source: path.join(commonDir, "info", "exclude"),
        target: path.join(gitDir, "info", "exclude"),
      },
      env: {
        ...plain.env,
        GIT_DIR: slashed(gitDir),
        GIT_WORK_TREE: slashed(top),
        GIT_INDEX_FILE: slashed(path.join(this.folder, "index")),
        GIT_OBJECT_DIRECTORY: slashed(path.join(this.folder, "objects")),
        GIT_ALTERNATE_OBJECT_DIRECTORIES: slashed(path.join(commonDir, "objects")),
        GIT_ATTR_SOURCE: EMPTY_TREE_SHA1,
        GIT_OPTIONAL_LOCKS: "0",
      },
      options: ["-c", "core.autocrlf=false", "-c", `core.attributesFile=${slashed(attributes)}`],
    };
  }

  private run(shadow: ShadowGit, args: string[], input?: string): Promise<Buffer> {
    return shadowGit(shadow, { args: [...shadow.options, ...args], cwd: this.cwd, input });
  }

  private async trim({ force }: { force: boolean }): Promise<void> {
    const isCheckDue = force || this.snapshotsSinceSizeCheck >= SNAPSHOTS_BETWEEN_SIZE_CHECKS;
    if (this.windows.length > 0 || !isCheckDue) return;
    this.snapshotsSinceSizeCheck = 0;
    const objects = path.join(this.folder, "objects");
    if ((await folderSize(objects)) <= this.maxObjectsBytes) return;
    await rm(objects, { recursive: true, force: true });
    await rm(path.join(this.folder, "index"), { force: true });
  }

  private async snapshot(shadow: ShadowGit): Promise<string> {
    mkdirSync(path.join(this.folder, "objects"), { recursive: true });
    const { source, target } = shadow.exclude;
    mkdirSync(path.dirname(target), { recursive: true });
    if (existsSync(source)) copyFileSync(source, target);
    else rmSync(target, { force: true });
    this.snapshotsSinceSizeCheck += 1;
    try {
      await this.run(shadow, ["add", "-A", "--ignore-errors", "--", "."]);
    } catch (error) {
      const isPartialAdd =
        error instanceof GitError && error.code === 1 && UNREADABLE_FILE_MESSAGE.test(error.stderr);
      if (!isPartialAdd) throw error;
    }
    return (await this.run(shadow, ["write-tree"])).toString("utf-8").trim();
  }

  private async diff(shadow: ShadowGit, base: string, tree: string): Promise<ChangedBlob[]> {
    const output = await this.run(shadow, ["diff-tree", "-r", "-z", "--no-renames", base, tree]);
    const parts = output.toString("utf-8").split("\0");
    const found: ChangedBlob[] = [];
    for (let i = 0; i + 1 < parts.length; i += 2) {
      const [oldMode, newMode, blob, newBlob] = parts[i].slice(1).split(" ");
      const isSpecial = [oldMode, newMode].some(
        (mode) => mode === GITLINK_MODE || mode === SYMLINK_MODE,
      );
      if (isSpecial || blob === newBlob) continue;
      const file = this.inside(shadow, parts[i + 1]);
      if (file !== null) found.push({ file, blob: oldMode === ABSENT_MODE ? null : blob });
    }
    return found;
  }

  private async contents(shadow: ShadowGit, found: ChangedBlob[]): Promise<ShellChange[]> {
    const ids = [...new Set(found.flatMap(({ blob }) => (blob === null ? [] : [blob])))];
    const blobs =
      ids.length === 0
        ? new Map<string, Buffer>()
        : parseBlobs(await this.run(shadow, ["cat-file", "--batch"], `${ids.join("\n")}\n`), ids);
    return found.map(({ file, blob }) => ({
      file,
      before: blob === null ? null : (blobs.get(blob) ?? null),
    }));
  }

  private inside(shadow: ShadowGit, file: string): string | null {
    if (shadow.prefix === ".") return file;
    return file.startsWith(`${shadow.prefix}/`) ? file.slice(shadow.prefix.length + 1) : null;
  }
}
