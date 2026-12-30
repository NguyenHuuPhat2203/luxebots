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
import { type PushAuth, scrubToken } from "../integrations/git_contract.ts";
import { PROVIDERS } from "../integrations/git_host.ts";
import { isAbort } from "../std/aio.ts";
import { errorText, isDir, isFile, relativeTo, resolveReal, which } from "../std/compat.ts";
import { runToEnd } from "../std/proc.ts";
import { gitOutput, isSafeRef, isSafeRemote } from "./repo.ts";

const MAX_BRANCH_CHARS: number = 48;
const MAX_RUN_TAG_CHARS: number = 8;
const GIT_TIMEOUT_MS: number = 60_000;
const FETCH_TIMEOUT_MS: number = 120_000;
const DEFAULT_SETUP_TIMEOUT_S: number = 300;
const GIT_ERROR_TAIL_CHARS: number = 400;
const SETUP_ERROR_TAIL_CHARS: number = 500;
const MERGE_TREE_CONFLICT_EXIT: number = 1;
const MANAGED_BRANCH: RegExp = /^luxebots\/[a-z0-9][a-z0-9-]*$/;
const LOCAL_ONLY_RESEARCH_BRANCH: RegExp = /^autoresearch\/[a-z0-9][a-z0-9-]*$/;
const OBJECT_ID_LINE: RegExp = /^[0-9a-f]{40,64}$/m;
const OBJECT_ID: RegExp = /^[0-9a-f]{40,64}$/;
const NO_HOOKS: string = process.platform === "win32" ? "NUL" : "/dev/null";
const UNQUOTED_PATHS: string = "core.quotepath=false";
const SAFE_GIT_FLAGS: readonly string[] = [
  "-c",
  "protocol.ext.allow=never",
  "-c",
  "core.fsmonitor=false",
  "-c",
  `core.hooksPath=${NO_HOOKS}`,
  "-c",
  UNQUOTED_PATHS,
];
const ALLOWED_PROTOCOLS: string = "https:ssh:file";
const PROMPTLESS_GIT_ENV: Readonly<Record<string, string>> = {
  GIT_TERMINAL_PROMPT: "0",
  GCM_INTERACTIVE: "never",
};
const CONFIG_KEYS_THAT_RUN_OR_REDIRECT: readonly RegExp[] = [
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
const TRANSIENT_GIT_FAILURE: RegExp =
  /Could not resolve host|Connection timed out|Connection refused|Failed to connect|The requested URL returned error: 5|RPC failed|timed out|Temporary failure in name resolution|Recv failure|SSL_ERROR_SYSCALL|Remote end hung up/i;

let foundGitProgram: string | null = null;

export class WorktreeError extends Error {
  override name: string = "WorktreeError";
  readonly transient: boolean = false;
  readonly output: string;

  constructor(message: string, options: { readonly output?: string } = {}) {
    super(message);
    this.output = options.output ?? "";
  }
}

export class RemoteUnreachableError extends WorktreeError {
  override name: string = "Unreachable";
  override readonly transient: boolean = true;
}

export interface GitWriteOptions {
  readonly env?: NodeJS.ProcessEnv;
  readonly timeoutMs?: number;
  readonly signal?: AbortSignal;
  readonly token?: string;
  readonly okExitCodes?: readonly number[];
}

interface SandboxedDir {
  readonly worktreesRoot: string;
  readonly dir: string;
  readonly repo?: string;
}

interface RemoteSource {
  readonly url: string;
  readonly auth?: PushAuth | null;
  readonly remote: string;
  readonly signal?: AbortSignal;
}

interface LocalWorktreeRequest {
  readonly repo: string;
  readonly worktreesRoot: string;
  readonly dir: string;
  readonly branch: string;
  readonly setup?: readonly string[] | null;
  readonly setupTimeoutS?: number;
  readonly signal?: AbortSignal;
}

interface WorktreeRequest extends LocalWorktreeRequest, RemoteSource {
  readonly base: string;
  readonly from?: string;
}

interface MergeBaseRequest extends RemoteSource {
  readonly worktreesRoot: string;
  readonly dir: string;
  readonly base: string;
}

interface CommitRequest {
  readonly worktreesRoot: string;
  readonly dir: string;
  readonly message: string;
  readonly signal?: AbortSignal;
}

interface ShipRequest extends CommitRequest, RemoteSource {
  readonly branch: string;
  readonly base: string;
}

interface AheadOfBase {
  readonly dir: string;
  readonly base: string;
  readonly remote: string;
}

function slugify(text: string): string {
  return text
    .normalize("NFD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replaceAll("đ", "d")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

export function makeBranchName(featureId: string, runTag: string, title?: string): string {
  const feature: string = slugify(featureId) || "feature";
  const tag: string =
    runTag
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "")
      .slice(0, MAX_RUN_TAG_CHARS) || "0000";
  const prefix: string = `luxebots/${feature}-${tag}`;
  const slug: string = title ? slugify(title) : "";
  const full: string = slug ? `${prefix}-${slug}` : prefix;
  return full.slice(0, MAX_BRANCH_CHARS).replace(/-+$/, "");
}

function assertManagedBranch(branch: string): void {
  if (!MANAGED_BRANCH.test(branch) || branch.length > MAX_BRANCH_CHARS) {
    throw new WorktreeError(`refusing unmanaged git branch: ${branch}`);
  }
}

function assertLocalBranch(branch: string): void {
  if (!LOCAL_ONLY_RESEARCH_BRANCH.test(branch)) assertManagedBranch(branch);
}

function assertSafeRemote(remote: string): void {
  if (!isSafeRemote(remote)) throw new WorktreeError(`refusing unsafe git remote name: ${remote}`);
}

function assertSafeRefName(ref: string, label: string): void {
  if (!isSafeRef(ref)) throw new WorktreeError(`refusing unsafe git ${label}: ${ref}`);
}

export function assertSafeRemoteUrl(url: string): void {
  const trimmed: string = url.trim();
  if (!trimmed || trimmed.startsWith("-") || /^ext::/i.test(trimmed)) {
    throw new WorktreeError("refusing unsafe git remote URL");
  }
}

function assertOutsideRepo(realDir: string, repo: string, dir: string): void {
  const realRepo: string = resolveReal(repo);
  if (relativeTo(realRepo, realDir) !== null || relativeTo(realDir, realRepo) !== null) {
    throw new WorktreeError(`refusing worktree path overlapping main repository: ${dir}`);
  }
}

function assertConfinedWorktreeDir({ worktreesRoot, dir, repo }: SandboxedDir): void {
  if (!worktreesRoot || !dir) {
    throw new WorktreeError("worktree directory and sandbox root are required");
  }
  if (lstatSync(dir, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new WorktreeError(`refusing symlinked worktree path: ${dir}`);
  }
  const realDir: string = resolveReal(dir);
  const fromRoot: string | null = relativeTo(resolveReal(worktreesRoot), realDir);
  if (fromRoot === null || fromRoot === "." || fromRoot.includes("/")) {
    throw new WorktreeError(`refusing worktree path outside sandbox root: ${dir}`);
  }
  if (repo) assertOutsideRepo(realDir, repo, dir);
}

function readyMarkerOf(dir: string): string {
  return `${path.resolve(dir)}.ready`;
}

export function isWorktreeReady(dir: string): boolean {
  return existsSync(path.join(dir, ".git")) && existsSync(readyMarkerOf(dir));
}

function isSetupSecret(name: string): boolean {
  return (
    name === "GIT_CONFIG_COUNT" ||
    name === "ANTHROPIC_API_KEY" ||
    name === "CLAUDE_CODE_OAUTH_TOKEN" ||
    name.startsWith("GIT_CONFIG_KEY_") ||
    name.startsWith("GIT_CONFIG_VALUE_")
  );
}

function setupEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env, GIT_TERMINAL_PROMPT: "0" };
  for (const name of Object.keys(env)) {
    if (isSetupSecret(name)) delete env[name];
  }
  return env;
}

function withPromptlessGit(base: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  const ours: string[] = ALLOWED_PROTOCOLS.split(":");
  const theirs: string[] | undefined = base.GIT_ALLOW_PROTOCOL?.split(":");
  const allowed: string[] =
    theirs === undefined ? ours : ours.filter((protocol) => theirs.includes(protocol));
  return { ...base, ...PROMPTLESS_GIT_ENV, GIT_ALLOW_PROTOCOL: allowed.join(":") };
}

export function gitAuthEnv(
  url: string | null,
  auth?: PushAuth | null,
  baseEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = withPromptlessGit(baseEnv);
  if (auth?.token && url && /^https:\/\//i.test(url.trim())) {
    const user: string = PROVIDERS[auth.provider].pushUser;
    const basic: string = Buffer.from(`${user}:${auth.token}`, "utf-8").toString("base64");
    const baseUrl: string = auth.baseUrl.replace(/\/+$/, "");
    env.GIT_CONFIG_COUNT = "1";
    env.GIT_CONFIG_KEY_0 = `http.${baseUrl}.extraHeader`;
    env.GIT_CONFIG_VALUE_0 = `Authorization: Basic ${basic}`;
  }
  return env;
}

export function readGit(args: readonly string[], cwd: string): Promise<Buffer | null> {
  return gitOutput([...SAFE_GIT_FLAGS, ...args], cwd);
}

async function printedLine(args: readonly string[], cwd: string): Promise<string | null> {
  const output: Buffer | null = await readGit(args, cwd);
  return output === null ? null : output.toString("utf-8").trim();
}

async function nulSeparated(args: readonly string[], cwd: string): Promise<string[] | null> {
  const output: Buffer | null = await readGit(args, cwd);
  return output === null ? null : output.toString("utf-8").split("\0").filter(Boolean);
}

export function porcelainStatus(dir: string, args: readonly string[]): Promise<string[] | null> {
  return nulSeparated(
    ["--literal-pathspecs", "status", "--porcelain", "-z", "--no-renames", ...args],
    dir,
  );
}

export async function assertRepoConfigSafe(cwd: string): Promise<void> {
  const output: Buffer | null = await readGit(["config", "--local", "--name-only", "--list"], cwd);
  if (output === null) throw new WorktreeError(`cannot read the repo's git config in ${cwd}`);
  const risky: string[] = output
    .toString("utf-8")
    .split(/\r?\n/)
    .filter(
      (key) =>
        key !== "" &&
        CONFIG_KEYS_THAT_RUN_OR_REDIRECT.some((pattern) => pattern.test(key.toLowerCase())),
    );
  if (risky.length === 0) return;
  throw new WorktreeError(
    `the repo's own git config (.git/config) sets ${[...new Set(risky)].join(", ")}: git would run a program or send a request elsewhere for it, so luxebots runs no git here. Move it to your global git config, or remove it`,
  );
}

export async function remoteUrl(repo: string, remote: string = "origin"): Promise<string | null> {
  if (!isSafeRemote(remote)) return null;
  return (await printedLine(["config", "--get", `remote.${remote}.url`], repo)) || null;
}

async function remoteHeadBranch(repo: string, remote: string): Promise<string | null> {
  if (!isSafeRemote(remote)) return null;
  const prefix: string = `refs/remotes/${remote}/`;
  const ref: string | null = await printedLine(["symbolic-ref", "--quiet", `${prefix}HEAD`], repo);
  return ref?.startsWith(prefix) && ref.length > prefix.length ? ref.slice(prefix.length) : null;
}

export async function defaultBase(repo: string, remote: string = "origin"): Promise<string> {
  const onRemote: string | null = await remoteHeadBranch(repo, remote);
  if (onRemote !== null) return onRemote;
  const branch: string | null = await printedLine(["rev-parse", "--abbrev-ref", "HEAD"], repo);
  return branch && branch !== "HEAD" ? branch : "main";
}

function assertSafeSetupPath(dir: string, name: string): void {
  if (!name.includes("/") && !name.includes("\\")) return;
  const realDir: string = resolveReal(dir);
  if (relativeTo(realDir, resolveReal(path.resolve(realDir, name))) === null) {
    throw new WorktreeError(`worktree setup path escapes worktree directory: ${name}`);
  }
}

function programInside(dir: string, name: string): string | null {
  assertSafeSetupPath(dir, name);
  const realDir: string = resolveReal(dir);
  for (const extension of ["", ".exe", ".cmd", ".bat"]) {
    const candidate: string = path.resolve(realDir, name + extension);
    if (relativeTo(realDir, resolveReal(candidate)) === null) {
      throw new WorktreeError(`worktree setup path escapes worktree directory: ${name}`);
    }
    if (isFile(candidate)) return candidate;
  }
  return null;
}

function setupProgram(dir: string, name: string): string | null {
  return name.includes("/") || name.includes("\\") ? programInside(dir, name) : which(name);
}

function gitProgram(): string {
  if (foundGitProgram !== null && isFile(foundGitProgram)) return foundGitProgram;
  foundGitProgram = which("git");
  if (foundGitProgram === null) throw new WorktreeError("git is not installed");
  return foundGitProgram;
}

function failureOf(printed: string, message: string): WorktreeError {
  const Failure: typeof WorktreeError = TRANSIENT_GIT_FAILURE.test(printed)
    ? RemoteUnreachableError
    : WorktreeError;
  return new Failure(message, { output: printed });
}

function spawnFailure(error: unknown, command: string, token: string): unknown {
  if (isAbort(error)) return error;
  if (error instanceof Error && error.name === "TimeoutError") {
    return new RemoteUnreachableError(`git ${command} timed out`);
  }
  const message: string = scrubToken(errorText(error), token);
  return failureOf(message, `git ${command} failed: ${message}`);
}

export async function gitWrite(
  cwd: string,
  args: readonly string[],
  options: GitWriteOptions = {},
): Promise<string> {
  const program: string = gitProgram();
  const command: string =
    args.find((argument, index) => !argument.startsWith("-") && args[index - 1] !== "-c") ?? "";
  const token: string = options.token ?? "";
  let result: { readonly exitCode: number | null; readonly output: string };
  try {
    result = await runToEnd(program, ["-C", cwd, ...SAFE_GIT_FLAGS, ...args], {
      env: withPromptlessGit(options.env ?? process.env),
      timeoutMs: options.timeoutMs ?? GIT_TIMEOUT_MS,
      signal: options.signal,
    });
  } catch (error) {
    throw spawnFailure(error, command, token);
  }
  if (result.exitCode !== null && (options.okExitCodes ?? [0]).includes(result.exitCode)) {
    return result.output;
  }
  const cleaned: string = scrubToken(result.output.trim(), token);
  const tail: string = cleaned.slice(-GIT_ERROR_TAIL_CHARS);
  throw failureOf(
    cleaned,
    `git ${command} failed${tail ? `: ${tail}` : ` (exit ${result.exitCode})`}`,
  );
}

export async function resolveBaseRef(
  cwd: string,
  remote: string,
  base: string,
): Promise<string | null> {
  const ref: string = `refs/remotes/${remote}/${base}`;
  return (await readGit(["rev-parse", "--verify", "-q", ref], cwd)) !== null ? ref : null;
}

async function isAhead({ dir, remote, base }: AheadOfBase): Promise<boolean> {
  const baseRef: string | null = await resolveBaseRef(dir, remote, base);
  if (!baseRef) return false;
  return Number(await printedLine(["rev-list", "--count", `${baseRef}..HEAD`], dir)) > 0;
}

async function isMerging(cwd: string): Promise<boolean> {
  return (await readGit(["rev-parse", "--verify", "-q", "MERGE_HEAD"], cwd)) !== null;
}

export async function unmergedFiles(cwd: string): Promise<string[]> {
  return (await nulSeparated(["diff", "--name-only", "--diff-filter=U", "-z"], cwd)) ?? [];
}

export function filesWithConflictMarkers(dir: string, files: readonly string[]): string[] {
  return files.filter((file) => {
    const filePath: string = path.join(dir, file);
    return isFile(filePath) && /^(?:<{7}|>{7}) /m.test(readFileSync(filePath, "utf-8"));
  });
}

export async function identityFlags(dir: string): Promise<string[]> {
  const printed: string | null = await printedLine(
    ["config", "--get-regexp", "^user\\.(name|email)$"],
    dir,
  );
  const configured: Map<string, string> = new Map();
  for (const line of (printed ?? "").split("\n")) {
    const [key = "", ...value] = line.trim().split(" ");
    configured.set(key, value.join(" ").trim());
  }
  const flags: string[] = [];
  if (!configured.get("user.name")) flags.push("-c", "user.name=luxebots");
  if (!configured.get("user.email")) flags.push("-c", "user.email=luxebots@local");
  return flags;
}

async function isDirty(dir: string): Promise<boolean> {
  return ((await porcelainStatus(dir, []))?.length ?? 0) > 0;
}

async function commitIfDirty(
  dir: string,
  message: string,
  options: GitWriteOptions,
): Promise<boolean> {
  await gitWrite(dir, ["add", "-A"], options);
  if (!(await isDirty(dir)) && !(await isMerging(dir))) return false;
  const args: string[] = [...(await identityFlags(dir)), "commit", "--no-verify", "-m", message];
  await gitWrite(dir, args, options);
  return true;
}

async function fetchBranch(cwd: string, source: RemoteSource, branch: string): Promise<string> {
  const ref: string = `refs/remotes/${source.remote}/${branch}`;
  await gitWrite(cwd, ["fetch", "--no-tags", "--", source.url, `+refs/heads/${branch}:${ref}`], {
    env: gitAuthEnv(source.url, source.auth),
    timeoutMs: FETCH_TIMEOUT_MS,
    signal: source.signal,
    token: source.auth?.token,
  });
  return ref;
}

export async function mergeBase(request: MergeBaseRequest): Promise<string[]> {
  const { dir, base, signal } = request;
  assertConfinedWorktreeDir({ worktreesRoot: request.worktreesRoot, dir });
  assertSafeRemote(request.remote);
  assertSafeRefName(base, "base branch");
  assertSafeRemoteUrl(request.url);
  await assertRepoConfigSafe(dir);
  if (await isMerging(dir)) return unmergedFiles(dir);
  const ref: string = await fetchBranch(dir, request, base);
  const merge: string[] = ["merge", "--no-verify", "--no-ff", "-m", `Merge ${base}`, ref];
  try {
    await gitWrite(dir, [...(await identityFlags(dir)), ...merge], { signal });
  } catch (error) {
    if (isAbort(error)) throw error;
    const conflicts: string[] = await unmergedFiles(dir);
    if (conflicts.length === 0) throw error;
    return conflicts;
  }
  return [];
}

async function runSetup(request: LocalWorktreeRequest): Promise<void> {
  const [name, ...args] = request.setup ?? [];
  if (name === undefined) return;
  const program: string | null = setupProgram(request.dir, name);
  if (program === null) throw new WorktreeError(`worktree setup not found: ${name}`);
  try {
    const done = await runToEnd(program, args, {
      cwd: request.dir,
      env: setupEnv(),
      timeoutMs: (request.setupTimeoutS ?? DEFAULT_SETUP_TIMEOUT_S) * 1000,
      signal: request.signal,
    });
    if (done.exitCode !== 0) {
      const tail: string = done.output.trim().slice(-SETUP_ERROR_TAIL_CHARS);
      throw new WorktreeError(
        `worktree setup failed (exit ${done.exitCode})${tail ? `: ${tail}` : ""}`,
      );
    }
  } catch (error) {
    if (isAbort(error) || error instanceof WorktreeError) throw error;
    throw new WorktreeError(`worktree setup failed: ${errorText(error)}`);
  }
}

function assertWorktreeRequest(request: LocalWorktreeRequest): void {
  const { worktreesRoot, dir, repo } = request;
  assertConfinedWorktreeDir({ worktreesRoot, dir, repo });
  assertConfinedWorktreeDir({ worktreesRoot, dir: readyMarkerOf(dir) });
  const name: string | undefined = request.setup?.[0];
  if (name !== undefined) assertSafeSetupPath(dir, name);
}

async function clearHalfMadeWorktree(request: LocalWorktreeRequest): Promise<void> {
  mkdirSync(request.worktreesRoot, { recursive: true });
  rmSync(readyMarkerOf(request.dir), { force: true });
  rmSync(request.dir, { recursive: true, force: true });
  await gitWrite(request.repo, ["worktree", "prune"], { signal: request.signal });
}

async function finishWorktree(request: LocalWorktreeRequest): Promise<void> {
  await runSetup(request);
  writeFileSync(readyMarkerOf(request.dir), "");
}

async function fetchStart(request: WorktreeRequest, start: string): Promise<string | null> {
  try {
    await fetchBranch(request.repo, request, start);
    return null;
  } catch (error) {
    if (isAbort(error)) throw error;
    if ((await resolveBaseRef(request.repo, request.remote, start)) === null) throw error;
    const why: string = scrubToken(errorText(error), request.auth?.token ?? "");
    return `fetch of ${start} failed, starting from the copy fetched before: ${why}`;
  }
}

async function addFromRemote(
  request: WorktreeRequest,
): Promise<{ fetched: boolean; note: string | null }> {
  assertSafeRemoteUrl(request.url);
  await assertRepoConfigSafe(request.repo);
  await clearHalfMadeWorktree(request);
  const start: string = request.from ?? request.base;
  const note: string | null = await fetchStart(request, start);
  const ref: string = `refs/remotes/${request.remote}/${start}`;
  await gitWrite(request.repo, ["worktree", "add", "-B", request.branch, "--", request.dir, ref], {
    env: gitAuthEnv(request.url, request.auth),
    signal: request.signal,
    token: request.auth?.token,
  });
  return { fetched: note === null, note };
}

export async function createWorktree(
  request: WorktreeRequest,
): Promise<{ fetched: boolean; note: string | null }> {
  assertWorktreeRequest(request);
  assertManagedBranch(request.branch);
  assertSafeRemote(request.remote);
  assertSafeRefName(request.base, "base branch");
  if (request.from) assertSafeRefName(request.from, "branch");
  if (isWorktreeReady(request.dir)) return { fetched: false, note: null };
  const added: { fetched: boolean; note: string | null } = existsSync(
    path.join(request.dir, ".git"),
  )
    ? { fetched: false, note: null }
    : await addFromRemote(request);
  await finishWorktree(request);
  return added;
}

export async function isRepoRoot(dir: string): Promise<boolean> {
  const output: Buffer | null = await readGit(
    ["rev-parse", "--is-inside-work-tree", "--show-prefix"],
    dir,
  );
  return output !== null && output.toString("utf-8") === "true\n\n";
}

async function addLocal(request: LocalWorktreeRequest): Promise<void> {
  const { repo, dir, branch, signal } = request;
  await clearHalfMadeWorktree(request);
  const kept: Buffer | null = await readGit(
    ["rev-parse", "--verify", "-q", `refs/heads/${branch}`],
    repo,
  );
  const target: string[] = kept === null ? ["-b", branch, "--", dir, "HEAD"] : ["--", dir, branch];
  await gitWrite(repo, ["worktree", "add", ...target], { signal });
}

export async function createLocalWorktree(request: LocalWorktreeRequest): Promise<void> {
  assertWorktreeRequest(request);
  assertLocalBranch(request.branch);
  if (isWorktreeReady(request.dir)) return;
  await assertRepoConfigSafe(request.repo);
  if (!existsSync(path.join(request.dir, ".git"))) await addLocal(request);
  await finishWorktree(request);
}

export async function commitAll(request: CommitRequest): Promise<string | null> {
  const { worktreesRoot, dir, message, signal } = request;
  assertConfinedWorktreeDir({ worktreesRoot, dir });
  await assertRepoConfigSafe(dir);
  if (!(await commitIfDirty(dir, message, { signal }))) return null;
  return committedHead(dir);
}

async function committedHead(dir: string): Promise<string> {
  const commit: string | null = await printedLine(["rev-parse", "HEAD"], dir);
  if (commit === null) throw new WorktreeError("cannot read the commit just made");
  return commit;
}

export function headOf(dir: string): Promise<string | null> {
  return printedLine(["rev-parse", "--verify", "-q", "HEAD"], dir);
}

export function branchOf(dir: string): Promise<string | null> {
  return printedLine(["symbolic-ref", "--short", "-q", "HEAD"], dir);
}

export async function uncommittedCount(dir: string): Promise<number> {
  return (await porcelainStatus(dir, []))?.length ?? 0;
}

async function printedObjectId(
  cwd: string,
  args: readonly string[],
  options: GitWriteOptions = {},
): Promise<string> {
  const printed: string = (await gitWrite(cwd, args, options)).replaceAll("\r", "");
  const found: RegExpExecArray | null = OBJECT_ID_LINE.exec(printed);
  if (found === null) throw new WorktreeError(`git ${args[0]} printed no object id`);
  return found[0];
}

interface Committer {
  readonly identity: readonly string[];
  readonly signal?: AbortSignal;
}

interface UnnamedCommit extends Committer {
  readonly tree: string;
  readonly parents: readonly string[];
  readonly message: string;
}

function commitTree(cwd: string, commit: UnnamedCommit): Promise<string> {
  const parents: string[] = commit.parents.flatMap((parent) => ["-p", parent]);
  const args: string[] = [
    ...commit.identity,
    "commit-tree",
    commit.tree,
    ...parents,
    "-m",
    commit.message,
  ];
  return printedObjectId(cwd, args, { signal: commit.signal });
}

async function seedIndexFromRepo(dir: string, index: string): Promise<void> {
  const printed: string | null = await printedLine(["rev-parse", "--git-path", "index"], dir);
  const own: string = printed === null ? "" : path.resolve(dir, printed);
  if (isFile(own)) copyFileSync(own, index);
}

async function snapshotCommit(dir: string, committer: Committer): Promise<string> {
  const { signal } = committer;
  const head: string | null = await headOf(dir);
  if (head === null) throw new WorktreeError("the folder has no commit yet");
  const temporary: string = mkdtempSync(path.join(tmpdir(), "luxebots-index-"));
  try {
    const index: string = path.join(temporary, "index");
    await seedIndexFromRepo(dir, index);
    const env: NodeJS.ProcessEnv = { ...process.env, GIT_INDEX_FILE: index };
    await gitWrite(dir, ["add", "-A"], { env, signal });
    const tree: string = await printedObjectId(dir, ["write-tree"], { env, signal });
    const headTree: string = await printedObjectId(dir, ["rev-parse", `${head}^{tree}`], {
      signal,
    });
    if (tree === headTree) return head;
    const message: string = "The folder as it was, not committed";
    return await commitTree(dir, { ...committer, tree, parents: [head], message });
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

interface ThreeWayMerge extends Committer {
  readonly base: string;
  readonly ours: string;
  readonly theirs: string;
}

async function mergeTrees(
  cwd: string,
  merge: ThreeWayMerge,
): Promise<{ tree: string; conflicts: string[] }> {
  const { base, ours, theirs, identity, signal } = merge;
  if (ours === base) return { tree: `${theirs}^{tree}`, conflicts: [] };
  const onBase = (side: string, message: string): Promise<string> =>
    commitTree(cwd, { tree: `${side}^{tree}`, parents: [base], message, identity, signal });
  const oursOnBase: string = await onBase(ours, "ours");
  const theirsOnBase: string = await onBase(theirs, "theirs");
  const output: string = await gitWrite(
    cwd,
    ["merge-tree", "--write-tree", "--name-only", "--no-messages", "-z", oursOnBase, theirsOnBase],
    { signal, okExitCodes: [0, MERGE_TREE_CONFLICT_EXIT] },
  );
  const [tree = "", ...conflicts] = output.split("\0").filter(Boolean);
  if (!OBJECT_ID.test(tree)) throw new WorktreeError(`git merge-tree: ${output}`);
  return { tree, conflicts };
}

interface WorktreeSync {
  readonly repo: string;
  readonly worktreesRoot: string;
  readonly dir: string;
  readonly from: string;
  readonly signal?: AbortSignal;
}

async function committedWork(sync: WorktreeSync): Promise<string> {
  assertConfinedWorktreeDir(sync);
  await assertRepoConfigSafe(sync.repo);
  const work: string | null = await headOf(sync.dir);
  if (work === null) throw new WorktreeError(`no commit in ${sync.dir}`);
  return work;
}

interface TreeChange {
  readonly before: string;
  readonly after: string;
  readonly signal?: AbortSignal;
}

async function applyWholeDifference(repo: string, change: TreeChange): Promise<void> {
  const temporary: string = mkdtempSync(path.join(tmpdir(), "luxebots-patch-"));
  try {
    const patch: string = path.join(temporary, "patch");
    const plain: string[] = [
      "--binary",
      "--full-index",
      "--no-renames",
      "--no-ext-diff",
      "--no-textconv",
    ];
    await gitWrite(repo, ["diff", ...plain, `--output=${patch}`, change.before, change.after], {
      signal: change.signal,
    });
    await gitWrite(repo, ["apply", "--whitespace=nowarn", "--", patch]);
  } finally {
    rmSync(temporary, { recursive: true, force: true });
  }
}

export async function bringBack(
  sync: WorktreeSync,
): Promise<{ files: string[]; conflicts: string[] }> {
  const work: string = await committedWork(sync);
  const { repo, from, signal } = sync;
  const committer: Committer = { identity: await identityFlags(repo), signal };
  const folder: string = await snapshotCommit(repo, committer);
  const { tree, conflicts } = await mergeTrees(repo, {
    ...committer,
    base: from,
    ours: folder,
    theirs: work,
  });
  if (conflicts.length > 0) return { files: [], conflicts };
  const files: string[] | null = await nulSeparated(
    ["diff", "--name-only", "--no-renames", "-z", folder, tree],
    repo,
  );
  if (files === null) throw new WorktreeError("git diff failed");
  if (files.length > 0) {
    await applyWholeDifference(repo, { before: folder, after: tree, signal });
  }
  return { files, conflicts };
}

export async function takeIn(sync: WorktreeSync): Promise<{ from: string; conflicts: string[] }> {
  const work: string = await committedWork(sync);
  const { repo, signal } = sync;
  const committer: Committer = { identity: await identityFlags(repo), signal };
  const from: string = await snapshotCommit(repo, committer);
  const { tree, conflicts } = await mergeTrees(repo, {
    ...committer,
    base: sync.from,
    ours: work,
    theirs: from,
  });
  const message: string = "Take in what changed in the folder";
  const merged: string = await commitTree(repo, {
    ...committer,
    tree,
    parents: [work, from],
    message,
  });
  await gitWrite(sync.dir, ["reset", "--hard", merged], { signal });
  return { from, conflicts };
}

export async function restoreWorktree(worktreesRoot: string, dir: string): Promise<void> {
  assertConfinedWorktreeDir({ worktreesRoot, dir });
  await assertRepoConfigSafe(dir);
  await gitWrite(dir, ["reset", "--hard", "HEAD"]);
  await gitWrite(dir, ["clean", "-fd"]);
}

export async function hasChanges(
  request: AheadOfBase & { readonly worktreesRoot: string },
): Promise<boolean> {
  assertConfinedWorktreeDir({ worktreesRoot: request.worktreesRoot, dir: request.dir });
  assertSafeRemote(request.remote);
  assertSafeRefName(request.base, "base branch");
  await assertRepoConfigSafe(request.dir);
  return (await isDirty(request.dir)) || (await isAhead(request));
}

export async function commitAndPush(
  request: ShipRequest,
): Promise<{ commit: string; committed: boolean }> {
  const { worktreesRoot, dir, url, signal } = request;
  assertConfinedWorktreeDir({ worktreesRoot, dir });
  assertManagedBranch(request.branch);
  assertSafeRemote(request.remote);
  assertSafeRefName(request.base, "base branch");
  assertSafeRemoteUrl(url);
  await assertRepoConfigSafe(dir);

  const marked: string[] = filesWithConflictMarkers(dir, await unmergedFiles(dir));
  if (marked.length > 0) {
    throw new WorktreeError(`conflict markers left in ${marked.join(", ")} (in ${dir})`);
  }
  const token: string = request.auth?.token ?? "";
  const committed: boolean = await commitIfDirty(dir, request.message, { signal, token });
  if (!committed && !(await isAhead(request))) {
    throw new WorktreeError("no changes to ship in a merge/pull request");
  }
  const commit: string = await committedHead(dir);
  await gitWrite(dir, ["push", "--no-verify", "--", url, `HEAD:refs/heads/${request.branch}`], {
    env: gitAuthEnv(url, request.auth),
    signal,
    token,
  });
  return { commit, committed };
}

async function isGitDone(cwd: string, args: readonly string[]): Promise<boolean> {
  try {
    await gitWrite(cwd, args);
    return true;
  } catch (error) {
    if (!(error instanceof WorktreeError)) throw error;
    return false;
  }
}

function removeFolderIfPossible(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true });
  } catch (error) {
    if (!(error instanceof Error && "code" in error)) throw error;
  }
}

