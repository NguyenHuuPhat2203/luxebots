/**
 * The git worktree a feature works in, from its creation inside a sandbox folder to the commit
 * and push that ships it (and the local ones: of an optimise run, which is never pushed, and of a
 * chat's task, whose work is brought back into the repo's folder), with the
 * user's own git: their global and system config, their credentials. The repo's own config is
 * not trusted (`assertRepoConfigSafe`): a setting there that makes git run a program or send a
 * request elsewhere stops every git call of luxebots, since anything that can write to the repo,
 * an agent too, could have put it there. The host's token travels in the environment only,
 * never in argv or `.git/config`; every git call turns off hooks, fsmonitor and the `ext::`
 * transport, and never waits for a password.
 */
import {
  copyFileSync,
  existsSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { PROVIDERS, type PushAuth, scrubToken } from "../integrations/git_host.ts";
import { isAbort } from "../std/aio.ts";
import { errorText, isDir, isFile, relativeTo, resolveReal, which } from "../std/compat.ts";
import { runToEnd } from "../std/proc.ts";
import { git, safeRef, safeRemote } from "./repo.ts";

const MAX_BRANCH_LEN = 48;
const MANAGED_BRANCH = /^luxebots\/[a-z0-9][a-z0-9-]*$/;
/** An optimise run's branch (`autoresearch/<id>`): local, never pushed. */
const RESEARCH_BRANCH = /^autoresearch\/[a-z0-9][a-z0-9-]*$/;
const NO_HOOKS = process.platform === "win32" ? "NUL" : "/dev/null";
const SAFE_GIT_FLAGS = [
  "-c",
  "protocol.ext.allow=never",
  "-c",
  "core.fsmonitor=false",
  "-c",
  `core.hooksPath=${NO_HOOKS}`,
  "-c",
  "core.quotepath=false", // a file's name as it is, in what git says too
] as const;
const GIT_ENV = {
  GIT_TERMINAL_PROMPT: "0",
  // Git Credential Manager: never a window asking for a password
  GCM_INTERACTIVE: "never",
  GIT_ALLOW_PROTOCOL: "https:ssh:file",
} as const;
/**
 * The keys of a repo's own git config that make git run a program, read another file or send a
 * request (and the token) elsewhere. Hooks and fsmonitor are turned off by flags instead, so a
 * repo's `core.hooksPath` (husky) does not stop it.
 */
const RISKY_KEYS: readonly RegExp[] = [
  /^core\.(sshcommand|askpass|gitproxy|worktree|alternaterefscommand)$/,
  /^credential\./,
  /^gpg\.(.+\.)?program$/,
  /^https?\.(.+\.)?(proxy|sslverify|sslcainfo|sslcapath|sslcert|sslkey|extraheader|cookiefile)$/,
  /^remote\..+\.(uploadpack|receivepack|proxy|pushurl)$/,
  /^url\..+\.(insteadof|pushinsteadof)$/,
  /^filter\./,
  /^merge\..+\.driver$/,
  /^lfs\./,
  /^include\.path$/,
  /^includeif\./,
  /^submodule\..+\.update$/,
  /^extensions\.worktreeconfig$/,
];
const TRANSIENT_GIT =
  /Could not resolve host|Connection timed out|Connection refused|Failed to connect|The requested URL returned error: 5|RPC failed|timed out|Temporary failure in name resolution|Recv failure|SSL_ERROR_SYSCALL|Remote end hung up/i;

/** A failure while creating, committing, or pushing a feature worktree. */
export class WorktreeError extends Error {
  override name = "WorktreeError";
  readonly transient: boolean = false;
  /** all git printed, when it was git that failed (the message has its end) */
  output = "";
}

/** The remote did not answer, or git timed out: another try may pass. */
export class RemoteUnreachableError extends WorktreeError {
  override name = "Unreachable";
  override readonly transient = true;
}

function slugify(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}+/gu, "") // letters keep their base: `ậ` is `a`
    .toLowerCase()
    .replaceAll("đ", "d")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * Build a sanitized feature branch name: `luxebots/<fid>-<run4>` or `luxebots/<fid>-<run4>-<slug>`,
 * capped at 48 characters with `[a-z0-9-]` only after `luxebots/`.
 */
export function makeBranchName(featureId: string, runTag: string, title?: string): string {
  const fid = slugify(featureId) || "feature";
  const tag =
    runTag
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "")
      .slice(0, 8) || "0000";
  const prefix = `luxebots/${fid}-${tag}`;
  const slug = title ? slugify(title) : "";
  const full = slug ? `${prefix}-${slug}` : prefix;
  return full.slice(0, MAX_BRANCH_LEN).replace(/-+$/, "");
}

