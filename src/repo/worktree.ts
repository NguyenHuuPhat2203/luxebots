/**
 * Per-feature git worktree lifecycle: branch naming, sandbox-confined worktree creation + optional
 * setup, idempotent commit + token-safe push via GIT_CONFIG_* env vars (never touching .git/config
 * or argv), hardened git flags (no hooks, no fsmonitor, no ext:: protocol, option-injection guards),
 * and confined best-effort cleanup.
 */
import { existsSync, lstatSync, mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import type { GitProvider } from "../core/wire.ts";
import { scrubToken } from "../integrations/git_host.ts";
import { isAbort } from "../std/aio.ts";
import { errorText, isDir, isFile, relativeTo, resolveReal, which } from "../std/compat.ts";
import { exec } from "../std/proc.ts";
import { git } from "./repo.ts";

const MAX_BRANCH_LEN = 48;
const MANAGED_BRANCH = /^luxebots\/[a-z0-9][a-z0-9-]*$/;
const SAFE_REMOTE = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: rejecting control chars in git refs is intentional
const BAD_REF_CHARS = /[\x00-\x20\x7f~^:?*[\\]|\.\.|@\{|\/\//;
const NO_HOOKS = process.platform === "win32" ? "NUL" : "/dev/null";
const SAFE_GIT_FLAGS = [
  "-c",
  "protocol.ext.allow=never",
  "-c",
  "core.fsmonitor=false",
  "-c",
  `core.hooksPath=${NO_HOOKS}`,
] as const;
const TRANSIENT_GIT =
  /Could not resolve host|Connection timed out|Connection refused|Failed to connect|The requested URL returned error: 5|RPC failed|timed out|Temporary failure in name resolution|Recv failure|SSL_ERROR_SYSCALL|Remote end hung up/i;

/** A failure while creating, committing, or pushing a feature worktree. */
export class WorktreeError extends Error {
  override name = "WorktreeError";
  readonly transient: boolean;

  constructor(message: string, transient = false) {
    super(message);
    this.transient = transient;
  }
}

export interface PushAuth {
  readonly provider: GitProvider;
  readonly baseUrl: string;
  readonly token: string;
}

function slugify(text: string): string {
  return text
    .toLowerCase()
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

function assertManagedBranch(branch: string): void {
  if (!MANAGED_BRANCH.test(branch) || branch.length > MAX_BRANCH_LEN) {
    throw new WorktreeError(`refusing unmanaged git branch: ${branch}`, false);
  }
}

function assertSafeRemote(remote: string): void {
  if (!SAFE_REMOTE.test(remote) || remote.includes("..")) {
    throw new WorktreeError(`refusing unsafe git remote name: ${remote}`, false);
  }
}

function assertSafeRefName(ref: string, label: string): void {
  if (
    !ref ||
    ref.startsWith("-") ||
    ref.startsWith(".") ||
    ref.startsWith("/") ||
    ref.endsWith(".") ||
    ref.endsWith("/") ||
    ref.endsWith(".lock") ||
    BAD_REF_CHARS.test(ref)
  ) {
    throw new WorktreeError(`refusing unsafe git ${label}: ${ref}`, false);
  }
}

function assertSafeRemoteUrl(url: string): void {
  const trimmed = url.trim();
  if (!trimmed || trimmed.startsWith("-") || /^ext::/i.test(trimmed)) {
    throw new WorktreeError("refusing unsafe git remote URL", false);
  }
}

/**
 * Verify `dir` is strictly a direct, non-symlink child directory inside `worktreesRoot`
 * (and does not overlap `repo`), confining all `mkdir`, `rm`, and `git worktree` mutations.
 */
function assertConfinedWorktreeDir(worktreesRoot: string, dir: string, repo?: string): void {
  if (!worktreesRoot || !dir) {
    throw new WorktreeError("worktree directory and sandbox root are required", false);
  }
  if (existsSync(dir)) {
    try {
      if (lstatSync(dir).isSymbolicLink()) {
        throw new WorktreeError(`refusing symlinked worktree path: ${dir}`, false);
      }
    } catch (e) {
      if (e instanceof WorktreeError) throw e;
    }
  }
  const realRoot = resolveReal(worktreesRoot);
  const realDir = resolveReal(dir);
  const rel = relativeTo(realRoot, realDir);
  if (rel === null || rel === "." || rel.includes("/")) {
    throw new WorktreeError(`refusing worktree path outside sandbox root: ${dir}`, false);
  }
  if (repo) {
    const realRepo = resolveReal(repo);
    if (relativeTo(realRepo, realDir) !== null || relativeTo(realDir, realRepo) !== null) {
      throw new WorktreeError(`refusing worktree path overlapping main repository: ${dir}`, false);
    }
  }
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

/** Build env for git remote calls: disables prompts, restricts protocols, and injects HTTPS Basic auth without touching .git/config. */
export function gitAuthEnv(
  url: string | null,
  auth?: PushAuth | null,
  baseEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...baseEnv,
    GIT_TERMINAL_PROMPT: "0",
    GIT_ALLOW_PROTOCOL: "https:http:ssh:file",
  };
  if (auth?.token && url && /^https?:\/\//i.test(url.trim())) {
    const user = auth.provider === "gitlab" ? "oauth2" : "x-access-token";
    const basic = Buffer.from(`${user}:${auth.token}`, "utf-8").toString("base64");
    const baseUrl = auth.baseUrl.replace(/\/+$/, "");
    env.GIT_CONFIG_COUNT = "1";
    env.GIT_CONFIG_KEY_0 = `http.${baseUrl}.extraHeader`;
    env.GIT_CONFIG_VALUE_0 = `Authorization: Basic ${basic}`;
  }
  return env;
}

/** Read the configured URL for `remote` (default `"origin"`), or null if absent. */
export async function remoteUrl(repo: string, remote = "origin"): Promise<string | null> {
  if (!SAFE_REMOTE.test(remote) || remote.includes("..")) return null;
  const out = await git(["config", "--get", `remote.${remote}.url`], repo);
  if (out === null) return null;
  const trimmed = out.toString("utf-8").trim();
  return trimmed === "" ? null : trimmed;
}

/** Determine the default base branch: remote HEAD, else current branch, else `"main"`. */
export async function defaultBase(repo: string, remote = "origin"): Promise<string> {
  if (SAFE_REMOTE.test(remote) && !remote.includes("..")) {
    const sym = await git(["symbolic-ref", "--quiet", `refs/remotes/${remote}/HEAD`], repo);
    if (sym !== null) {
      const ref = sym.toString("utf-8").trim();
      const prefix = `refs/remotes/${remote}/`;
      if (ref.startsWith(prefix) && ref.length > prefix.length) return ref.slice(prefix.length);
    }
  }
  const head = await git(["rev-parse", "--abbrev-ref", "HEAD"], repo);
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
    throw new WorktreeError(`worktree setup path escapes worktree directory: ${name}`, false);
  }
}

function programIn(dir: string, name: string): string | null {
  if (name.includes("/") || name.includes("\\")) {
    assertSafeSetupPath(dir, name);
    const realDir = resolveReal(dir);
    for (const ext of ["", ".exe", ".cmd", ".bat"]) {
      const p = path.resolve(realDir, name + ext);
      if (relativeTo(realDir, resolveReal(p)) === null) {
        throw new WorktreeError(`worktree setup path escapes worktree directory: ${name}`, false);
      }
      if (isFile(p)) return p;
    }
    return null;
  }
  return which(name);
}

async function runGit(
  cwd: string,
  args: string[],
  opts: { env?: NodeJS.ProcessEnv; timeoutMs?: number; signal?: AbortSignal; token?: string } = {},
): Promise<string> {
  const gitExe = which("git");
  if (gitExe === null) throw new WorktreeError("git is not installed", false);
  const token = opts.token ?? "";
  const env: NodeJS.ProcessEnv = {
    ...(opts.env ?? process.env),
    GIT_TERMINAL_PROMPT: "0",
    GIT_ALLOW_PROTOCOL: "https:http:ssh:file",
  };
  let res: { code: number | null; output: string };
  try {
    res = await exec(gitExe, ["-C", cwd, ...SAFE_GIT_FLAGS, ...args], {
      env,
      ms: opts.timeoutMs ?? 60_000,
      signal: opts.signal,
    });
  } catch (e) {
    if (isAbort(e)) throw e;
    const msg = scrubToken(errorText(e), token);
    const isTimeout = e instanceof Error && e.name === "TimeoutError";
    throw new WorktreeError(
      isTimeout ? `git ${args[0]} timed out` : `git ${args[0]} failed: ${msg}`,
      isTimeout || TRANSIENT_GIT.test(msg),
    );
  }
  if (res.code !== 0) {
    const cleaned = scrubToken(res.output.trim(), token);
    const tail = cleaned.slice(-400);
    throw new WorktreeError(
      `git ${args[0]} failed${tail ? `: ${tail}` : ` (exit ${res.code})`}`,
      TRANSIENT_GIT.test(cleaned),
    );
  }
  return res.output;
}

async function resolveBaseRef(cwd: string, remote: string, base: string): Promise<string | null> {
  for (const ref of [`refs/remotes/${remote}/${base}`, `refs/heads/${base}`]) {
    if ((await git(["rev-parse", "--verify", "-q", ref], cwd)) !== null) return ref;
  }
  return null;
}

/**
 * Create an isolated git worktree at `opts.dir` (strictly inside `opts.worktreesRoot`) on
 * `opts.branch` starting from `opts.remote`/`opts.base`, then run optional `setup` inside it.
 */
export async function createWorktree(opts: {
  repo: string;
  worktreesRoot: string;
  dir: string;
  branch: string;
  base: string;
  remote: string;
  auth?: PushAuth | null;
  setup?: readonly string[] | null;
  setupTimeoutS?: number;
  signal?: AbortSignal;
}): Promise<{ fetched: boolean; note: string | null }> {
  assertConfinedWorktreeDir(opts.worktreesRoot, opts.dir, opts.repo);
  assertManagedBranch(opts.branch);
  assertSafeRemote(opts.remote);
  assertSafeRefName(opts.base, "base branch");
  if (opts.setup && opts.setup.length > 0) assertSafeSetupPath(opts.dir, opts.setup[0]);

  mkdirSync(opts.worktreesRoot, { recursive: true });
  const url = await remoteUrl(opts.repo, opts.remote);
  if (url) assertSafeRemoteUrl(url);
  const env = gitAuthEnv(url, opts.auth);

  let fetched = false;
  let note: string | null = null;
  if (url) {
    try {
      await runGit(opts.repo, ["fetch", "--", opts.remote, opts.base], {
        env,
        timeoutMs: 30_000,
        signal: opts.signal,
        token: opts.auth?.token,
      });
      fetched = true;
    } catch (e) {
      if (isAbort(e)) throw e;
      note = `fetch ${opts.remote}/${opts.base} skipped: ${scrubToken(errorText(e), opts.auth?.token ?? "")}`;
    }
  }

  const startPoint = (await resolveBaseRef(opts.repo, opts.remote, opts.base)) ?? "HEAD";
  await runGit(opts.repo, ["worktree", "add", "-B", opts.branch, "--", opts.dir, startPoint], {
    env,
    timeoutMs: 60_000,
    signal: opts.signal,
    token: opts.auth?.token,
  });

  if (opts.setup && opts.setup.length > 0) {
    const prog = programIn(opts.dir, opts.setup[0]);
    if (prog === null) {
      throw new WorktreeError(`worktree setup not found: ${opts.setup[0]}`, false);
    }
    try {
      const done = await exec(prog, opts.setup.slice(1), {
        cwd: opts.dir,
        env: setupEnv(),
        ms: (opts.setupTimeoutS ?? 300) * 1000,
        signal: opts.signal,
      });
      if (done.code !== 0) {
        const tail = done.output.trim().slice(-500);
        throw new WorktreeError(
          `worktree setup failed (exit ${done.code})${tail ? `: ${tail}` : ""}`,
          false,
        );
      }
    } catch (e) {
      if (isAbort(e) || e instanceof WorktreeError) throw e;
      throw new WorktreeError(`worktree setup failed: ${errorText(e)}`, false);
    }
  }

  return { fetched, note };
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

  const statusBuf = await git(["status", "--porcelain"], opts.dir);
  if (statusBuf !== null && statusBuf.toString("utf-8").trim() !== "") return true;

  const baseRef = await resolveBaseRef(opts.dir, opts.remote, opts.base);
  if (!baseRef) return false;
  const countBuf = await git(["rev-list", "--count", `${baseRef}..HEAD`], opts.dir);
  const ahead = countBuf ? Number(countBuf.toString("utf-8").trim()) : 0;
  return Number.isFinite(ahead) && ahead > 0;
}

/**
 * Stage, commit (when dirty), verify at least one commit ahead of base, and push `branch` to `remote`.
 * Strictly confined to `opts.worktreesRoot` and `luxebots/*` branches; disables git hooks and fsmonitor.
 */
export async function commitAndPush(opts: {
  worktreesRoot: string;
  dir: string;
  branch: string;
  base: string;
  remote: string;
  message: string;
  auth?: PushAuth | null;
  signal?: AbortSignal;
}): Promise<{ commit: string; committed: boolean }> {
  assertConfinedWorktreeDir(opts.worktreesRoot, opts.dir);
  assertManagedBranch(opts.branch);
  assertSafeRemote(opts.remote);
  assertSafeRefName(opts.base, "base branch");

  const token = opts.auth?.token ?? "";
  await runGit(opts.dir, ["add", "-A"], { signal: opts.signal, token });

  const statusBuf = await git(["status", "--porcelain"], opts.dir);
  const dirty = statusBuf !== null && statusBuf.toString("utf-8").trim() !== "";
  let committed = false;

  if (dirty) {
    const commitArgs: string[] = [];
    const name = await git(["config", "user.name"], opts.dir);
    const email = await git(["config", "user.email"], opts.dir);
    if (!name || name.toString("utf-8").trim() === "") {
      commitArgs.push("-c", "user.name=luxebots");
    }
    if (!email || email.toString("utf-8").trim() === "") {
      commitArgs.push("-c", "user.email=luxebots@local");
    }
    commitArgs.push("commit", "--no-verify", "-m", opts.message);
    await runGit(opts.dir, commitArgs, { signal: opts.signal, token });
    committed = true;
  } else {
    const baseRef = await resolveBaseRef(opts.dir, opts.remote, opts.base);
    if (baseRef) {
      const countBuf = await git(["rev-list", "--count", `${baseRef}..HEAD`], opts.dir);
      const ahead = countBuf ? Number(countBuf.toString("utf-8").trim()) : 0;
      if (!Number.isFinite(ahead) || ahead <= 0) {
        throw new WorktreeError("no changes to ship in a merge/pull request", false);
      }
    } else {
      throw new WorktreeError("no changes to ship in a merge/pull request", false);
    }
  }

  const headBuf = await git(["rev-parse", "HEAD"], opts.dir);
  const commit = headBuf ? headBuf.toString("utf-8").trim() : "";

  const url = await remoteUrl(opts.dir, opts.remote);
  if (!url) throw new WorktreeError(`git remote '${opts.remote}' is not configured`, false);
  assertSafeRemoteUrl(url);
  const env = gitAuthEnv(url, opts.auth);

  await runGit(
    opts.dir,
    ["push", "--no-verify", "-u", "--", opts.remote, `HEAD:refs/heads/${opts.branch}`],
    {
      env,
      timeoutMs: 60_000,
      signal: opts.signal,
      token,
    },
  );

  return { commit, committed };
}

/**
 * Remove a feature's worktree directory (strictly inside `worktreesRoot`), prune git metadata,
 * and delete its local `luxebots/*` branch. Refuses paths outside `worktreesRoot` or unmanaged branches.
 */
export async function removeWorktree(
  repo: string,
  worktreesRoot: string,
  dir: string,
  branch?: string | null,
): Promise<void> {
  assertConfinedWorktreeDir(worktreesRoot, dir, repo);
  if (branch) assertManagedBranch(branch);

  if (isDir(dir)) {
    await git([...SAFE_GIT_FLAGS, "worktree", "remove", "--force", "--", dir], repo);
    if (isDir(dir) && !lstatSync(dir).isSymbolicLink()) {
      assertConfinedWorktreeDir(worktreesRoot, dir, repo);
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // best-effort cleanup
      }
    }
  }
  await git([...SAFE_GIT_FLAGS, "worktree", "prune"], repo);
  if (branch) {
    await git([...SAFE_GIT_FLAGS, "branch", "-D", "--", branch], repo);
  }
}
