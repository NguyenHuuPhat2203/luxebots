import { existsSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import type { GitConfig, Resolved } from "../core/git_config.ts";
import type { GitAct } from "../core/wire.ts";
import { errorText } from "../std/compat.ts";
import { isId, isRef, uncommittedFiles } from "./history.ts";
import { gitOutput, isSafeRef, isSafeRemote } from "./repo.ts";
import {
  assertRepoConfigSafe,
  assertSafeRemoteUrl,
  branchOf,
  type GitWriteOptions,
  gitAuthEnv,
  gitWrite,
  headOf,
  identityFlags,
  remoteUrl,
  unmergedFiles,
  WorktreeError,
} from "./worktree.ts";

type ConnectedHosts = Pick<GitConfig, "resolve"> | null;

interface Upstream {
  readonly remote: string;
  readonly name: string;
  readonly follows: boolean;
}

const NETWORK_TIMEOUT_MS: number = 180_000;
const MAX_NAMED_FILES: number = 5;
const HEADS: string = "refs/heads/";
const REMOTES: string = "refs/remotes/";
const UNFINISHED_GIT_PATHS: readonly string[] = [
  "MERGE_HEAD",
  "CHERRY_PICK_HEAD",
  "REVERT_HEAD",
  "rebase-merge",
  "rebase-apply",
];
const MAINLINE_PARENT: readonly string[] = ["-m", "1"];
const FETCH_ARGS: readonly string[] = ["fetch", "--prune", "--recurse-submodules=no"];
const OVERWRITE_REFUSAL: RegExp =
  /would be (?:overwritten|removed) by \w+:\r?\n((?:\t.*(?:\r?\n|$))+)/;
const SIGN_IN_REFUSAL: RegExp =
  /could not read Username|Authentication failed|Permission denied|terminal prompts/;

export const movesFiles = (action: GitAct): boolean =>
  !["fetch", "push", "delete"].includes(action.do) && !(action.do === "create" && !action.go);

const namedFiles = (files: readonly string[]): string =>
  files.slice(0, MAX_NAMED_FILES).join(", ") +
  (files.length > MAX_NAMED_FILES ? ` and ${files.length - MAX_NAMED_FILES} more` : "");

const shortRefName = (ref: string): string => ref.replace(/^refs\/(heads|remotes|tags)\//, "");
const commitCount = (count: string): string => `${count} commit${count === "1" ? "" : "s"}`;

export class UnmergedBranchError extends WorktreeError {
  readonly onlyHereCount: number;

  constructor(name: string, count: number) {
    super(
      `${commitCount(String(count))} of ${name} ${count === 1 ? "is" : "are"} on no other branch`,
    );
    this.onlyHereCount = count;
  }
}

function overwriteRefusal(files: readonly string[]): WorktreeError {
  return new WorktreeError(
    `${namedFiles(files)} ${files.length === 1 ? "has" : "have"} changes you have not committed, and this would write over them: commit them or put them back first`,
  );
}

function refusalFor(error: unknown): Error {
  if (!(error instanceof WorktreeError)) {
    return error instanceof Error ? error : new Error(errorText(error));
  }
  const overwritten: RegExpExecArray | null = OVERWRITE_REFUSAL.exec(error.output);
  if (overwritten) {
    return overwriteRefusal(overwritten[1].split(/\r?\n/).flatMap((line) => line.trim() || []));
  }
  if (/non-fast-forward|fetch first/.test(error.output)) {
    return new WorktreeError("the remote has commits you do not have: pull first, then push");
  }
  if (SIGN_IN_REFUSAL.test(error.output)) {
    return new WorktreeError(
      "the git host did not accept the sign-in: connect it in Settings › Connections, or sign in with git on this machine",
    );
  }
  return error;
}

class FolderGit {
  private readonly dir: string;
  private readonly hosts: ConnectedHosts;

  constructor(dir: string, hosts: ConnectedHosts) {
    this.dir = dir;
    this.hosts = hosts;
  }

  private run(args: readonly string[], options: GitWriteOptions = {}): Promise<string> {
    const env: NodeJS.ProcessEnv = { ...(options.env ?? process.env), LC_ALL: "C" };
    return gitWrite(this.dir, args, { ...options, env });
  }

  private async lines(args: readonly string[]): Promise<string[]> {
    const output: Buffer | null = await gitOutput(args, this.dir);
    return (output?.toString("utf-8") ?? "").split(/\r?\n/).filter(Boolean);
  }

  private async hasRef(ref: string): Promise<boolean> {
    return (await gitOutput(["show-ref", "--verify", "--quiet", ref], this.dir)) !== null;
  }

  private async assertRefExists(ref: string): Promise<void> {
    if (!isRef(ref) || !(await this.hasRef(ref))) {
      throw new WorktreeError(`there is no branch ${shortRefName(ref)} any more`);
    }
  }

  private async currentBranch(): Promise<string> {
    const branch: string | null = await branchOf(this.dir);
    if (branch === null) throw new WorktreeError("the folder is on no branch: switch to one first");
    return branch;
  }

  private async remotes(): Promise<string[]> {
    return (await this.lines(["remote"])).filter(isSafeRemote);
  }

  private async configuredUpstream(branch: string): Promise<Upstream | null> {
    const pattern: string = branch.replace(/[.+()|{}$]/g, "\\$&");
    const settings: string[] = await this.lines([
      "config",
      "--get-regexp",
      `^branch\\.${pattern}\\.(remote|merge)$`,
    ]);
    const settingOf = (key: string): string | undefined => {
      const prefix: string = `branch.${branch}.${key} `;
      return settings.findLast((line) => line.startsWith(prefix))?.slice(prefix.length);
    };
    const remote: string | undefined = settingOf("remote");
    const merge: string | undefined = settingOf("merge");
    if (!remote || remote === "." || !isSafeRemote(remote) || !merge?.startsWith(HEADS))
      return null;
    return { remote, name: merge.slice(HEADS.length), follows: true };
  }

  private async upstream(branch: string): Promise<Upstream> {
    const configured: Upstream | null = await this.configuredUpstream(branch);
    if (configured !== null) return configured;
    const all: string[] = await this.remotes();
    const onlyRemote: string | undefined = all.length === 1 ? all[0] : undefined;
    const remote: string | undefined = all.includes("origin") ? "origin" : onlyRemote;
    if (remote === undefined) {
      throw new WorktreeError(
        all.length === 0
          ? "this project has no remote: it is on this machine only"
          : `${branch} follows no remote branch, and there is more than one remote`,
      );
    }
    return { remote, name: branch, follows: false };
  }

  private async runSignedIn(remote: string, args: readonly string[]): Promise<void> {
    const url: string | null = await remoteUrl(this.dir, remote);
    if (url === null) throw new WorktreeError(`the remote ${remote} has no address`);
    assertSafeRemoteUrl(url);
    const host: Resolved | null = this.hosts?.resolve(url) ?? null;
    await this.run(args, {
      env: gitAuthEnv(url, host?.auth),
      timeoutMs: NETWORK_TIMEOUT_MS,
      token: host?.auth.token,
    });
  }

  async fetch(): Promise<string> {
    const remotes: string[] = await this.remotes();
    if (remotes.length === 0) {
      throw new WorktreeError("this project has no remote: it is on this machine only");
    }
    for (const remote of remotes) await this.runSignedIn(remote, [...FETCH_ARGS, remote]);
    return `up to date with ${remotes.join(", ")}`;
  }

  private async fastForward(branch: string, from: string): Promise<void> {
    try {
      await this.run(["merge", "--ff-only", from]);
    } catch (error) {
      if (!(error instanceof WorktreeError) || !/fast-forward/.test(error.output)) throw error;
      throw new WorktreeError(
        `${branch} and ${shortRefName(from)} both have new commits: merge ${shortRefName(from)} into ${branch} (under Branches)`,
      );
    }
  }

  async pull(): Promise<string> {
    const branch: string = await this.currentBranch();
    const { remote, name, follows } = await this.upstream(branch);
    if (!follows) throw new WorktreeError(`${branch} follows no remote branch: push it first`);
    await this.runSignedIn(remote, [...FETCH_ARGS, remote]);
    const from: string = `${REMOTES}${remote}/${name}`;
    if (!(await this.hasRef(from))) {
      throw new WorktreeError(`${remote} has no branch ${name} any more`);
    }
    const before: string | null = await headOf(this.dir);
    await this.fastForward(branch, from);
    const [count = "0"] = await this.lines(["rev-list", "--count", `${before}..HEAD`]);
    return count === "0"
      ? `${branch} has everything ${shortRefName(from)} has`
      : `${branch} took ${commitCount(count)} from ${shortRefName(from)}`;
  }

  async push(): Promise<string> {
    const branch: string = await this.currentBranch();
    const { remote, name, follows } = await this.upstream(branch);
    await this.runSignedIn(remote, [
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
    await this.assertRefExists(ref);
    if (ref.startsWith(HEADS)) {
      await this.run(["switch", "--no-guess", shortRefName(ref)]);
      return `your folder is on ${shortRefName(ref)}`;
    }
    if (!ref.startsWith(REMOTES)) throw new WorktreeError("only a branch can be switched to");
    const name: string = shortRefName(ref).slice(shortRefName(ref).indexOf("/") + 1);
    if (await this.hasRef(HEADS + name)) await this.run(["switch", "--no-guess", name]);
    else await this.run(["switch", "--track", "-c", name, shortRefName(ref)]);
    return `your folder is on ${name}`;
  }

  async create({
    name,
    from,
    switchTo,
  }: {
    name: string;
    from: string;
    switchTo: boolean;
  }): Promise<string> {
    if (!isSafeRef(name) || name === "HEAD" || name.startsWith("refs/")) {
      throw new WorktreeError(`${name || "an empty name"} cannot be a branch's name`);
    }
    if (!isId(from)) await this.assertRefExists(from);
    if (await this.hasRef(HEADS + name)) {
      throw new WorktreeError(`there is a branch ${name} already`);
    }
    const verb: string[] = switchTo ? ["switch", "--no-track", "-c"] : ["branch", "--no-track"];
    await this.run([...verb, name, from]);
    return switchTo ? `made ${name}, and your folder is on it` : `made ${name}`;
  }

  async delete(ref: string, { evenIfUnmerged }: { evenIfUnmerged: boolean }): Promise<string> {
    await this.assertRefExists(ref);
    if (!ref.startsWith(HEADS)) {
      throw new WorktreeError("only a branch on this machine is deleted");
    }
    const name: string = shortRefName(ref);
    const others: string[] = ["--not", `--exclude=${name}`, "--branches", "--remotes", "--tags"];
    const [onlyHere] = await this.lines(["rev-list", "--count", ref, ...others]);
    if (onlyHere !== "0" && !evenIfUnmerged) throw new UnmergedBranchError(name, Number(onlyHere));
    const [id] = await this.lines(["rev-parse", "--short", ref]);
    await this.run(["branch", "-D", name]);
    return `deleted ${name} (it was at ${id})`;
  }

  async merge(ref: string): Promise<string> {
    await this.assertRefExists(ref);
    const branch: string = await this.currentBranch();
    const source: string = shortRefName(ref);
    const message: string = `Merge branch '${source}' into ${branch}`;
    const committed: boolean = await this.commitOrTakeBack(
      ["merge", "--no-verify", "-m", message, ref],
      source,
    );
    return committed ? `merged ${source} into ${branch}` : `${branch} has everything ${source} has`;
  }

  async apply(action: "pick" | "revert", id: string): Promise<string> {
    const [found] = isId(id) ? await this.lines(["log", "-1", "--format=%h %P", id, "--"]) : [];
    if (found === undefined) throw new WorktreeError("there is no such commit any more");
    const [name, ...parents] = found.split(" ");
    const branch: string = await this.currentBranch();
    const mainline: readonly string[] = parents.length > 1 ? MAINLINE_PARENT : [];
    const verb: string[] = action === "pick" ? ["cherry-pick"] : ["revert", "--no-edit"];
    if (!(await this.commitOrTakeBack([...verb, ...mainline, id], name))) {
      throw new WorktreeError(`${branch} would not change: ${name} makes no difference here`);
    }
    return action === "pick" ? `copied ${name} onto ${branch}` : `${branch} takes ${name} back`;
  }

  private async runWithPathspecFile(
    args: readonly string[],
    files: readonly string[],
  ): Promise<void> {
    const temporary: string = mkdtempSync(path.join(tmpdir(), "luxebots-files-"));
    try {
      const names: string = path.join(temporary, "names");
      writeFileSync(names, files.join("\0"));
      await this.run([...args, `--pathspec-from-file=${names}`, "--pathspec-file-nul"], {
        env: { ...process.env, GIT_LITERAL_PATHSPECS: "1" },
      });
    } finally {
      rmSync(temporary, { recursive: true, force: true });
    }
  }

  private async newAmong(files: readonly string[]): Promise<string[]> {
    const open: Map<string, string> = new Map(
      (await uncommittedFiles(this.dir)).map((entry) => [entry.file, entry.status]),
    );
    const gone: string[] = files.filter((file) => !open.has(file));
    if (gone.length > 0) {
      throw new WorktreeError(`${namedFiles(gone)}: nothing to commit there any more`);
    }
    if (files.length === 0) throw new WorktreeError("choose at least one file");
    return files.filter((file) => open.get(file) === "added");
  }

  async commit(message: string, files: readonly string[]): Promise<string> {
    const trimmed: string = message.trim();
    if (trimmed === "") throw new WorktreeError("say in a few words what the commit is for");
    const added: string[] = await this.newAmong(files);
    if (added.length > 0) await this.runWithPathspecFile(["add"], added);
    const commit: string[] = [
      ...(await identityFlags(this.dir)),
      "commit",
      "--no-verify",
      "--only",
    ];
    await this.runWithPathspecFile([...commit, "--cleanup=whitespace", "-m", trimmed], files);
    const counted: string = `${files.length} file${files.length === 1 ? "" : "s"}`;
    return `committed ${counted} on ${(await branchOf(this.dir)) ?? "no branch"}`;
  }

  private async commitOrTakeBack(args: readonly string[], source: string): Promise<boolean> {
    const before: string | null = await headOf(this.dir);
    try {
      await this.run([...(await identityFlags(this.dir)), ...args]);
    } catch (error) {
      const conflicts: string[] = await unmergedFiles(this.dir);
      if (await this.hasUnfinishedOperation()) await this.run([args[0], "--abort"]);
      if (conflicts.length > 0) {
        throw new WorktreeError(
          `your branch and ${source} changed the same lines of ${namedFiles(conflicts)}, so nothing was changed: ask an agent to put them together`,
        );
      }
      if (error instanceof WorktreeError && /nothing to commit|is now empty/.test(error.output)) {
        return false;
      }
      throw error;
    }
    return (await headOf(this.dir)) !== before;
  }

  async hasUnfinishedOperation(): Promise<boolean> {
    const paths: string[] = await this.lines([
      "rev-parse",
      ...UNFINISHED_GIT_PATHS.flatMap((name) => ["--git-path", name]),
    ]);
    return paths.some((gitPath) => existsSync(path.resolve(this.dir, gitPath)));
  }
}

function performAction(folder: FolderGit, action: GitAct): Promise<string> {
  switch (action.do) {
    case "fetch":
      return folder.fetch();
    case "pull":
      return folder.pull();
    case "push":
      return folder.push();
    case "switch":
      return folder.switch(action.ref);
    case "merge":
      return folder.merge(action.ref);
    case "delete":
      return folder.delete(action.ref, { evenIfUnmerged: action.sure ?? false });
    case "create":
      return folder.create({ name: action.name, from: action.from, switchTo: action.go });
    case "commit":
      return folder.commit(action.message, action.files);
    case "pick":
    case "revert":
      return folder.apply(action.do, action.id);
  }
}

export async function runGitAction(
  repo: string,
  action: GitAct,
  hosts: ConnectedHosts,
): Promise<string> {
  await assertRepoConfigSafe(repo);
  const folder: FolderGit = new FolderGit(repo, hosts);
  if (movesFiles(action) && (await folder.hasUnfinishedOperation())) {
    throw new WorktreeError(
      "a merge or a rebase is under way in this folder: finish it or take it back with git first",
    );
  }
  try {
    return await performAction(folder, action);
  } catch (error) {
    throw refusalFor(error);
  }
}