function assertManagedBranch(branch: string, kind: RegExp = MANAGED_BRANCH): void {
  if (!kind.test(branch) || branch.length > MAX_BRANCH_LEN) {
    throw new WorktreeError(`refusing unmanaged git branch: ${branch}`);
  }
}

function assertSafeRemote(remote: string): void {
  if (!safeRemote(remote)) throw new WorktreeError(`refusing unsafe git remote name: ${remote}`);
}

function assertSafeRefName(ref: string, label: string): void {
  if (!safeRef(ref)) throw new WorktreeError(`refusing unsafe git ${label}: ${ref}`);
}

export function assertSafeRemoteUrl(url: string): void {
  const trimmed = url.trim();
  if (!trimmed || trimmed.startsWith("-") || /^ext::/i.test(trimmed)) {
    throw new WorktreeError("refusing unsafe git remote URL");
  }
}

/**
 * Verify `dir` is strictly a direct, non-symlink child inside `worktreesRoot` (and does not
 * overlap `repo`), confining all `mkdir`, `rm`, and `git worktree` mutations.
 */
function assertConfinedWorktreeDir(worktreesRoot: string, dir: string, repo?: string): void {
  if (!worktreesRoot || !dir) {
    throw new WorktreeError("worktree directory and sandbox root are required");
  }
  if (lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new WorktreeError(`refusing symlinked worktree path: ${dir}`);
  }
  const realRoot = resolveReal(worktreesRoot);
  const realDir = resolveReal(dir);
  const rel = relativeTo(realRoot, realDir);
  if (rel === null || rel === "." || rel.includes("/")) {
    throw new WorktreeError(`refusing worktree path outside sandbox root: ${dir}`);
  }
  if (repo) {
    const realRepo = resolveReal(repo);
    if (relativeTo(realRepo, realDir) !== null || relativeTo(realDir, realRepo) !== null) {
      throw new WorktreeError(`refusing worktree path overlapping main repository: ${dir}`);
    }
  }
}

/**
 * Written beside the worktree (so `git add -A` never sees it) once the worktree exists and its
 * setup ended with exit 0; without it a worktree may be half set up.
 */
function markerOf(dir: string): string {
  return `${path.resolve(dir)}.ready`;
}

/** True when `dir` is a worktree whose setup finished. */
export function isWorktreeReady(dir: string): boolean {
  return existsSync(path.join(dir, ".git")) && existsSync(markerOf(dir));
}

function setupEnv(baseEnv: NodeJS.ProcessEnv = process.env): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv, GIT_TERMINAL_PROMPT: "0" };
  delete env.GIT_CONFIG_COUNT;
  delete env.ANTHROPIC_API_KEY;
  delete env.CLAUDE_CODE_OAUTH_TOKEN;
  for (const key of Object.keys(env)) {
    if (key.startsWith("GIT_CONFIG_KEY_") || key.startsWith("GIT_CONFIG_VALUE_")) {
      delete env[key];
    }
  }
  return env;
}

/**
 * `base` with git never asking for a password and the transports it may use narrowed to
 * `GIT_ENV`'s: a narrower `GIT_ALLOW_PROTOCOL` already set (a test's `file`) stays narrower.
 */
function withPromptlessGit(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const ours = GIT_ENV.GIT_ALLOW_PROTOCOL.split(":");
  const theirs = base.GIT_ALLOW_PROTOCOL?.split(":");
  const allowed = theirs === undefined ? ours : ours.filter((p) => theirs.includes(p));
  return { ...base, ...GIT_ENV, GIT_ALLOW_PROTOCOL: allowed.join(":") };
}

/** Build env for git remote calls: disables prompts, restricts protocols, and injects HTTPS Basic auth (over https only) without touching .git/config. */
export function gitAuthEnv(
  url: string | null,
  auth?: PushAuth | null,
  baseEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env = withPromptlessGit(baseEnv);
  if (auth?.token && url && /^https:\/\//i.test(url.trim())) {
    const user = PROVIDERS[auth.provider].pushUser;
    const basic = Buffer.from(`${user}:${auth.token}`, "utf-8").toString("base64");
    const baseUrl = auth.baseUrl.replace(/\/+$/, "");
    env.GIT_CONFIG_COUNT = "1";
    env.GIT_CONFIG_KEY_0 = `http.${baseUrl}.extraHeader`;
    env.GIT_CONFIG_VALUE_0 = `Authorization: Basic ${basic}`;
  }
  return env;
}

/** A read-only git query with the hardened flags: its output, null when it fails. */
export function query(args: string[], cwd: string): Promise<Buffer | null> {
  return git([...SAFE_GIT_FLAGS, ...args], cwd);
}

/**
 * The repo's own git config (`.git/config`, also from a worktree of it) sets nothing in
 * `RISKY_KEYS`; else a `WorktreeError` naming the keys, and no git runs. The user's global and
 * system config are theirs and are not read here.
 */
