/**
 * What the human does with the branches of the project's folder from the Git pane: switch, make,
 * merge and delete one, commit, take a commit over or back, and fetch, pull and push. No agent comes here.
 * It is the human's git with the care of `worktree.ts`: a repo config that runs programs stops it,
 * hooks are off, the host's token travels in the environment only. Nothing is forced: git's own
 * refusal to write over files not committed stands, a push never replaces what the remote has, and
 * a merge that conflicts is taken back whole, so the folder is never left half done.
 */
import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { GitConfig } from "../core/git_config.ts";
import type { GitAct } from "../core/wire.ts";
import { errorText } from "../std/compat.ts";
import { isId, isRef, uncommittedFiles } from "./history.ts";
import { safeRef, safeRemote } from "./repo.ts";
import {
  assertRepoConfigSafe,
  assertSafeRemoteUrl,
  branchOf,
  gitAuthEnv,
  gitWrite,
  headOf,
  identityFlags,
  query,
  remoteUrl,
  unmerged,
  WorktreeError,
} from "./worktree.ts";

/** The hosts the human connected: whose token signs a fetch or a push in; null: none here. */
type ConnectedHosts = Pick<GitConfig, "resolve"> | null;

const NETWORK_MS = 180_000;
/** Files named in a refusal before the rest are counted. */
const NAMED = 5;

const HEADS = "refs/heads/";
const REMOTES = "refs/remotes/";

/** What is left in the git folder while a merge, a pick, a revert or a rebase waits to be finished. */
const UNDER_WAY = ["MERGE_HEAD", "CHERRY_PICK_HEAD", "REVERT_HEAD", "rebase-merge", "rebase-apply"];

/** The acts that change the files of the folder: not while somebody works in it. */
export const movesFiles = (a: GitAct): boolean =>
  !["fetch", "push", "delete"].includes(a.do) && !(a.do === "create" && !a.go);

const namedFiles = (files: readonly string[]): string =>
  files.slice(0, NAMED).join(", ") +
  (files.length > NAMED ? ` and ${files.length - NAMED} more` : "");

/** What git refused, for a human. */
function refusal(e: unknown): Error {
  if (!(e instanceof WorktreeError)) return e instanceof Error ? e : new Error(errorText(e));
  const said = e.output;
  const over = /would be (?:overwritten|removed) by \w+:\r?\n((?:\t.*(?:\r?\n|$))+)/.exec(said);
  if (over) {
    const files = over[1].split(/\r?\n/).flatMap((l) => l.trim() || []);
    return new WorktreeError(
      `${namedFiles(files)} ${files.length === 1 ? "has" : "have"} changes you have not committed, and this would write over them: commit them or put them back first`,
    );
  }
  if (/non-fast-forward|fetch first/.test(said))
    return new WorktreeError("the remote has commits you do not have: pull first, then push");
  if (/could not read Username|Authentication failed|Permission denied|terminal prompts/.test(said))
    return new WorktreeError(
      "the git host did not accept the sign-in: connect it in Settings › Connections, or sign in with git on this machine",
    );
  return e;
}

class FolderGit {
  private readonly dir: string;
  private readonly hosts: ConnectedHosts;

  constructor(dir: string, hosts: ConnectedHosts) {
    this.dir = dir;
    this.hosts = hosts;
  }

  /** git in the repo, its messages in English (`refusal` reads them). */
  private run(args: string[], opts: Parameters<typeof gitWrite>[2] = {}): Promise<string> {
    const env = { ...(opts.env ?? process.env), LC_ALL: "C" };
    return gitWrite(this.dir, args, { ...opts, env });
  }

  private async lines(args: string[]): Promise<string[]> {
    const out = await query(args, this.dir);
    return (out?.toString("utf-8") ?? "").split(/\r?\n/).filter(Boolean);
  }

  private async has(ref: string): Promise<boolean> {
    return (await query(["show-ref", "--verify", "--quiet", ref], this.dir)) !== null;
  }

  private async known(ref: string): Promise<void> {
    if (!isRef(ref) || !(await this.has(ref)))
      throw new WorktreeError(`there is no branch ${shortRefName(ref)} any more`);
  }

  private async on(): Promise<string> {
    const branch = await branchOf(this.dir);
    if (branch === null) throw new WorktreeError("the folder is on no branch: switch to one first");
    return branch;
  }

  /** Where `branch` is pushed to and pulled from: what it follows, else a branch of its name on `origin` (or the only remote). */
  private async upstream(
    branch: string,
  ): Promise<{ remote: string; name: string; follows: boolean }> {
    const [remote] = await this.lines(["config", "--get", `branch.${branch}.remote`]);
    const [merge] = await this.lines(["config", "--get", `branch.${branch}.merge`]);
    if (remote && remote !== "." && safeRemote(remote) && merge?.startsWith(HEADS))
      return { remote, name: merge.slice(HEADS.length), follows: true };
    const all = (await this.lines(["remote"])).filter(safeRemote);
    const to = all.includes("origin") ? "origin" : all.length === 1 ? all[0] : null;
    if (to === null)
      throw new WorktreeError(
        all.length === 0
          ? "this project has no remote: it is on this machine only"
          : `${branch} follows no remote branch, and there is more than one remote`,
      );
    return { remote: to, name: branch, follows: false };
  }

