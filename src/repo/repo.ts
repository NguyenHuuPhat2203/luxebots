import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, type Dirent, existsSync, readFileSync, statSync } from "node:fs";
import { readdir, stat } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { isFile, relativeTo, resolveReal, which } from "../std/files.ts";
import { compareCodePoints } from "../std/text.ts";
import { isSettled, setBounded, stampOf } from "./cache.ts";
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
const FILES_PER_HASH_OBJECT = 64;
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

const KEYS_A_READ_CAN_RUN: readonly RegExp[] = [
  /^gpg\.(.+\.)?(program|defaultkeycommand)$/,
  /^filter\./,
  /^lfs\.(extension|customtransfer)\./,
];
const KEYS_ONLY_A_REMOTE_CAN_RUN: readonly RegExp[] = [
  /^core\.(sshcommand|askpass|gitproxy|alternaterefscommand)$/,
  /^credential\.(.+\.)?helper$/,
  /^remote\..+\.uploadpack$/,
];
const KEYS_A_WRITE_CAN_RUN_OR_BE_REDIRECTED_BY: readonly RegExp[] = [
  ...KEYS_A_READ_CAN_RUN,
  ...KEYS_ONLY_A_REMOTE_CAN_RUN,
  /^include\.path$/,
  /^includeif\./,
  /^extensions\.worktreeconfig$/,
  /^core\.worktree$/,
  /^credential\./,
  /^gc\.recentobjectshook$/,
  /^https?\.(.+\.)?(proxy|sslverify|sslcainfo|sslcapath|sslcert|sslkey|extraheader|cookiefile|followredirects|curloptresolve)$/,
  /^remote\..+\.(receivepack|proxy|pushurl)$/,
  /^url\..+\.(insteadof|pushinsteadof)$/,
  /^merge\..+\.driver$/,
  /^lfs\./,
  /^submodule\..+\.update$/,
];
const LAZY_FETCH_KEY = /^(extensions\.partialclone|remote\..+\.(promisor|partialclonefilter))$/;
const STANDARD_LFS_FILTER: ReadonlyMap<string, string> = new Map([
  ["filter.lfs.clean", "git-lfs clean -- %f"],
  ["filter.lfs.smudge", "git-lfs smudge -- %f"],
  ["filter.lfs.process", "git-lfs filter-process"],
  ["filter.lfs.required", "true"],
]);
const CONDITIONAL_OR_INCLUDED_KEY = /^include(if)?\./;
const RUNS_NOTHING_FROM_CONFIG: ReadonlySet<string> = new Set([
  "branch",
  "cat-file",
  "config",
  "for-each-ref",
  "ls-files",
  "remote",
  "rev-list",
  "rev-parse",
  "show-ref",
  "symbolic-ref",
]);
const SUBMODULE_MODE = "160000 ";
const MAX_CONFIG_VERDICTS = 64;

interface GitFolders {
  readonly root: string;
  readonly commonDir: string;
  readonly gitDir: string;
  readonly isLinkedWorktree: boolean;
}

interface ConfigInspection {
  readonly isWrite: boolean;
  readonly read: Map<string, string>;
  isSettledSoFar: boolean;
}

interface ConfigVerdict {
  readonly read: ReadonlyMap<string, string>;
  readonly refusal: string | null;
}

interface ConfigEntry {
  readonly name: string;
  readonly key: string;
  readonly value: string;
  readonly isFromWorktreeFile: boolean;
}

const readVerdicts: Map<string, ConfigVerdict> = new Map();

function gitDirIn(folder: string): string | null {
  const dotGit = path.join(folder, ".git");
  const stats = statSync(dotGit, { throwIfNoEntry: false });
  if (stats === undefined) return null;
  if (stats.isDirectory()) return dotGit;
  const named = /^gitdir: (.+?)\r?$/m.exec(readFileSync(dotGit, "utf-8"))?.[1];
  return named === undefined ? null : path.resolve(folder, named);
}

function gitFoldersOf(folder: string): GitFolders | null {
  for (let root = path.resolve(folder); ; root = path.dirname(root)) {
    const gitDir = gitDirIn(root);
    if (gitDir !== null) {
      const common = path.join(gitDir, "commondir");
      const isLinkedWorktree = isFile(common);
      const commonDir = isLinkedWorktree
        ? path.resolve(gitDir, readFileSync(common, "utf-8").trim())
        : gitDir;
      return { root, commonDir, gitDir, isLinkedWorktree };
    }
    if (path.dirname(root) === root) return null;
  }
}