export async function assertRepoConfigSafe(cwd: string): Promise<void> {
  const out = await query(["config", "--local", "--name-only", "--list"], cwd);
  if (out === null) throw new WorktreeError(`cannot read the repo's git config in ${cwd}`);
  const keys = out
    .toString("utf-8")
    .split(/\r?\n/)
    .filter((k) => k !== "" && RISKY_KEYS.some((r) => r.test(k.toLowerCase())));
  if (keys.length === 0) return;
  throw new WorktreeError(
    `the repo's own git config (.git/config) sets ${[...new Set(keys)].join(", ")}: git would run a program or send a request elsewhere for it, so luxebots runs no git here. Move it to your global git config, or remove it`,
  );
}

/** Read the configured URL for `remote` (default `"origin"`), or null if absent. */
export async function remoteUrl(repo: string, remote = "origin"): Promise<string | null> {
  if (!safeRemote(remote)) return null;
  const out = await query(["config", "--get", `remote.${remote}.url`], repo);
  if (out === null) return null;
  const trimmed = out.toString("utf-8").trim();
  return trimmed === "" ? null : trimmed;
}

/** Determine the default base branch: remote HEAD, else current branch, else `"main"`. */
export async function defaultBase(repo: string, remote = "origin"): Promise<string> {
  if (safeRemote(remote)) {
    const sym = await query(["symbolic-ref", "--quiet", `refs/remotes/${remote}/HEAD`], repo);
    if (sym !== null) {
      const ref = sym.toString("utf-8").trim();
      const prefix = `refs/remotes/${remote}/`;
      if (ref.startsWith(prefix) && ref.length > prefix.length) return ref.slice(prefix.length);
    }
  }
  const head = await query(["rev-parse", "--abbrev-ref", "HEAD"], repo);
  if (head !== null) {
    const branch = head.toString("utf-8").trim();
    if (branch && branch !== "HEAD") return branch;
  }
  return "main";
}

function assertSafeSetupPath(dir: string, name: string): void {
  if (!name.includes("/") && !name.includes("\\")) return;
  const realDir = resolveReal(dir);
  const resolved = resolveReal(path.resolve(realDir, name));
  if (relativeTo(realDir, resolved) === null) {
    throw new WorktreeError(`worktree setup path escapes worktree directory: ${name}`);
  }
}

function programIn(dir: string, name: string): string | null {
  if (name.includes("/") || name.includes("\\")) {
    assertSafeSetupPath(dir, name);
    const realDir = resolveReal(dir);
    for (const ext of ["", ".exe", ".cmd", ".bat"]) {
      const p = path.resolve(realDir, name + ext);
      if (relativeTo(realDir, resolveReal(p)) === null) {
        throw new WorktreeError(`worktree setup path escapes worktree directory: ${name}`);
      }
      if (isFile(p)) return p;
    }
    return null;
  }
  return which(name);
}

/**
 * Run git for what reaches the network or changes the repo. It is built on `exec` and not on
 * `repo.gitRun` because a time limit or a Stop must end git's whole process tree, which
 * `gitRun` cannot. Throws `Unreachable` when the remote did not answer or git timed out.
 */
export async function gitWrite(
  cwd: string,
  args: string[],
  opts: {
    env?: NodeJS.ProcessEnv;
    timeoutMs?: number;
    signal?: AbortSignal;
    token?: string;
    /** exit codes that are an answer, not a failure; default: 0 alone */
    codes?: readonly number[];
  } = {},
): Promise<string> {
  const gitExe = which("git");
  if (gitExe === null) throw new WorktreeError("git is not installed");
  const name = args.find((a, i) => !a.startsWith("-") && args[i - 1] !== "-c");
  const token = opts.token ?? "";
  const env = withPromptlessGit(opts.env ?? process.env);
  let res: { code: number | null; output: string };
  try {
    res = await runToEnd(gitExe, ["-C", cwd, ...SAFE_GIT_FLAGS, ...args], {
      env,
      ms: opts.timeoutMs ?? 60_000,
      signal: opts.signal,
    });
  } catch (e) {
    if (isAbort(e)) throw e;
    if (e instanceof Error && e.name === "TimeoutError") {
      throw new RemoteUnreachableError(`git ${name} timed out`);
    }
    const msg = scrubToken(errorText(e), token);
    const Failure = TRANSIENT_GIT.test(msg) ? RemoteUnreachableError : WorktreeError;
    throw new Failure(`git ${name} failed: ${msg}`);
  }
  if (res.code === null || !(opts.codes ?? [0]).includes(res.code)) {
    const cleaned = scrubToken(res.output.trim(), token);
    const tail = cleaned.slice(-400);
    const Failure = TRANSIENT_GIT.test(cleaned) ? RemoteUnreachableError : WorktreeError;
    const failed = new Failure(`git ${name} failed${tail ? `: ${tail}` : ` (exit ${res.code})`}`);
    failed.output = cleaned;
    throw failed;
  }
  return res.output;
}

