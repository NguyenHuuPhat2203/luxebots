import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, type Dirent } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { isFile, which } from "../std/files.ts";
import { compareCodePoints } from "../std/text.ts";
import { setBounded } from "./cache.ts";
import {
  endingIn,
  NOTEBOOK_EXTENSIONS,
  TABLE_EXTENSIONS,
  UNREADABLE_DATA_EXTENSIONS,
} from "./file_kinds.ts";

const execFileAsync: typeof execFile.__promisify__ = promisify(execFile);

const SKIPPED_DIRS: ReadonlySet<string> = new Set([
  ".git",
  ".luxebots",
  ".venv",
  "venv",
  "node_modules",
  "__pycache__",
  ".mypy_cache",
  ".pytest_cache",
  ".ruff_cache",
  "dist",
  "build",
  ".next",
  "target",
  ".idea",
  ".vs",
]);
const INSTALLED_PACKAGES_DIR = "site-packages";
const MAX_WALKED_FILES = 20_000;
const MAX_MAP_LINES = 150;
const TABLE_AND_NOTEBOOK_EXTENSIONS: readonly string[] = [
  ...TABLE_EXTENSIONS,
  ...NOTEBOOK_EXTENSIONS,
];
const DOCUMENT_AND_PICTURE_EXTENSIONS: readonly string[] = [
  "pdf",
  "png",
  "jpg",
  "jpeg",
  "gif",
  "webp",
  "svg",
];
const MAX_IGNORED_DATA_FILES = 500;
const RAW_DATA_EXTENSIONS: readonly string[] = [...TABLE_EXTENSIONS, ...UNREADABLE_DATA_EXTENSIONS];
export const DATA_FILE_NAME: RegExp = endingIn(RAW_DATA_EXTENSIONS);
const EXCEL_LOCK_PREFIX = "~$";
const MAX_SEARCH_HITS = 30;
const SEARCH_LISTING_KEPT_MS = 2000;
const MAX_SEARCH_LISTINGS = 16;
const FILES_HASHED_AT_ONCE = 16;
const GIT_READ_TIMEOUT_MS = 30_000;
const MAX_GIT_OUTPUT_BYTES: number = 1 << 30;
const MAX_GIT_ERROR_CHARS = 200;
const NUL = "\0";

const NO_HOOKS_PATH: string = process.platform === "win32" ? "NUL" : "/dev/null";
const UNQUOTED_PATHS = "core.quotepath=false";
export const SAFE_GIT_FLAGS: readonly string[] = [
  "-c",
  "protocol.ext.allow=never",
  "-c",
  "core.fsmonitor=false",
  "-c",
  `core.hooksPath=${NO_HOOKS_PATH}`,
  "-c",
  UNQUOTED_PATHS,
];

let foundGit: string | null = null;

export function gitExecutable(): string | null {
  if (foundGit === null || !isFile(foundGit)) foundGit = which("git");
  return foundGit;
}

type GitResult = { out: Buffer } | { why: string };

function gitFailure(error: unknown): string {
  const failure = error as {
    code?: unknown;
    killed?: boolean;
    stderr?: Buffer | string;
    message: string;
  };
  if (typeof failure.code !== "number" || failure.killed) {
    return `(git did not run: ${failure.message})`;
  }
  return `(git: ${String(failure.stderr ?? "")
    .trim()
    .slice(0, MAX_GIT_ERROR_CHARS)})`;
}

export async function gitRead(args: readonly string[], cwd: string): Promise<GitResult> {
  const executable = gitExecutable();
  if (executable === null) return { why: "(git is not installed)" };
  try {
    const { stdout } = await execFileAsync(executable, [...SAFE_GIT_FLAGS, "-C", cwd, ...args], {
      encoding: "buffer",
      timeout: GIT_READ_TIMEOUT_MS,
      windowsHide: true,
      maxBuffer: MAX_GIT_OUTPUT_BYTES,
    });
    return { out: stdout };
  } catch (error) {
    return { why: gitFailure(error) };
  }
}