function fileState(file: string): { stamp: string; isSettledNow: boolean } {
  const stats = statSync(file, { throwIfNoEntry: false });
  if (stats === undefined) return { stamp: "", isSettledNow: true };
  if (stats.isDirectory()) return { stamp: "folder", isSettledNow: true };
  return { stamp: stampOf(stats), isSettledNow: isSettled(stats) };
}

function noteRead(inspection: ConfigInspection, file: string): void {
  const { stamp, isSettledNow } = fileState(file);
  inspection.read.set(file, stamp);
  inspection.isSettledSoFar &&= isSettledNow;
}

function noteConfigFiles(
  inspection: ConfigInspection,
  folder: string,
  { root, commonDir, gitDir }: GitFolders,
): void {
  for (let level = path.resolve(folder); ; level = path.dirname(level)) {
    noteRead(inspection, path.join(level, ".git"));
    if (level === root) break;
  }
  noteRead(inspection, path.join(gitDir, "commondir"));
  noteRead(inspection, path.join(commonDir, "config"));
  noteRead(inspection, path.join(gitDir, "config.worktree"));
}

async function configEntries(
  source: readonly string[],
  folder: string,
): Promise<ConfigEntry[] | null> {
  const listed = await gitOutput(["config", ...source, "--includes", "--null", "--list"], folder);
  if (listed === null) return null;
  const isFromWorktreeFile = source[0] === "--file";
  return splitNul(listed).map((entry) => {
    const [name, ...value] = entry.split("\n");
    return { name, key: name.toLowerCase(), value: value.join("\n"), isFromWorktreeFile };
  });
}

async function repoConfigEntries(
  folder: string,
  folders: GitFolders | null,
): Promise<ConfigEntry[] | null> {
  const local = await configEntries(["--local"], folder);
  const worktreeFile = folders === null ? null : path.join(folders.gitDir, "config.worktree");
  if (local === null || worktreeFile === null || !isFile(worktreeFile)) return local;
  const own = await configEntries(["--file", worktreeFile], folder);
  return own === null ? null : [...local, ...own];
}

function movesTheWorkTree(entry: ConfigEntry, folders: GitFolders | null): boolean {
  if (entry.key !== "core.worktree") return false;
  if (folders === null) return true;
  if (folders.isLinkedWorktree && !entry.isFromWorktreeFile) return false;
  const named = path.resolve(resolveReal(folders.gitDir), entry.value);
  return relativeTo(resolveReal(folders.root), resolveReal(named)) !== ".";
}

function riskyNames(
  entries: readonly ConfigEntry[],
  folders: GitFolders | null,
  isWrite: boolean,
): string[] {
  const reachesARemoteByItself = entries.some(({ key }) => LAZY_FETCH_KEY.test(key));
  let patterns = KEYS_A_READ_CAN_RUN;
  if (isWrite) patterns = KEYS_A_WRITE_CAN_RUN_OR_BE_REDIRECTED_BY;
  else if (reachesARemoteByItself) patterns = [...patterns, ...KEYS_ONLY_A_REMOTE_CAN_RUN];
  const risky = entries.filter((entry) => {
    if (movesTheWorkTree(entry, folders)) return true;
    if (!isWrite && STANDARD_LFS_FILTER.get(entry.key) === entry.value) return false;
    return patterns.some((pattern) => pattern.test(entry.key));
  });
  return [...new Set(risky.map(({ name }) => name))];
}

async function refusalForFolder(
  folder: string,
  inspection: ConfigInspection,
): Promise<string | null> {
  const folders = gitFoldersOf(folder);
  if (folders !== null) noteConfigFiles(inspection, folder, folders);
  const entries = await repoConfigEntries(folder, folders);
  if (entries === null) {
    return folders === null ? null : `cannot read the repo's git config in ${folder}`;
  }
  if (entries.some(({ key }) => CONDITIONAL_OR_INCLUDED_KEY.test(key))) {
    inspection.isSettledSoFar = false;
  }
  const risky = riskyNames(entries, folders, inspection.isWrite);
  if (risky.length > 0) {
    return `the repo's own git config (.git/config) sets ${risky.join(", ")}: git would run a program, work in another folder or send a request elsewhere for it, so luxebots runs no git here. Move it to your global git config, or remove it`;
  }
  return folders === null ? null : refusalForSubmodules(folders, inspection);
}