/** The base branch as last fetched from the remote: never a local branch, which may hold commits not pushed. */
export async function resolveBaseRef(
  cwd: string,
  remote: string,
  base: string,
): Promise<string | null> {
  const ref = `refs/remotes/${remote}/${base}`;
  return (await query(["rev-parse", "--verify", "-q", ref], cwd)) !== null ? ref : null;
}

/** True when HEAD is at least one commit ahead of `remote`/`base`. */
async function isAhead(cwd: string, remote: string, base: string): Promise<boolean> {
  const baseRef = await resolveBaseRef(cwd, remote, base);
  if (!baseRef) return false;
  const count = await query(["rev-list", "--count", `${baseRef}..HEAD`], cwd);
  return count !== null && Number(count.toString("utf-8").trim()) > 0;
}

/** True when a merge was started in the work tree and not committed. */
async function isMerging(cwd: string): Promise<boolean> {
  return (await query(["rev-parse", "--verify", "-q", "MERGE_HEAD"], cwd)) !== null;
}

/** The files a merge could not put together, until they are staged. */
export async function unmerged(cwd: string): Promise<string[]> {
  const out = await query(["diff", "--name-only", "--diff-filter=U", "-z"], cwd);
  return out === null ? [] : out.toString("utf-8").split("\0").filter(Boolean);
}

/** Those of `files` (in the work tree `dir`) with git's conflict markers still in them. */
export function filesWithConflictMarkers(dir: string, files: readonly string[]): string[] {
  return files.filter((f) => {
    const p = path.join(dir, f);
    return isFile(p) && /^(?:<{7}|>{7}) /m.test(readFileSync(p, "utf-8"));
  });
}

/** The user's own git identity, or `luxebots`'s where they set none, as flags of a git that commits. */
export async function identityFlags(dir: string): Promise<string[]> {
  const flags: string[] = [];
  const name = await query(["config", "user.name"], dir);
  const email = await query(["config", "user.email"], dir);
  if (!name || name.toString("utf-8").trim() === "") flags.push("-c", "user.name=luxebots");
  if (!email || email.toString("utf-8").trim() === "")
    flags.push("-c", "user.email=luxebots@local");
  return flags;
}

/** True when the work tree has changes not yet committed. */
async function isDirty(cwd: string): Promise<boolean> {
  const status = await query(["status", "--porcelain"], cwd);
  return status !== null && status.toString("utf-8").trim() !== "";
}

/**
 * Stage everything in `dir` and commit it when there is something to commit, a merge to end
 * included (hooks off, the user's own identity or `luxebots`'s): true when a commit was made.
 */
async function commitDirty(
  dir: string,
  message: string,
  signal?: AbortSignal,
  token = "",
): Promise<boolean> {
  await gitWrite(dir, ["add", "-A"], { signal, token });
  if (!(await isDirty(dir)) && !(await isMerging(dir))) return false;
  const args = [...(await identityFlags(dir)), "commit", "--no-verify", "-m", message];
  await gitWrite(dir, args, { signal, token });
  return true;
}

/** Fetch `branch` from the project's address `url` into `refs/remotes/<remote>/<branch>` -> that ref. */
async function fetchBranch(
  cwd: string,
  from: { url: string; auth?: PushAuth | null; remote: string; signal?: AbortSignal },
  branch: string,
): Promise<string> {
  const ref = `refs/remotes/${from.remote}/${branch}`;
  await gitWrite(cwd, ["fetch", "--no-tags", "--", from.url, `+refs/heads/${branch}:${ref}`], {
    env: gitAuthEnv(from.url, from.auth),
    timeoutMs: 120_000,
    signal: from.signal,
    token: from.auth?.token,
  });
  return ref;
}

/**
 * Merge `base`, as it is on the project's host now, into the feature's worktree -> the files that
 * conflict, left with git's markers in them for an agent to resolve (none: it is merged and
 * committed). The next commit ends the merge. A merge already begun is not begun again.
 */
export async function mergeBase(opts: {
  worktreesRoot: string;
  dir: string;
  base: string;
  remote: string;
  url: string;
  auth?: PushAuth | null;
  signal?: AbortSignal;
}): Promise<string[]> {
  const { dir, base, signal } = opts;
  assertConfinedWorktreeDir(opts.worktreesRoot, dir);
  assertSafeRemote(opts.remote);
  assertSafeRefName(base, "base branch");
  assertSafeRemoteUrl(opts.url);
  await assertRepoConfigSafe(dir);
  if (await isMerging(dir)) return unmerged(dir);
  const ref = await fetchBranch(dir, opts, base);
  const args = ["merge", "--no-verify", "--no-ff", "-m", `Merge ${base}`, ref];
  try {
    await gitWrite(dir, [...(await identityFlags(dir)), ...args], { signal });
  } catch (e) {
    if (isAbort(e)) throw e;
    const files = await unmerged(dir);
    if (files.length === 0) throw e; // no conflict: git itself failed
    return files;
  }
  return [];
}