export async function gitOutput(args: readonly string[], cwd: string): Promise<Buffer | null> {
  const result = await gitRead(args, cwd);
  return "out" in result ? result.out : null;
}

const BAD_REF_CHARS = /(?![\u0080-\u009f])\p{Cc}|[ ~^:?*[\\]|\.\.|@\{|\/\//u;

export function isSafeRemote(name: string): boolean {
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(name) && !name.includes("..");
}

export function isSafeRef(name: string): boolean {
  return !(
    name === "" ||
    /^[-./]/.test(name) ||
    /[./]$|\.lock$/.test(name) ||
    BAD_REF_CHARS.test(name)
  );
}

function splitNul(output: Buffer): string[] {
  return output
    .toString("utf-8")
    .split(NUL)
    .filter((part) => part !== "");
}

async function fileDigest(file: string): Promise<Buffer | string> {
  const hash = createHash("sha256");
  try {
    for await (const chunk of createReadStream(file)) hash.update(chunk as Buffer);
  } catch {
    return "unreadable";
  }
  return hash.digest();
}

export async function fingerprint(repo: string): Promise<string | null> {
  const [head, index, changes, untracked] = await Promise.all([
    gitOutput(["rev-parse", "--verify", "-q", "HEAD"], repo),
    gitOutput(["ls-files", "-s", "-z"], repo),
    gitOutput(["diff", "--binary", "--no-color", "--no-ext-diff", "--no-textconv"], repo),
    gitOutput(["ls-files", "-z", "--others", "--exclude-standard"], repo),
  ]);
  if (index === null || changes === null || untracked === null) return null;
  const hash = createHash("sha256");
  const commit = head !== null && head.length > 0 ? head : "no commit";
  for (const part of [commit, index, changes]) hash.update(part).update(NUL);
  const names = splitNul(untracked).sort(compareCodePoints);
  for (let start = 0; start < names.length; start += FILES_HASHED_AT_ONCE) {
    const batch = names.slice(start, start + FILES_HASHED_AT_ONCE);
    const digests = await Promise.all(batch.map((name) => fileDigest(path.join(repo, name))));
    for (const [position, name] of batch.entries()) {
      hash.update(name).update(NUL).update(digests[position]);
    }
  }
  return hash.digest("hex");
}

async function gitFiles(repo: string): Promise<string[] | null> {
  const [listed, deletedButIndexed] = await Promise.all([
    gitOutput(["ls-files", "-z", "--cached", "--others", "--exclude-standard"], repo),
    gitOutput(["ls-files", "-z", "--deleted"], repo),
  ]);
  if (listed === null) return null;
  const deleted = new Set(splitNul(deletedButIndexed ?? Buffer.alloc(0)));
  return splitNul(listed)
    .filter((file) => !deleted.has(file))
    .sort(compareCodePoints);
}

async function isLinkToFolder(link: string): Promise<boolean> {
  try {
    return (await stat(link)).isDirectory();
  } catch {
    return false;
  }
}

interface FolderEntries {
  folders: string[];
  files: string[];
}

async function folderEntries(folder: string): Promise<FolderEntries | null> {
  let entries: Dirent[];
  try {
    entries = await readdir(folder, { withFileTypes: true });
  } catch {
    return null;
  }
  const found: FolderEntries = { folders: [], files: [] };
  for (const entry of entries) {
    if (entry.isSymbolicLink()) {
      if (!(await isLinkToFolder(path.join(folder, entry.name)))) found.files.push(entry.name);
    } else {
      (entry.isDirectory() ? found.folders : found.files).push(entry.name);
    }
  }
  return found;
}

async function walkedFiles(root: string): Promise<string[]> {
  const found: string[] = [];
  const walk = async (folder: string, relative: string): Promise<boolean> => {
    const entries = await folderEntries(folder);
    if (entries === null) return true;
    const under = (name: string): string => (relative === "" ? name : `${relative}/${name}`);
    for (const name of entries.files.sort(compareCodePoints)) found.push(under(name));
    if (found.length >= MAX_WALKED_FILES) return false;
    const walked = entries.folders.filter((name) => !SKIPPED_DIRS.has(name));
    for (const name of walked.sort(compareCodePoints)) {
      if (!(await walk(path.join(folder, name), under(name)))) return false;
    }
    return true;
  };
  await walk(root, "");
  return found;
}

export async function listRepoFiles(repo: string): Promise<string[]> {
  return (await gitFiles(repo)) ?? (await walkedFiles(repo));
}

function isDependencyFile(file: string): boolean {
  return file.split("/").some((part) => SKIPPED_DIRS.has(part) || part === INSTALLED_PACKAGES_DIR);
}

function isTableOrNotebook(file: string): boolean {
  const extension = file.slice(file.lastIndexOf(".") + 1).toLowerCase();
  return TABLE_AND_NOTEBOOK_EXTENSIONS.includes(extension);
}

function anyCaseSpecs(extensions: readonly string[]): string[] {
  return extensions.map((extension) => `:(icase)*.${extension}`);
}

export async function ignoredData(repo: string): Promise<string[]> {
  const specs = anyCaseSpecs([
    ...TABLE_AND_NOTEBOOK_EXTENSIONS,
    ...DOCUMENT_AND_PICTURE_EXTENSIONS,
  ]);
  const found = await gitOutput(
    ["ls-files", "-z", "--others", "--ignored", "--exclude-standard", "--", ...specs],
    repo,
  );
  const own = splitNul(found ?? Buffer.alloc(0)).filter((file) => !isDependencyFile(file));
  return [
    ...own.filter(isTableOrNotebook),
    ...own.filter((file) => !isTableOrNotebook(file)),
  ].slice(0, MAX_IGNORED_DATA_FILES);
}

function isDataFile(file: string): boolean {
  const name = file.slice(file.lastIndexOf("/") + 1);
  return (
    DATA_FILE_NAME.test(file) && !name.startsWith(EXCEL_LOCK_PREFIX) && !isDependencyFile(file)
  );
}

export async function dataFiles(repo: string): Promise<string[]> {
  const specs = anyCaseSpecs(RAW_DATA_EXTENSIONS);
  const listed = await gitOutput(["ls-files", "-z", "--cached", "--others", "--", ...specs], repo);
  return (listed === null ? await listRepoFiles(repo) : splitNul(listed)).filter(isDataFile);
}

interface SearchListing {
  query: string;
  readonly listedAtMs: number;
  readonly files: Promise<string[] | null>;
}

const searchListings = new Map<string, SearchListing>();

export function forgetFileList(repo: string): void {
  searchListings.delete(path.resolve(repo));
}

function filesForSearch(repo: string, query: string): Promise<string[] | null> {
  const key = path.resolve(repo);
  const kept = searchListings.get(key);
  const nowMs = performance.now();
  const isNarrowing = kept !== undefined && kept.query !== "" && query.startsWith(kept.query);
  if (kept !== undefined && isNarrowing && nowMs - kept.listedAtMs < SEARCH_LISTING_KEPT_MS) {
    kept.query = query;
    return kept.files;
  }
  const listing: SearchListing = { query, listedAtMs: nowMs, files: gitFiles(repo) };
  setBounded(searchListings, { key, value: listing }, MAX_SEARCH_LISTINGS);
  return listing.files;
}

function hasLettersInOrder(text: string, letters: readonly string[]): boolean {
  let matched = 0;
  for (const letter of text) {
    if (letter === letters[matched]) matched += 1;
    if (matched === letters.length) return true;
  }
  return letters.length === 0;
}

export async function searchFiles(repo: string, query: string): Promise<string[]> {
  const wanted = query.toLowerCase();
  const listed = await filesForSearch(repo, wanted);
  if (listed === null) return [];
  const letters = [...wanted];
  const nameHits: string[] = [];
  const pathHits: string[] = [];
  for (const file of listed) {
    const lowered = file.toLowerCase();
    if (!hasLettersInOrder(lowered, letters)) continue;
    const isNameHit = lowered.slice(lowered.lastIndexOf("/") + 1).includes(wanted);
    (isNameHit ? nameHits : pathHits).push(file);
  }
  return [...nameHits, ...pathHits].slice(0, MAX_SEARCH_HITS);
}

interface FolderIndex {
  readonly fileCounts: Map<string, number>;
  readonly children: Map<string, Set<string>>;
}

const ROOT = ".";

function indexFolders(fileList: readonly string[]): FolderIndex {
  const index: FolderIndex = { fileCounts: new Map(), children: new Map() };
  for (const file of fileList) {
    const parts = file.split("/");
    const pathAndParents = parts.map((_, up) => parts.slice(0, parts.length - up).join("/"));
    pathAndParents.push(ROOT);
    for (let level = 1; level < pathAndParents.length; level++) {
      const parent = pathAndParents[level];
      index.fileCounts.set(parent, (index.fileCounts.get(parent) ?? 0) + 1);
      const siblings = index.children.get(parent) ?? new Set<string>();
      siblings.add(pathAndParents[level - 1]);
      index.children.set(parent, siblings);
    }
  }
  return index;
}

function shownDepth(index: FolderIndex, maxLines: number): number {
  const entriesAtDepth = new Map<number, number>();
  for (const siblings of index.children.values()) {
    for (const entry of siblings) {
      const depth = entry.split("/").length;
      entriesAtDepth.set(depth, (entriesAtDepth.get(depth) ?? 0) + 1);
    }
  }
  const maxDepth = Math.max(...entriesAtDepth.keys());
  let depth = 1;
  let shown = entriesAtDepth.get(depth) ?? 0;
  while (depth < maxDepth) {
    shown += entriesAtDepth.get(depth + 1) ?? 0;
    if (shown > maxLines) break;
    depth += 1;
  }
  return depth;
}

function baseName(entry: string): string {
  return entry.slice(entry.lastIndexOf("/") + 1);
}

function fileCountLabel(count: number): string {
  return ` (${count} file${count !== 1 ? "s" : ""})`;
}

function treeLines(index: FolderIndex, maxDepth: number): string[] {
  const lines: string[] = [];
  const isFolder = (entry: string): boolean => index.children.has(entry);
  const walk = (folder: string, level: number): void => {
    const entries = [...(index.children.get(folder) ?? [])].sort(
      (first, second) =>
        Number(!isFolder(first)) - Number(!isFolder(second)) ||
        compareCodePoints(baseName(first), baseName(second)),
    );
    const indent = "  ".repeat(level - 1);
    for (const entry of entries) {
      if (!isFolder(entry)) {
        lines.push(`${indent}${baseName(entry)}`);
        continue;
      }
      const summary = level >= maxDepth ? fileCountLabel(index.fileCounts.get(entry) ?? 0) : "";
      lines.push(`${indent}${baseName(entry)}/${summary}`);
      if (level < maxDepth) walk(entry, level + 1);
    }
  };
  walk(ROOT, 1);
  return lines;
}

export function fileTreeText(fileList: string[], maxLines: number = MAX_MAP_LINES): string {
  if (fileList.length === 0) return "(no files)";
  const index = indexFolders(fileList);
  const lines = treeLines(index, shownDepth(index, maxLines));
  if (lines.length <= maxLines) return lines.join("\n");
  return [...lines.slice(0, maxLines), `… ${lines.length - maxLines} more lines`].join("\n");
}

export async function repoMap(repo: string): Promise<string> {
  return fileTreeText(await listRepoFiles(repo));
}
