/**
 * Per-feature git worktree lifecycle: branch naming, isolated worktree creation + optional setup,
 * idempotent commit + token-safe push via GIT_CONFIG_* env vars (never touching .git/config or
 * argv), and best-effort cleanup.
 */
import { mkdirSync, rmSync } from "node:fs";
import path from "node:path";
import type { GitProvider } from "../core/wire.ts";
import { scrubToken } from "../integrations/git_host.ts";
import { isAbort } from "../std/aio.ts";
import { errorText, isDir, isFile, which } from "../std/compat.ts";
import { exec } from "../std/proc.ts";
import { git } from "./repo.ts";

const MAX_BRANCH_LEN = 48;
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

/** Build env for git remote calls: disables prompts and injects HTTPS Basic auth without touching .git/config. */
export function gitAuthEnv(
  url: string | null,
  auth?: PushAuth | null,
  baseEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...baseEnv, GIT_TERMINAL_PROMPT: "0" };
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
  const out = await git(["config", "--get", `remote.${remote}.url`], repo);
  if (out === null) return null;
  const trimmed = out.toString("utf-8").trim();
  return trimmed === "" ? null : trimmed;
}

/** Determine the default base branch: remote HEAD, else current branch, else `"main"`. */
export async function defaultBase(repo: string, remote = "origin"): Promise<string> {
  const sym = await git(["symbolic-ref", "--quiet", `refs/remotes/${remote}/HEAD`], repo);
  if (sym !== null) {
    const ref = sym.toString("utf-8").trim();
    const prefix = `refs/remotes/${remote}/`;
    if (ref.startsWith(prefix) && ref.length > prefix.length) return ref.slice(prefix.length);
  }
  const head = await git(["rev-parse", "--abbrev-ref", "HEAD"], repo);
  if (head !== null) {
    const branch = head.toString("utf-8").trim();
    if (branch && branch !== "HEAD") return branch;
  }
  return "main";
}

function programIn(dir: string, name: string): string | null {
  if (name.includes("/") || name.includes("\\")) {
    for (const ext of ["", ".exe", ".cmd", ".bat"]) {
      const p = path.resolve(dir, name + ext);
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
  let res: { code: number | null; output: string };
  try {
    res = await exec(gitExe, ["-C", cwd, ...args], {
      env: opts.env,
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
 * Create an isolated git worktree at `opts.dir` on `opts.branch` starting from `opts.remote`/`opts.base`
 * (falling back to local `base` or `HEAD` if fetch fails), then run optional `setup` command inside it.
 */
export async function createWorktree(opts: {
  repo: string;
  dir: string;
  branch: string;
  base: string;
  remote: string;
  auth?: PushAuth | null;
  setup?: readonly string[] | null;
  setupTimeoutS?: number;
  signal?: AbortSignal;
}): Promise<{ fetched: boolean; note: string | null }> {
  mkdirSync(path.dirname(opts.dir), { recursive: true });
  const url = await remoteUrl(opts.repo, opts.remote);
  const env = gitAuthEnv(url, opts.auth);

  let fetched = false;
  let note: string | null = null;
  if (url) {
    try {
      await runGit(opts.repo, ["fetch", opts.remote, opts.base], {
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
  await runGit(opts.repo, ["worktree", "add", "-B", opts.branch, opts.dir, startPoint], {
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
 * Stage, commit (when dirty), verify at least one commit ahead of base, and push `branch` to `remote`.
 * Idempotent on retry after a previous commit or push: if clean and already ahead of base, skips commit
 * and pushes again.
 */
export async function commitAndPush(opts: {
  dir: string;
  branch: string;
  base: string;
  remote: string;
  message: string;
  auth?: PushAuth | null;
  signal?: AbortSignal;
}): Promise<{ commit: string; committed: boolean }> {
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
    commitArgs.push("commit", "-m", opts.message);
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
  const env = gitAuthEnv(url, opts.auth);

  await runGit(opts.dir, ["push", "-u", opts.remote, `HEAD:refs/heads/${opts.branch}`], {
    env,
    timeoutMs: 60_000,
    signal: opts.signal,
    token,
  });

  return { commit, committed };
}

/** Remove a feature's worktree directory, prune git worktree metadata, and delete its local branch. Idempotent. */
export async function removeWorktree(
  repo: string,
  dir: string,
  branch?: string | null,
): Promise<void> {
  if (isDir(dir)) {
    await git(["worktree", "remove", "--force", dir], repo);
    if (isDir(dir)) {
      try {
        rmSync(dir, { recursive: true, force: true });
      } catch {
        // best-effort cleanup
      }
    }
  }
  await git(["worktree", "prune"], repo);
  if (branch) {
    await git(["branch", "-D", branch], repo);
  }
}