async function removeWorktreeFolder(sandboxed: SandboxedDir & { repo: string }): Promise<void> {
  const { repo, dir } = sandboxed;
  if (!isDir(dir)) return;
  await isGitDone(repo, ["worktree", "remove", "--force", "--", dir]);
  if (isDir(dir) && !lstatSync(dir).isSymbolicLink()) {
    assertConfinedWorktreeDir(sandboxed);
    removeFolderIfPossible(dir);
  }
}

async function isBranchLeft(repo: string, branch: string): Promise<boolean> {
  if (await isGitDone(repo, ["branch", "-D", "--", branch])) return false;
  return (await readGit(["rev-parse", "--verify", "-q", `refs/heads/${branch}`], repo)) !== null;
}

export async function removeWorktree(
  repo: string,
  worktreesRoot: string,
  dir: string,
  branch?: string | null,
): Promise<{ leftBranch: boolean }> {
  assertConfinedWorktreeDir({ worktreesRoot, dir, repo });
  const marker: string = readyMarkerOf(dir);
  assertConfinedWorktreeDir({ worktreesRoot, dir: marker });
  if (branch) assertLocalBranch(branch);
  rmSync(marker, { force: true });
  await removeWorktreeFolder({ worktreesRoot, dir, repo });
  await isGitDone(repo, ["worktree", "prune"]);
  return { leftBranch: branch ? await isBranchLeft(repo, branch) : false };
}