  /** `args` (a fetch or a push) as the human signs in to `remote`: the connected host's token, else what their git keeps. */
  private async reach(remote: string, args: string[]): Promise<void> {
    const url = await remoteUrl(this.dir, remote);
    if (url === null) throw new WorktreeError(`the remote ${remote} has no address`);
    assertSafeRemoteUrl(url);
    const at = this.hosts?.resolve(url) ?? null;
    await this.run(args, {
      env: gitAuthEnv(url, at?.auth),
      timeoutMs: NETWORK_MS,
      token: at?.auth.token,
    });
  }

  async fetch(): Promise<string> {
    const remotes = (await this.lines(["remote"])).filter(safeRemote);
    if (remotes.length === 0)
      throw new WorktreeError("this project has no remote: it is on this machine only");
    for (const r of remotes)
      await this.reach(r, ["fetch", "--prune", "--recurse-submodules=no", r]);
    return `up to date with ${remotes.join(", ")}`;
  }

  async pull(): Promise<string> {
    const branch = await this.on();
    const { remote, name, follows } = await this.upstream(branch);
    if (!follows) throw new WorktreeError(`${branch} follows no remote branch: push it first`);
    await this.reach(remote, ["fetch", "--prune", "--recurse-submodules=no", remote]);
    const from = `${REMOTES}${remote}/${name}`;
    if (!(await this.has(from)))
      throw new WorktreeError(`${remote} has no branch ${name} any more`);
    const was = await headOf(this.dir);
    try {
      await this.run(["merge", "--ff-only", from]);
    } catch (e) {
      if (!(e instanceof WorktreeError) || !/fast-forward/.test(e.output)) throw e;
      throw new WorktreeError(
        `${branch} and ${shortRefName(from)} both have new commits: merge ${shortRefName(from)} into ${branch} (under Branches)`,
      );
    }
    const n = await this.lines(["rev-list", "--count", `${was}..HEAD`]);
    return n[0] === "0"
      ? `${branch} has everything ${shortRefName(from)} has`
      : `${branch} took ${commits(n[0])} from ${shortRefName(from)}`;
  }

  async push(): Promise<string> {
    const branch = await this.on();
    const { remote, name, follows } = await this.upstream(branch);
    await this.reach(remote, [
      "push",
      "--no-verify",
      "--recurse-submodules=no",
      ...(follows ? [] : ["--set-upstream"]),
      remote,
      `${HEADS}${branch}:${HEADS}${name}`,
    ]);
    return `pushed ${branch} to ${remote}/${name}`;
  }

  async switch(ref: string): Promise<string> {
    await this.known(ref);
    if (ref.startsWith(HEADS)) {
      await this.run(["switch", "--no-guess", shortRefName(ref)]);
      return `your folder is on ${shortRefName(ref)}`;
    }
    if (!ref.startsWith(REMOTES)) throw new WorktreeError("only a branch can be switched to");
    const name = shortRefName(ref).slice(shortRefName(ref).indexOf("/") + 1);
    if (await this.has(HEADS + name)) await this.run(["switch", "--no-guess", name]);
    else await this.run(["switch", "--track", "-c", name, shortRefName(ref)]);
    return `your folder is on ${name}`;
  }

  async create(name: string, from: string, go: boolean): Promise<string> {
    if (!safeRef(name) || name === "HEAD" || name.startsWith("refs/"))
      throw new WorktreeError(`${name || "an empty name"} cannot be a branch's name`);
    if (!isId(from)) await this.known(from);
    if (await this.has(HEADS + name)) throw new WorktreeError(`there is a branch ${name} already`);
    await this.run(
      go ? ["switch", "--no-track", "-c", name, from] : ["branch", "--no-track", name, from],
    );
    return go ? `made ${name}, and your folder is on it` : `made ${name}`;
  }

  async delete(ref: string, sure: boolean): Promise<string> {
    await this.known(ref);
    if (!ref.startsWith(HEADS)) throw new WorktreeError("only a branch on this machine is deleted");
    const name = shortRefName(ref);
    const others = ["--not", `--exclude=${name}`, "--branches", "--remotes", "--tags"];
    const [only] = await this.lines(["rev-list", "--count", ref, ...others]);
    if (only !== "0" && !sure) throw new OnlyHere(name, Number(only));
    const [id] = await this.lines(["rev-parse", "--short", ref]);
    await this.run(["branch", "-D", name]);
    return `deleted ${name} (it was at ${id})`;
  }

  async merge(ref: string): Promise<string> {
    await this.known(ref);
    const branch = await this.on();
    const message = `Merge branch '${shortRefName(ref)}' into ${branch}`;
    const done = await this.join(["merge", "--no-verify", "-m", message, ref], shortRefName(ref));
    return done
      ? `merged ${shortRefName(ref)} into ${branch}`
      : `${branch} has everything ${shortRefName(ref)} has`;
  }