/** Run `setup` inside the worktree; anything but exit 0 throws. */
async function runSetup(
  dir: string,
  setup: readonly string[],
  timeoutS: number,
  signal?: AbortSignal,
): Promise<void> {
  const prog = programIn(dir, setup[0]);
  if (prog === null) throw new WorktreeError(`worktree setup not found: ${setup[0]}`);
  try {
    const done = await runToEnd(prog, setup.slice(1), {
      cwd: dir,
      env: setupEnv(),
      ms: timeoutS * 1000,
      signal,
    });
    if (done.code !== 0) {
      const tail = done.output.trim().slice(-500);
      throw new WorktreeError(
        `worktree setup failed (exit ${done.code})${tail ? `: ${tail}` : ""}`,
      );
    }
  } catch (e) {
    if (isAbort(e) || e instanceof WorktreeError) throw e;
    throw new WorktreeError(`worktree setup failed: ${errorText(e)}`);
  }
}

/**
 * Make the feature's worktree ready: an isolated worktree at `opts.dir` (strictly inside
 * `opts.worktreesRoot`) on `opts.branch`, started from `opts.base` as fetched from the project's
 * address `opts.url` into `refs/remotes/<remote>/<base>`, with `setup` run in it. A failed fetch
 * goes on from the copy fetched before, and stops when there is none: never from a local branch.
 * A ready worktree is left alone. A directory that is no worktree (half created) is made anew.
 * A worktree whose setup did not finish is kept, since it may hold an agent's uncommitted
 * work: only its setup runs again.
 */
export async function createWorktree(opts: {
  repo: string;
  worktreesRoot: string;
  dir: string;
  branch: string;
  base: string;
  /** the branch on the remote to start from instead of `base`: a request to merge is open on it already */
  from?: string;
  remote: string;
  /** the project's git address on its host (`Resolved.url`) */
  url: string;
  auth?: PushAuth | null;
  setup?: readonly string[] | null;
  setupTimeoutS?: number;
  signal?: AbortSignal;
}): Promise<{ fetched: boolean; note: string | null }> {
  assertConfinedWorktreeDir(opts.worktreesRoot, opts.dir, opts.repo);
  const marker = markerOf(opts.dir);
  assertConfinedWorktreeDir(opts.worktreesRoot, marker);
  assertManagedBranch(opts.branch);
  assertSafeRemote(opts.remote);
  assertSafeRefName(opts.base, "base branch");
  if (opts.from) assertSafeRefName(opts.from, "branch");
  const start = opts.from ?? opts.base;
  if (opts.setup && opts.setup.length > 0) assertSafeSetupPath(opts.dir, opts.setup[0]);
  if (isWorktreeReady(opts.dir)) return { fetched: false, note: null };

  let fetched = false;
  let note: string | null = null;
  if (!existsSync(path.join(opts.dir, ".git"))) {
    assertSafeRemoteUrl(opts.url);
    await assertRepoConfigSafe(opts.repo);
    mkdirSync(opts.worktreesRoot, { recursive: true });
    const token = opts.auth?.token;
    rmSync(marker, { force: true });
    if (existsSync(opts.dir)) {
      rmSync(opts.dir, { recursive: true, force: true });
      await gitWrite(opts.repo, ["worktree", "prune"], { signal: opts.signal });
    }

    const ref = `refs/remotes/${opts.remote}/${start}`;
    try {
      await fetchBranch(opts.repo, opts, start);
      fetched = true;
    } catch (e) {
      if (isAbort(e)) throw e;
      if ((await resolveBaseRef(opts.repo, opts.remote, start)) === null) throw e;
      note = `fetch of ${start} failed, starting from the copy fetched before: ${scrubToken(errorText(e), token ?? "")}`;
    }
    await gitWrite(opts.repo, ["worktree", "add", "-B", opts.branch, "--", opts.dir, ref], {
      env: gitAuthEnv(opts.url, opts.auth), // a checkout may fetch (Git LFS)
      signal: opts.signal,
      token,
    });
  }

  if (opts.setup && opts.setup.length > 0) {
    await runSetup(opts.dir, opts.setup, opts.setupTimeoutS ?? 300, opts.signal);
  }
  writeFileSync(marker, "");
  return { fetched, note };
}

/** True when `dir` is the top folder of a git work tree (its own repository, not a folder inside one). */
export async function isRepoRoot(dir: string): Promise<boolean> {
  const out = await query(["rev-parse", "--is-inside-work-tree", "--show-prefix"], dir);
  return out !== null && out.toString("utf-8") === "true\n\n";
}

