import { spawnSync } from "node:child_process";
import {
  chmodSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { userInfo } from "node:os";
import path from "node:path";
import { errorText } from "../std/errors.ts";
import { isFile, relativeTo, resolveReal, sha256Hex } from "../std/files.ts";
import { windowsProgram } from "../std/proc.ts";
import { compareCodePoints } from "../std/text.ts";
import { isNoteName } from "./notes_journal.ts";

const SYSTEM_SID = "*S-1-5-18";
const ADMINISTRATORS_SID = "*S-1-5-32-544";
const INHERITED_FULL_CONTROL = "(OI)(CI)F";
const ICACLS_TIMEOUT_MS = 30_000;
const SEALED_ENTRIES = 3;
const ACCESS_ENTRY = /:\((?:I\))?/g;
const INHERITED_ENTRY = ":(I)";
const OWNER_ONLY_MODE = 0o700;
const REPO_CLAIM_FILE = "repo.txt";
const MEMORY_INDEX_FILE = "MEMORY.md";
const DIR_SUFFIX_HASH_CHARS = 8;

export function homeDir(): string {
  return process.env.LUXEBOTS_HOME || path.resolve(import.meta.dirname, "..", "..", ".luxebots");
}

function icaclsOutput(parameters: readonly string[]): string {
  const icacls = spawnSync(windowsProgram("System32\\icacls.exe"), parameters, {
    encoding: "utf-8",
    windowsHide: true,
    timeout: ICACLS_TIMEOUT_MS,
  });
  if (icacls.error) {
    throw icacls.error;
  }
  if (icacls.status !== 0) {
    const output: string = (icacls.stdout + icacls.stderr).trim();
    throw new Error(`icacls exited with code ${icacls.status}: ${output}`);
  }
  return icacls.stdout;
}

function isSealedOnWindows(dir: string): boolean {
  const rights: string = icaclsOutput([dir]).slice(dir.length);
  const entries: number = rights.match(ACCESS_ENTRY)?.length ?? 0;
  return entries === SEALED_ENTRIES && !rights.includes(INHERITED_ENTRY);
}

function sealWindows(dir: string): void {
  if (isSealedOnWindows(dir)) return;
  const { USERDOMAIN, USERNAME } = process.env;
  const owner: string = USERDOMAIN && USERNAME ? `${USERDOMAIN}\\${USERNAME}` : userInfo().username;
  const grants: string[] = [owner, SYSTEM_SID, ADMINISTRATORS_SID].map(
    (account) => `${account}:${INHERITED_FULL_CONTROL}`,
  );
  icaclsOutput([dir, "/inheritance:r", "/grant:r", ...grants]);
}

export function sealFolder(dir: string): string | null {
  try {
    mkdirSync(dir, { recursive: true, mode: OWNER_ONLY_MODE });
    if (process.platform === "win32") {
      sealWindows(dir);
    } else {
      chmodSync(dir, OWNER_ONLY_MODE);
    }
    return null;
  } catch (error) {
    return errorText(error).replace(/\s+/g, " ");
  }
}

export function sealHome(): string | null {
  const dir: string = homeDir();
  const reason: string | null = sealFolder(dir);
  return reason === null
    ? null
    : `the home ${dir} stays readable by other accounts on this machine: ${reason}`;
}

export function slugOf(text: string): string {
  return text.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

function claimantOf(dir: string): string | null {
  try {
    return readFileSync(path.join(dir, REPO_CLAIM_FILE), "utf-8").trim();
  } catch {
    return null;
  }
}

function comparableName(name: string): string {
  return process.platform === "win32" ? name.toLowerCase() : name;
}

function unclaimedDirFor(dir: string, name: string, ...aliases: string[]): string {
  const claimant: string | null = claimantOf(dir);
  const isOurs: boolean =
    claimant === null ||
    [name, ...aliases].some((own) => comparableName(own) === comparableName(claimant));
  return isOurs ? dir : `${dir}-${sha256Hex(name).slice(0, DIR_SUFFIX_HASH_CHARS)}`;
}

function claimFor(dir: string, repo: string): void {
  if (claimantOf(dir) !== null) return;
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, REPO_CLAIM_FILE), repo, "utf-8");
}

function onDiskSpellingOf(folder: string): string {
  const resolved: string = path.resolve(folder);
  try {
    return realpathSync.native(resolved);
  } catch {
    return resolved;
  }
}

export function projectDir(repo: string): string {
  const real: string = onDiskSpellingOf(repo);
  const projects: string = path.join(homeDir(), "projects");
  const inside: string | null = relativeTo(resolveReal(projects), resolveReal(real));
  const owningProject: string | undefined =
    inside === null ? undefined : /^([^/]+)\/worktrees\/[^/]+$/.exec(inside)?.[1];
  if (owningProject !== undefined) {
    return path.join(projects, owningProject);
  }
  const dir: string = unclaimedDirFor(path.join(projects, slugOf(real)), real, resolveReal(repo));
  if (relativeTo(resolveReal(path.join(homeDir(), "users")), resolveReal(real)) !== null) {
    claimFor(dir, real);
  }
  return dir;
}

export function projectsOf(user: string): string {
  return path.join(user === "" ? homeDir() : path.join(homeDir(), "users", user), "projects");
}

export function userProjectDir(user: string, workspace: string): string {
  return unclaimedDirFor(path.join(projectsOf(user), slugOf(workspace) || "web"), workspace);
}

export function memoryDir(repo: string): string {
  return path.join(projectDir(repo), "memory");
}

function noteNamesIn(dir: string): string[] {
  try {
    return readdirSync(dir).filter((name) => /\.md$/i.test(name));
  } catch {
    return [];
  }
}

export function memoryFiles(repo: string): string[] {
  const dir: string = memoryDir(repo);
  return noteNamesIn(dir)
    .sort(
      (first, second) =>
        Number(first !== MEMORY_INDEX_FILE) - Number(second !== MEMORY_INDEX_FILE) ||
        compareCodePoints(first, second),
    )
    .map((name) => path.join(dir, name));
}

export function memoryFile(repo: string, name: string): string | null {
  return isNoteName(name) ? path.join(memoryDir(repo), name) : null;
}

export function removeMemoryFile(repo: string, name: string): "bad" | "missing" | "deleted" {
  const file: string | null = memoryFile(repo, name);
  if (file === null) {
    return "bad";
  }
  if (!isFile(file)) {
    return "missing";
  }
  unlinkSync(file);
  return "deleted";
}