async function refusalForSubmodules(
  { root, gitDir }: GitFolders,
  inspection: ConfigInspection,
): Promise<string | null> {
  noteRead(inspection, path.join(gitDir, "index"));
  const staged = await gitOutput(["ls-files", "-s", "-z"], root);
  if (staged === null) return `cannot read the repo's submodules in ${root}`;
  for (const entry of splitNul(staged)) {
    if (!entry.startsWith(SUBMODULE_MODE)) continue;
    const submodule = path.join(root, entry.slice(entry.indexOf("\t") + 1));
    noteRead(inspection, path.join(submodule, ".git"));
    if (!existsSync(path.join(submodule, ".git"))) continue;
    const nested: ConfigInspection = { ...inspection, isWrite: false };
    const refusal = await refusalForFolder(submodule, nested);
    inspection.isSettledSoFar &&= nested.isSettledSoFar;
    if (refusal !== null) return refusal;
  }
  return null;
}

export function writeConfigRefusal(folder: string): Promise<string | null> {
  return refusalForFolder(folder, { isWrite: true, read: new Map(), isSettledSoFar: true });
}

export async function repoConfigRefusal(folder: string): Promise<string | null> {
  const key = path.resolve(folder);
  const known = readVerdicts.get(key);
  if (known && [...known.read].every(([file, stamp]) => fileState(file).stamp === stamp)) {
    return known.refusal;
  }
  const inspection: ConfigInspection = { isWrite: false, read: new Map(), isSettledSoFar: true };
  const refusal = await refusalForFolder(key, inspection);
  if (inspection.isSettledSoFar && inspection.read.size > 0) {
    const value = { read: inspection.read, refusal };
    setBounded(readVerdicts, { key, value }, MAX_CONFIG_VERDICTS);
  }
  return refusal;
}

export function configRefusalFor(command: string, folder: string): Promise<string | null> | null {
  return RUNS_NOTHING_FROM_CONFIG.has(command) ? null : repoConfigRefusal(folder);
}

export async function gitRead(args: readonly string[], cwd: string): Promise<GitResult> {
  const executable = gitExecutable();
  if (executable === null) return { why: "(git is not installed)" };
  const command = args.find((argument) => !argument.startsWith("-")) ?? "";
  const refusal = await configRefusalFor(command, cwd);
  if (refusal !== null) return { why: `(git: ${refusal})` };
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

function indexedBlobs(index: Buffer): Map<string, string> {
  return new Map(
    splitNul(index).map((entry) => {
      const tab = entry.indexOf("\t");
      return [entry.slice(tab + 1), entry.slice(0, tab).split(" ")[1]];
    }),
  );
}

export async function workingTreeId(repo: string): Promise<string | null> {
  const [index, changed, untracked] = await Promise.all([
    gitOutput(["ls-files", "-s", "-z"], repo),
    gitOutput(["diff", "--name-only", "-z", "--relative", "--no-renames", "--no-ext-diff"], repo),
    gitOutput(["ls-files", "-z", "--others", "--exclude-standard"], repo),
  ]);
  if (index === null || changed === null || untracked === null) return null;
  const blobs = indexedBlobs(index);
  const toHash: string[] = [];
  for (const name of [...splitNul(changed), ...splitNul(untracked)]) {
    const stats = statSync(path.join(repo, name), { throwIfNoEntry: false });
    if (stats === undefined) blobs.delete(name);
    else if (stats.isFile()) toHash.push(name);
  }
  for (let start = 0; start < toHash.length; start += FILES_PER_HASH_OBJECT) {
    const batch = toHash.slice(start, start + FILES_PER_HASH_OBJECT);
    const hashed = await gitOutput(["hash-object", "--", ...batch], repo);
    if (hashed === null) return null;
    const ids = hashed.toString("utf-8").split("\n");
    for (const [position, name] of batch.entries()) blobs.set(name, ids[position]);
  }
  const entries = [...blobs].map(([name, id]) => `${name}${NUL}${id}`).sort(compareCodePoints);
  return createHash("sha256").update(entries.join(NUL)).digest("hex");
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