/**
 * A worktree at `opts.dir` (strictly inside `opts.worktreesRoot`) on the local branch
 * `opts.branch` (an optimise run's `autoresearch/<id>`, a task's `luxebots/<id>`), started from the
 * repo's HEAD with no remote involved, with `setup` run in it. A ready one is left alone; a folder
 * that is gone comes back on the branch it was on. A failed setup throws and leaves the worktree:
 * the next call runs the setup again.
 */
export async function createLocalWorktree(opts: {
  repo: string;
  worktreesRoot: string;
  dir: string;
  branch: string;
  setup?: readonly string[] | null;
  setupTimeoutS?: number;
  signal?: AbortSignal;
}): Promise<void> {
  assertConfinedWorktreeDir(opts.worktreesRoot, opts.dir, opts.repo);
  const marker = markerOf(opts.dir);
  assertConfinedWorktreeDir(opts.worktreesRoot, marker);
  if (!RESEARCH_BRANCH.test(opts.branch)) assertManagedBranch(opts.branch);
  if (opts.setup && opts.setup.length > 0) assertSafeSetupPath(opts.dir, opts.setup[0]);
  if (isWorktreeReady(opts.dir)) return;
  await assertRepoConfigSafe(opts.repo);
  if (!existsSync(path.join(opts.dir, ".git"))) {
    mkdirSync(opts.worktreesRoot, { recursive: true });
    rmSync(marker, { force: true });
    rmSync(opts.dir, { recursive: true, force: true }); // half made
    await gitWrite(opts.repo, ["worktree", "prune"], { signal: opts.signal });
    const kept = await query(
      ["rev-parse", "--verify", "-q", `refs/heads/${opts.branch}`],
      opts.repo,
    );
    const at =
      kept === null ? ["-b", opts.branch, "--", opts.dir, "HEAD"] : ["--", opts.dir, opts.branch];
    await gitWrite(opts.repo, ["worktree", "add", ...at], { signal: opts.signal });
  }
  if (opts.setup && opts.setup.length > 0) {
    await runSetup(opts.dir, opts.setup, opts.setupTimeoutS ?? 300, opts.signal);
  }
  writeFileSync(marker, "");
}

/** Commit everything in the worktree `dir` as `message`: the new commit's id, null when nothing had changed. */
export async function commitAll(opts: {
  worktreesRoot: string;
  dir: string;
  message: string;
  signal?: AbortSignal;
}): Promise<string | null> {
  assertConfinedWorktreeDir(opts.worktreesRoot, opts.dir);
  await assertRepoConfigSafe(opts.dir);
  if (!(await commitDirty(opts.dir, opts.message, opts.signal))) return null;
  const head = await query(["rev-parse", "HEAD"], opts.dir);
  if (head === null) throw new WorktreeError("cannot read the commit just made");
  return head.toString("utf-8").trim();
}

/** The commit the work tree `dir` is on; null: none yet (or no repository). */
export async function headOf(dir: string): Promise<string | null> {
  const out = await query(["rev-parse", "--verify", "-q", "HEAD"], dir);
  return out === null ? null : out.toString("utf-8").trim();
}

/** The branch the work tree `dir` is on; null: none (a detached HEAD). */
export async function branchOf(dir: string): Promise<string | null> {
  const out = await query(["symbolic-ref", "--short", "-q", "HEAD"], dir);
  return out === null ? null : out.toString("utf-8").trim();
}

/** How many files of the work tree `dir` differ from its last commit, new ones too. */
export async function uncommitted(dir: string): Promise<number> {
  const out = await query(["status", "--porcelain", "-z", "--no-renames"], dir);
  return out === null ? 0 : out.toString("utf-8").split("\0").filter(Boolean).length;
}

/** The object id git printed for `args` (a warning may stand beside it). */
async function printedObjectId(
  cwd: string,
  args: string[],
  opts: { env?: NodeJS.ProcessEnv; signal?: AbortSignal } = {},
): Promise<string> {
  const id = /^[0-9a-f]{40,64}$/m.exec((await gitWrite(cwd, args, opts)).replaceAll("\r", ""));
  if (id === null) throw new WorktreeError(`git ${args[0]} printed no object id`);
  return id[0];
}

/** A commit of `tree` on `parents` that no branch names. */
async function commitTree(
  cwd: string,
  tree: string,
  parents: readonly string[],
  message: string,
  signal?: AbortSignal,
): Promise<string> {
  const on = parents.flatMap((p) => ["-p", p]);
  const args = [...(await identityFlags(cwd)), "commit-tree", tree, ...on, "-m", message];
  return printedObjectId(cwd, args, { signal });
}

/**
 * The work tree `dir` as it is now, what is not committed included, as a commit on its HEAD that
 * no branch names (HEAD itself when nothing differs). Its index, branch and files are not touched.
 */
