/**
 * Where luxebots keeps its own state: self-contained next to the install, never inside a project.
 *
 * <install>/.luxebots  = the folder holding `src/` (override: LUXEBOTS_HOME)
 *   claude/             Claude identity (CLAUDE_CONFIG_DIR), one login for every repo
 *   settings.json       /settings per-role model and effort
 *   session_costs.json  what each Claude session has cost so far (see ClaudeBrain)
 *   agents/<name>/      custom personas and departments (/agents copy <role>)
 *   projects/<slug>/    one repo's state: events.db (feature events, the UI log, the chats' changes),
 *                       sessions.json, repo.txt (whose folder it is), routines.json (src/reports/routines.ts),
 *                       bot.json (whether the repo bot is on and how far it has read, src/orchestrator/bot.ts);
 *                       memory/ the agents' memory of it (Claude Code's auto memory, `memoryDir`);
 *                       shots/<feature>/ QA's screenshots of the running app (src/repo/browser.ts);
 *                       canvas/ the figures the agents made, canvas.json their list (src/chat/canvas.ts);
 *                       analyses.json which chats are analysis tasks (src/chat/analyses.ts);
 *                       worktrees/ the git worktrees of features, optimise runs and tasks, copies.json (which
 *                       chat works in which copy, src/chat/copies.ts)
 *   inbox.json, inbox.db, inbox-mock/   the Outlook and Gmail inbox (see src/mail/inbox.ts)
 *   secrets.json        every key and token luxebots keeps, plain JSON mode 0600 (src/core/secrets.ts)
 *   pre-secrets/<time>/ the older files `core/secrets_migration.ts` changed, copied before it did (a rollback)
 *   users.json          company server (`luxebots serve`): who may use it, keys hashed
 *   users/<name>/projects/<slug>/   company server: one user's workspace, `cwd/` kept empty.
 *                       What is kept by the folder the agents work in (memory/, undo/) is found
 *                       by that `cwd` path, so it sits under projects/<slug of the cwd path>/
 *
 * The home holds the Claude login, secrets.json (the bot tokens, the API keys) and every chat's transcript, so
 * `sealHome` leaves it to its owner (mode 0700; on Windows an ACL that names the owner, SYSTEM and
 * Administrators). Without it a home inherits its parent's rights: outside the user's profile
 * that is usually every account of the machine.
 */
import { spawnSync } from "node:child_process";
import { chmodSync, mkdirSync, readdirSync, readFileSync, realpathSync, unlinkSync } from "node:fs";
import { userInfo } from "node:os";
import path from "node:path";
import {
  compareCodePoints,
  errorText,
  isFile,
  relativeTo,
  resolveReal,
  sha256Hex,
} from "../std/compat.ts";
import { isNoteName } from "./notes_journal.ts";

export function homeDir(): string {
  return process.env.LUXEBOTS_HOME || path.resolve(import.meta.dirname, "..", "..", ".luxebots");
}

/** Windows: the owner, SYSTEM and Administrators get full control of the home and what is inside it; nobody else. */
function sealWindows(dir: string): void {
  const { USERDOMAIN, USERNAME } = process.env;
  const owner = USERDOMAIN && USERNAME ? `${USERDOMAIN}\\${USERNAME}` : userInfo().username;
  const full = "(OI)(CI)F";
  const r = spawnSync(
    "icacls",
    [
      dir,
      "/inheritance:r",
      "/grant:r",
      `${owner}:${full}`,
      `*S-1-5-18:${full}`,
      `*S-1-5-32-544:${full}`,
    ],
    { encoding: "utf-8", windowsHide: true, timeout: 30_000 },
  );
  if (r.error) throw r.error;
  if (r.status !== 0) {
    throw new Error(`icacls exited with code ${r.status}: ${(r.stdout + r.stderr).trim()}`);
  }
}

/**
 * Makes the home if it is missing and leaves it reachable by its owner only. Never throws: null
 * when it worked, else one sentence on why the home stays readable by other accounts.
 */