  async apply(what: "pick" | "revert", id: string): Promise<string> {
    const [at] = isId(id) ? await this.lines(["log", "-1", "--format=%h %P", id, "--"]) : [];
    if (at === undefined) throw new WorktreeError("there is no such commit any more");
    const [name, ...parents] = at.split(" ");
    const branch = await this.on();
    const own = parents.length > 1 ? ["-m", "1"] : []; // a merge: what it brought in
    const verb = what === "pick" ? ["cherry-pick"] : ["revert", "--no-edit"];
    const done = await this.join([...verb, ...own, id], name);
    if (!done)
      throw new WorktreeError(`${branch} would not change: ${name} makes no difference here`);
    return what === "pick" ? `copied ${name} onto ${branch}` : `${branch} takes ${name} back`;
  }

  /** `args` on `files`, whose names go in a file of their own: a command line has no room for thousands. */
  private async onFiles(args: string[], files: readonly string[]): Promise<void> {
    const dir = mkdtempSync(path.join(tmpdir(), "luxebots-files-"));
    try {
      const names = path.join(dir, "names");
      writeFileSync(names, files.join("\0"));
      await this.run([...args, `--pathspec-from-file=${names}`, "--pathspec-file-nul"], {
        env: { ...process.env, GIT_LITERAL_PATHSPECS: "1" },
      });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }

  async commit(message: string, files: readonly string[]): Promise<string> {
    const said = message.trim();
    if (said === "") throw new WorktreeError("say in a few words what the commit is for");
    const open = new Map((await uncommittedFiles(this.dir)).map((f) => [f.file, f.status]));
    const gone = files.filter((f) => !open.has(f));
    if (gone.length > 0)
      throw new WorktreeError(`${namedFiles(gone)}: nothing to commit there any more`);
    if (files.length === 0) throw new WorktreeError("choose at least one file");
    const fresh = files.filter((f) => open.get(f) === "added"); // git commits by name only what it knows
    if (fresh.length > 0) await this.onFiles(["add"], fresh);
    const own = [...(await identityFlags(this.dir)), "commit", "--no-verify", "--only"];
    await this.onFiles([...own, "--cleanup=whitespace", "-m", said], files);
    const n = `${files.length} file${files.length === 1 ? "" : "s"}`;
    return `committed ${n} on ${(await branchOf(this.dir)) ?? "no branch"}`;
  }

  /** `args` (a merge, a cherry-pick, a revert) -> whether a commit came of it. One that conflicts, or ends with nothing to commit, is taken back. */
  private async join(args: string[], what: string): Promise<boolean> {
    const was = await headOf(this.dir);
    try {
      await this.run([...(await identityFlags(this.dir)), ...args]);
    } catch (e) {
      const files = await unmerged(this.dir);
      if (await this.underWay()) await this.run([args[0], "--abort"]);
      if (files.length > 0)
        throw new WorktreeError(
          `your branch and ${what} changed the same lines of ${namedFiles(files)}, so nothing was changed: ask an agent to put them together`,
        );
      if (e instanceof WorktreeError && /nothing to commit|is now empty/.test(e.output))
        return false;
      throw e;
    }
    return (await headOf(this.dir)) !== was;
  }

  /** Whether a merge or the like waits in the folder to be finished. */
  async underWay(): Promise<boolean> {
    const at = await this.lines([
      "rev-parse",
      ...UNDER_WAY.flatMap((name) => ["--git-path", name]),
    ]);
    return at.some((p) => existsSync(path.resolve(this.dir, p)));
  }
}

/** A branch without `refs/heads/` or `refs/remotes/`. */
const shortRefName = (ref: string): string => ref.replace(/^refs\/(heads|remotes|tags)\//, "");
const commits = (n: string): string => `${n} commit${n === "1" ? "" : "s"}`;

/** A branch that is not deleted unasked: `count` of its commits are on no other branch. */
export class OnlyHere extends WorktreeError {
  readonly count: number;

  constructor(name: string, count: number) {
    super(`${commits(String(count))} of ${name} ${count === 1 ? "is" : "are"} on no other branch`);
    this.count = count;
  }
}

/** Does `a` in the folder `repo` -> what to say. What cannot be done throws, says why, and leaves the folder as it was. */
export async function runGitAction(
  repo: string,
  a: GitAct,
  hosts: ConnectedHosts,
): Promise<string> {
  await assertRepoConfigSafe(repo);
  const r = new FolderGit(repo, hosts);
  if (movesFiles(a) && (await r.underWay()))
    throw new WorktreeError(
      "a merge or a rebase is under way in this folder: finish it or take it back with git first",
    );
  try {
    switch (a.do) {
      case "fetch":
        return await r.fetch();
      case "pull":
        return await r.pull();
      case "push":
        return await r.push();
      case "switch":
        return await r.switch(a.ref);
      case "merge":
        return await r.merge(a.ref);
      case "delete":
        return await r.delete(a.ref, a.sure ?? false);
      case "create":
        return await r.create(a.name, a.from, a.go);
      case "commit":
        return await r.commit(a.message, a.files);
      case "pick":
      case "revert":
        return await r.apply(a.do, a.id);
    }
  } catch (e) {
    throw refusal(e);
  }
}