async function snapshotCommit(dir: string, signal?: AbortSignal): Promise<string> {
  const head = await headOf(dir);
  if (head === null) throw new WorktreeError("the folder has no commit yet");
  const tmp = mkdtempSync(path.join(tmpdir(), "luxebots-index-"));
  try {
    const index = path.join(tmp, "index");
    const own = await query(["rev-parse", "--git-path", "index"], dir);
    const from = own === null ? "" : path.resolve(dir, own.toString("utf-8").trim());
    if (isFile(from)) copyFileSync(from, index); // what git knows of each file: only changed ones are read
    const env = { ...process.env, GIT_INDEX_FILE: index };
    await gitWrite(dir, ["add", "-A"], { env, signal });
    const tree = await printedObjectId(dir, ["write-tree"], { env, signal });
    const same = await printedObjectId(dir, ["rev-parse", `${head}^{tree}`], { signal });
    if (tree === same) return head;
    return await commitTree(dir, tree, [head], "The folder as it was, not committed", signal);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
}

/**
 * What `ours` and `theirs` changed since `base`, put together as a tree, and the files where the
 * two do not go together (their text in the tree has git's conflict markers). `base` need not be
 * an ancestor of either: each is first rewritten as one commit on it. Needs git 2.38.
 */
async function mergeTrees(
  cwd: string,
  base: string,
  ours: string,
  theirs: string,
  signal?: AbortSignal,
): Promise<{ tree: string; conflicts: string[] }> {
  if (ours === base) return { tree: `${theirs}^{tree}`, conflicts: [] }; // nothing to merge with
  const a = await commitTree(cwd, `${ours}^{tree}`, [base], "ours", signal);
  const b = await commitTree(cwd, `${theirs}^{tree}`, [base], "theirs", signal);
  const args = ["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", a, b];
  const out = await gitWrite(cwd, args, { signal, codes: [0, 1] }); // 1: it conflicts
  const [tree, ...conflicts] = out.split("\0").filter(Boolean);
  if (!/^[0-9a-f]{40,64}$/.test(tree ?? "")) throw new WorktreeError(`git merge-tree: ${out}`);
  return { tree, conflicts };
}

/** What `bringBack` and `takeIn` work on: the repo, a task's worktree and the commit both last had in common. */
interface WorktreeSync {
  readonly repo: string;
  readonly worktreesRoot: string;
  readonly dir: string;
  readonly from: string;
  readonly signal?: AbortSignal;
}

/**
 * Bring what the worktree `dir` committed since `from` into the repo's own folder, as changes not
 * committed: the human commits. What the human changed there meanwhile, committed or not, is kept.
 * `conflicts`: the files both sides changed in ways that do not go together; the folder is then
 * left as it was, as it is when the patch cannot be put in whole. `files`: what changed in the folder.
 */
export async function bringBack(
  o: WorktreeSync,
): Promise<{ files: string[]; conflicts: string[] }> {
  assertConfinedWorktreeDir(o.worktreesRoot, o.dir, o.repo);
  await assertRepoConfigSafe(o.repo);
  const work = await headOf(o.dir);
  if (work === null) throw new WorktreeError(`no commit in ${o.dir}`);
  const folder = await snapshotCommit(o.repo, o.signal);
  const { tree, conflicts } = await mergeTrees(o.repo, o.from, folder, work, o.signal);
  if (conflicts.length > 0) return { files: [], conflicts };
  const names = await query(["diff", "--name-only", "--no-renames", "-z", folder, tree], o.repo);
  if (names === null) throw new WorktreeError("git diff failed");
  const files = names.toString("utf-8").split("\0").filter(Boolean);
  if (files.length === 0) return { files, conflicts };
  const tmp = mkdtempSync(path.join(tmpdir(), "luxebots-patch-"));
  try {
    const patch = path.join(tmp, "patch");
    const plain = ["--binary", "--full-index", "--no-renames", "--no-ext-diff", "--no-textconv"];
    await gitWrite(o.repo, ["diff", ...plain, `--output=${patch}`, folder, tree], {
      signal: o.signal,
    });
    // all of it or none: git checks every file against the patch before it writes the first. Not
    // stopped half way by a signal, which would leave some files written.
    await gitWrite(o.repo, ["apply", "--whitespace=nowarn", "--", patch]);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  return { files, conflicts };
}

/**
 * Take what changed in the repo's own folder since `from`, committed or not, into the worktree
 * `dir`, whose work is committed. `conflicts`: the files left with git's markers in them, for an
 * agent to resolve. `from`: the commit both have in common from now on.
 */
export async function takeIn(o: WorktreeSync): Promise<{ from: string; conflicts: string[] }> {
  assertConfinedWorktreeDir(o.worktreesRoot, o.dir, o.repo);
  await assertRepoConfigSafe(o.repo);
  const work = await headOf(o.dir);
  if (work === null) throw new WorktreeError(`no commit in ${o.dir}`);
  const from = await snapshotCommit(o.repo, o.signal);
  const { tree, conflicts } = await mergeTrees(o.repo, o.from, work, from, o.signal);
  const message = "Take in what changed in the folder";
  const merged = await commitTree(o.repo, tree, [work, from], message, o.signal);
  await gitWrite(o.dir, ["reset", "--hard", merged], { signal: o.signal });
  return { from, conflicts };
}

/** Put the worktree `dir` back to its last commit: changed files restored, new ones gone (ignored files stay). */
export async function restoreWorktree(worktreesRoot: string, dir: string): Promise<void> {
  assertConfinedWorktreeDir(worktreesRoot, dir);
  await assertRepoConfigSafe(dir);
  await gitWrite(dir, ["reset", "--hard", "HEAD"]);
  await gitWrite(dir, ["clean", "-fd"]);
}

/**
 * Return true when `dir` has uncommitted changes or at least one commit ahead of `remote`/`base`.
 * Used before writing the feature record so zero-change features fail cleanly instead of opening
 * a record-only MR/PR.
 */
export async function hasChanges(opts: {
  worktreesRoot: string;
  dir: string;
  base: string;
  remote: string;
}): Promise<boolean> {
  assertConfinedWorktreeDir(opts.worktreesRoot, opts.dir);
  assertSafeRemote(opts.remote);
  assertSafeRefName(opts.base, "base branch");
  await assertRepoConfigSafe(opts.dir); // `status` runs the filters the config names
  return (await isDirty(opts.dir)) || (await isAhead(opts.dir, opts.remote, opts.base));
}

/**
 * Stage, commit (when dirty), verify at least one commit ahead of base, and push `branch` to the
 * project's address `url`. Strictly confined to `opts.worktreesRoot` and `luxebots/*` branches.
 * `message` may hold a subject, a blank line and a body.
 */
export async function commitAndPush(opts: {
  worktreesRoot: string;
  dir: string;
  branch: string;
  base: string;
  remote: string;
  /** the project's git address on its host (`Resolved.url`) */
  url: string;
  message: string;
  auth?: PushAuth | null;
  signal?: AbortSignal;
}): Promise<{ commit: string; committed: boolean }> {
  assertConfinedWorktreeDir(opts.worktreesRoot, opts.dir);
  assertManagedBranch(opts.branch);
  assertSafeRemote(opts.remote);
  assertSafeRefName(opts.base, "base branch");
  assertSafeRemoteUrl(opts.url);
  await assertRepoConfigSafe(opts.dir);

  const marked = filesWithConflictMarkers(opts.dir, await unmerged(opts.dir));
  if (marked.length > 0) {
    throw new WorktreeError(`conflict markers left in ${marked.join(", ")} (in ${opts.dir})`);
  }
  const token = opts.auth?.token ?? "";
  const committed = await commitDirty(opts.dir, opts.message, opts.signal, token);
  if (!committed && !(await isAhead(opts.dir, opts.remote, opts.base))) {
    throw new WorktreeError("no changes to ship in a merge/pull request");
  }

  const headBuf = await query(["rev-parse", "HEAD"], opts.dir);
  const commit = headBuf ? headBuf.toString("utf-8").trim() : "";

  const env = gitAuthEnv(opts.url, opts.auth);

  await gitWrite(
    opts.dir,
    ["push", "--no-verify", "--", opts.url, `HEAD:refs/heads/${opts.branch}`],
    { env, signal: opts.signal, token },
  );

  return { commit, committed };
}

/**
 * Remove a feature's worktree directory and its ready marker (both strictly inside
 * `worktreesRoot`), prune git metadata, and delete its local `luxebots/*` (or `autoresearch/*`)
 * branch. Refuses paths outside `worktreesRoot` or unmanaged branches.
 */
export async function removeWorktree(
  repo: string,
  worktreesRoot: string,
  dir: string,
  branch?: string | null,
): Promise<void> {
  assertConfinedWorktreeDir(worktreesRoot, dir, repo);
  const marker = markerOf(dir);
  assertConfinedWorktreeDir(worktreesRoot, marker);
  if (branch && !RESEARCH_BRANCH.test(branch)) assertManagedBranch(branch);

  rmSync(marker, { force: true });
  if (isDir(dir)) {
    await query(["worktree", "remove", "--force", "--", dir], repo);
    if (isDir(dir) && !lstatSync(dir).isSymbolicLink()) {
      assertConfinedWorktreeDir(worktreesRoot, dir, repo);
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // best-effort cleanup
      }
    }
  }
  await query(["worktree", "prune"], repo);
  if (branch) await query(["branch", "-D", "--", branch], repo);
}