export function sealHome(): string | null {
  const dir = homeDir();
  try {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    if (process.platform === "win32") sealWindows(dir);
    else chmodSync(dir, 0o700);
    return null;
  } catch (e) {
    const why = errorText(e).replace(/\s+/g, " ");
    return `the home ${dir} stays readable by other accounts on this machine: ${why}`;
  }
}

export function slugOf(text: string): string {
  return text.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-+|-+$/g, "");
}

/**
 * `dir`, unless it is another's. Two names can make one slug (`a_b` and `a-b`), and a state
 * folder says whose it is in its `repo.txt` (`buildProject` writes it): a name that finds
 * another's there gets the folder with a short hash of itself. No `repo.txt`: nobody's yet.
 */
function unclaimedDirFor(dir: string, ...names: string[]): string {
  let held: string;
  try {
    held = readFileSync(path.join(dir, "repo.txt"), "utf-8").trim();
  } catch {
    return dir;
  }
  const fold = (s: string) => (process.platform === "win32" ? s.toLowerCase() : s);
  if (names.some((n) => fold(n) === fold(held))) return dir;
  return `${dir}-${sha256Hex(names[0]).slice(0, 8)}`;
}

/**
 * Per-repo state folder, named after the resolved path (`D--Work-app`), like Claude does. A git
 * worktree luxebots made for the repo (`<folder>/worktrees/<name>`) is the repo's: the agents
 * working in it share its folder, their memory included.
 */
export function projectDir(repo: string): string {
  // the real on-disk spelling (case, links); a path that does not exist stays as given
  let real = path.resolve(repo);
  try {
    real = realpathSync.native(real);
  } catch {
    // a folder that is gone keeps its path as given
  }
  const all = path.join(homeDir(), "projects");
  const inside = relativeTo(resolveReal(all), resolveReal(real));
  const copy = inside === null ? null : /^([^/]+)\/worktrees\/[^/]+$/.exec(inside);
  if (copy) return path.join(all, copy[1]);
  // `repo.txt` holds `resolveReal(repo)`, which differs for a folder that is gone
  return unclaimedDirFor(path.join(homeDir(), "projects", slugOf(real)), real, resolveReal(repo));
}

/** Where `user`'s projects keep their state: a personal install's (user "") or a company server user's. */
export function projectsOf(user: string): string {
  return path.join(user === "" ? homeDir() : path.join(homeDir(), "users", user), "projects");
}

/** Company server: the state folder of `user`'s workspace `ws` (its `cwd/` stays empty). */
export function userProjectDir(user: string, ws: string): string {
  return unclaimedDirFor(path.join(projectsOf(user), slugOf(ws) || "web"), ws);
}

/**
 * Where the agents working in `repo` keep their memory (Claude Code's auto memory): the
 * notes they write about the project and the human, read at the start of every session.
 */
export function memoryDir(repo: string): string {
  return path.join(projectDir(repo), "memory");
}

/** The memory's files, `MEMORY.md` (the index Claude Code reads first) first. */
export function memoryFiles(repo: string): string[] {
  const dir = memoryDir(repo);
  let names: string[];
  try {
    names = readdirSync(dir).filter((n) => /\.md$/i.test(n));
  } catch {
    return [];
  }
  names.sort(
    (a, b) => Number(a !== "MEMORY.md") - Number(b !== "MEMORY.md") || compareCodePoints(a, b),
  );
  return names.map((n) => path.join(dir, n));
}

/** The memory file called `name`; null unless it is a plain `.md` name (no path). */
export function memoryFile(repo: string, name: string): string | null {
  return isNoteName(name) ? path.join(memoryDir(repo), name) : null;
}

/** Deletes the memory file called `name`: "bad" for a name that is not a plain `.md` one, "missing" when there is none. */
export function removeMemoryFile(repo: string, name: string): "bad" | "missing" | "deleted" {
  const file = memoryFile(repo, name);
  if (file === null) return "bad";
  if (!isFile(file)) return "missing";
  unlinkSync(file);
  return "deleted";
}
