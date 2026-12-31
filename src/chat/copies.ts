import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import path from "node:path";
import type { GitConfig, Resolved } from "../core/git_config.ts";
import { projectDir } from "../core/home.ts";
import type { CopyView } from "../core/wire.ts";
import * as checks from "../repo/checks.ts";
import type { Trust } from "../repo/trust.ts";
import {
  branchOf,
  bringBack,
  commitAll,
  commitAndPush,
  createLocalWorktree,
  defaultBase,
  filesWithConflictMarkers,
  headOf,
  isRepoRoot,
  isWorktreeReady,
  makeBranchName,
  remoteUrl,
  removeWorktree,
  resolveBaseRef,
  takeIn,
  uncommittedCount,
  WorktreeError,
} from "../repo/worktree.ts";
import { Lock } from "../std/aio.ts";
import { unixNow } from "../std/dates.ts";
import { errorText } from "../std/errors.ts";
import { isDir, readJson, writeJson } from "../std/files.ts";
import { redactTokens } from "../std/redact.ts";
import { listFiles } from "../std/text.ts";
import { getOrCreate } from "../std/values.ts";

interface CopyRecord {
  readonly id: string;
  chats: string[];
  branch: string;
  base: string | null;
  from: string | null;
  pr: { ref: string; url: string } | null;
  host: boolean;
  clash: string[];
  mixed: string[];
  at?: number;
  askedId?: number;
}

type AskedMessage = { text: string; at?: number; id?: number };

function askedAfterCommit(record: CopyRecord): (message: AskedMessage) => boolean {
  const lastId: number | undefined = record.askedId;
  return lastId === undefined
    ? (message: AskedMessage): boolean => (message.at ?? 0) > (record.at ?? 0)
    : (message: AskedMessage): boolean => (message.id ?? 0) > lastId;
}

export interface CopiesDependencies {
  repo: string;
  file: string;
  git: Pick<GitConfig, "resolve"> | null;
  trust: Pick<Trust, "refusal">;
  title: (chat: string) => string;
  asked: (chat: string) => AskedMessage[];
  notify: (chat: string, text: string) => Promise<void>;
  secrets?: () => Readonly<Record<string, string>>;
}

interface CopyPaths {
  repo: string;
  worktreesRoot: string;
  dir: string;
}

interface CopyJob {
  record: CopyRecord;
  from: string;
  paths: CopyPaths;
}

interface PushTarget {
  chat: string;
  record: CopyRecord;
  paths: CopyPaths;
  declared: checks.GitDecl | null;
  gitHost: Resolved;
}

type PullRequest = Awaited<ReturnType<Resolved["host"]["openMergeRequest"]>>;

const DEFAULT_REMOTE = "origin";
const GIT_ENTRY = ".git";
const ID_BYTES = 4;
const RETRY_TAG_BYTES = 2;
const BRANCH_TAG_LENGTH = 4;
const MAX_SUBJECT_LENGTH = 72;

const filesCount = (count: number): string => `${count} file${count === 1 ? "" : "s"}`;

export class Copies {
  private readonly dependencies: CopiesDependencies;
  private readonly records: CopyRecord[];
  private readonly locks = new Map<string, Lock>();
  private hasCommittedRepo: boolean = false;

  constructor(dependencies: CopiesDependencies) {
    this.dependencies = dependencies;
    this.records = readJson<CopyRecord[]>(dependencies.file, []);
  }

  async can(): Promise<boolean> {
    const { repo } = this.dependencies;
    if (!existsSync(path.join(repo, GIT_ENTRY))) return false;
    if (this.hasCommittedRepo) return true;
    this.hasCommittedRepo = (await isRepoRoot(repo)) && (await headOf(repo)) !== null;
    return this.hasCommittedRepo;
  }

  choose(chat: string, title: string): void {
    if (this.recordOf(chat) !== null) return;
    const tag: string = randomBytes(ID_BYTES).toString("hex");
    const record: CopyRecord = {
      id: `task-${tag}`,
      chats: [chat],
      branch: makeBranchName("task", tag.slice(0, BRANCH_TAG_LENGTH), this.published(title)),
      base: null,
      from: null,
      pr: null,
      host: false,
      clash: [],
      mixed: [],
    };
    this.records.push(record);
    this.save();
  }

  share(chat: string, fork: string): void {
    const record = this.recordOf(chat);
    if (record === null) return;
    record.chats.push(fork);
    this.save();
  }

  where(chat: string): string {
    const record = this.recordOf(chat);
    return record === null ? this.dependencies.repo : this.dirOf(record);
  }

  view(chat: string): CopyView | null {
    const record = this.recordOf(chat);
    if (record === null) return null;
    const { branch, pr: pullRequest, host, clash } = record;
    return {
      branch,
      dir: this.dirOf(record),
      pr: pullRequest,
      canRequestMerge: host,
      clash: [...clash],
    };
  }

  branches(): { branch: string; chat: string }[] {
    return this.records.flatMap((record) =>
      record.from === null ? [] : { branch: record.branch, chat: record.chats[0] },
    );
  }

  sharing(chat: string): readonly string[] {
    return this.recordOf(chat)?.chats ?? [];
  }

  async enter(chat: string, signal?: AbortSignal): Promise<string> {
    const record = this.recordOf(chat);
    if (record === null) return this.dependencies.repo;
    const dir: string = this.dirOf(record);
    await this.lockOf(record).run(async () => {
      if (record.host && isWorktreeReady(dir)) return;
      const declared = this.declaredGit();
      await this.refreshHost(record, declared);
      if (isWorktreeReady(dir)) return;
      if (record.from === null) await this.startFrom(chat, record);
      await this.createCopy({ chat, record, declared, signal });
    }, signal);
    return dir;
  }

  bring(chat: string): Promise<string> {
    return this.job(chat, async ({ record, from, paths }) => {
      const { files, conflicts } = await bringBack({ ...paths, from });
      record.clash = conflicts;
      if (conflicts.length > 0) {
        this.save();
        throw new WorktreeError(
          `you and this task both changed ${listFiles(conflicts)}, so nothing was brought into your folder`,
        );
      }
      record.from = await headOf(paths.dir);
      record.mixed = [];
      this.save();
      return files.length === 0
        ? "your folder has all of it already"
        : `brought ${filesCount(files.length)} into your folder, not committed: ${listFiles(files)}`;
    });
  }

  request(chat: string): Promise<string> {
    return this.job(chat, async ({ record, paths }) => {
      const declared = this.declaredGit();
      const gitHost = await this.gitHostOf(declared?.remote ?? DEFAULT_REMOTE);
      if (gitHost === null) {
        record.host = false;
        this.save();
        throw new WorktreeError(
          "this project is on no connected git host: connect GitHub or GitLab in Settings › Connections",
        );
      }
      try {
        return await this.pushRequest({ chat, record, paths, declared, gitHost });
      } catch (error) {
        throw new WorktreeError(gitHost.scrub(errorText(error)));
      }
    });
  }

  mix(chat: string): Promise<string | null> {
    return this.job(chat, async ({ record, from, paths }) => {
      const taken = await takeIn({ ...paths, from });
      Object.assign(record, { from: taken.from, clash: [], mixed: taken.conflicts });
      this.save();
      return taken.conflicts.length === 0
        ? null
        : `The human's folder changed the same lines as you did. Their changes are in your working tree now, with git's conflict markers in: ${taken.conflicts.join(", ")}.` +
            " Resolve them: keep what both sides meant, and leave no marker. Then say in a line or two what you put together.";
    });
  }

  async discard(chat: string): Promise<void> {
    const record = this.recordOf(chat);
    if (record === null) return;
    await this.lockOf(record).run(async () => {
      const dir: string = this.dirOf(record);
      const { leftBranch } = await removeWorktree({
        repo: this.dependencies.repo,
        worktreesRoot: this.worktreesRoot(),
        dir,
        branch: record.branch,
      });
      if (isDir(dir)) {
        throw new WorktreeError(`${dir} could not be removed: a program has a file open in it`);
      }
      if (leftBranch) {
        await this.dependencies.notify(
          chat,
          `git could not delete the branch ${record.branch}: it is still in your repository`,
        );
      }
      const freshBranchTag: string = randomBytes(RETRY_TAG_BYTES).toString("hex");
      const branch = makeBranchName("task", freshBranchTag, this.dependencies.title(chat));
      Object.assign(record, { branch, base: null, from: null, pr: null, clash: [], mixed: [] });
      this.save();
    });
  }

  leave(chat: string): void {
    const record = this.recordOf(chat);
    if (record === null) return;
    record.chats = record.chats.filter((other) => other !== chat);
    if (record.chats.length === 0) this.records.splice(this.records.indexOf(record), 1);
    this.save();
  }

  private async refreshHost(record: CopyRecord, declared: checks.GitDecl | null): Promise<void> {
    const hasHost: boolean = (await this.gitHostOf(declared?.remote ?? DEFAULT_REMOTE)) !== null;
    if (hasHost === record.host) return;
    record.host = hasHost;
    this.save();
  }

  private async startFrom(chat: string, record: CopyRecord): Promise<void> {
    const { repo, notify } = this.dependencies;
    record.base = await branchOf(repo);
    record.from = await headOf(repo);
    if (record.from === null) throw new WorktreeError("the folder has no commit yet");
    this.save();
    const left: number = await uncommittedCount(repo);
    const verb: string = left === 1 ? "is" : "are";
    const missing: string =
      left > 0
        ? `; it starts from your last commit, so the ${filesCount(left)} you have not committed ${verb} not in it`
        : "";
    await notify(
      chat,
      `this task works in its own copy of the code, on branch ${record.branch}${missing}`,
    );
  }

  private async createCopy({
    chat,
    record,
    declared,
    signal,
  }: {
    chat: string;
    record: CopyRecord;
    declared: checks.GitDecl | null;
    signal: AbortSignal | undefined;
  }): Promise<void> {
    if (declared?.setup) {
      await this.dependencies.notify(chat, `setting the copy up: ${declared.setup.join(" ")}`);
    }
    await createLocalWorktree({
      repo: this.dependencies.repo,
      worktreesRoot: this.worktreesRoot(),
      dir: this.dirOf(record),
      branch: record.branch,
      setup: declared?.setup ?? null,
      setupTimeoutS: declared?.setupTimeoutS,
      signal,
    });
  }

  private async baseBranch(record: CopyRecord, declared: checks.GitDecl | null): Promise<string> {
    const { repo } = this.dependencies;
    const remote: string = declared?.remote ?? DEFAULT_REMOTE;
    if (declared?.base) return declared.base;
    const isOnRemote: boolean =
      record.base !== null && (await resolveBaseRef(repo, remote, record.base)) !== null;
    return isOnRemote && record.base !== null ? record.base : await defaultBase(repo, remote);
  }

  private async pushRequest(target: PushTarget): Promise<string> {
    const { chat, record, paths, declared, gitHost } = target;
    const base: string = await this.baseBranch(record, declared);
    await commitAndPush({
      ...paths,
      branch: record.branch,
      base,
      remote: declared?.remote ?? DEFAULT_REMOTE,
      url: gitHost.url,
      message: this.commitMessage(chat, record),
      auth: gitHost.auth,
    });
    const open = await gitHost.host.findOpenMergeRequest(record.branch, base);
    const pullRequest: PullRequest = open ?? (await this.createRequest(target, base));
    record.pr = { ref: pullRequest.ref, url: pullRequest.url };
    record.mixed = [];
    this.save();
    return open
      ? `pushed to ${pullRequest.ref}: ${pullRequest.url}`
      : `opened ${pullRequest.ref}: ${pullRequest.url}`;
  }

  private createRequest(target: PushTarget, base: string): Promise<PullRequest> {
    const { chat, record, declared, gitHost } = target;
    const { title, asked } = this.dependencies;
    const firstAsked: string = (asked(chat)[0]?.text ?? title(chat)).trim();
    return gitHost.host.openMergeRequest({
      branch: record.branch,
      base,
      title: subjectOf(this.published(title(chat))),
      body: `Asked for in luxebots:\n\n${this.published(firstAsked).replace(/^/gm, "> ")}`,
      draft: declared?.draft ?? false,
      labels: declared?.labels ?? [],
    });
  }

  private async job<Result>(
    chat: string,
    work: (job: CopyJob) => Promise<Result>,
  ): Promise<Result> {
    const record = this.recordOf(chat);
    if (record === null) throw new WorktreeError("this chat works in your folder, not in a copy");
    return this.lockOf(record).run(async () => {
      const paths: CopyPaths = {
        repo: this.dependencies.repo,
        worktreesRoot: this.worktreesRoot(),
        dir: this.dirOf(record),
      };
      const from: string | null = record.from;
      if (from === null || !isWorktreeReady(paths.dir)) {
        throw new WorktreeError("this task has no copy yet: nothing was done in it");
      }
      await this.commitWork(chat, record, paths);
      return work({ record, from, paths });
    });
  }

  private async commitWork(chat: string, record: CopyRecord, paths: CopyPaths): Promise<void> {
    const left: string[] = filesWithConflictMarkers(paths.dir, record.mixed);
    if (left.length > 0) {
      throw new WorktreeError(
        `conflict markers are left in ${listFiles(left)}: ask the agent to finish them`,
      );
    }
    if ((await commitAll({ ...paths, message: this.commitMessage(chat, record) })) === null) return;
    record.at = unixNow();
    record.askedId = this.dependencies.asked(chat).at(-1)?.id ?? record.askedId;
    this.save();
  }

  private commitMessage(chat: string, record: CopyRecord): string {
    const next = this.dependencies.asked(chat).find(askedAfterCommit(record));
    if (next === undefined && record.mixed.length > 0) {
      return "Put together with the project's folder";
    }
    return subjectOf(this.published(next?.text ?? this.dependencies.title(chat)));
  }

  private published(text: string): string {
    return redactTokens(text, this.dependencies.secrets?.());
  }

  private recordOf(chat: string): CopyRecord | null {
    return this.records.find((record) => record.chats.includes(chat)) ?? null;
  }

  private worktreesRoot(): string {
    return path.join(projectDir(this.dependencies.repo), "worktrees");
  }

  private dirOf(record: CopyRecord): string {
    return path.join(this.worktreesRoot(), record.id);
  }

  private lockOf(record: CopyRecord): Lock {
    const lock = getOrCreate(this.locks, record.id, () => new Lock());
    return lock;
  }

  private declaredGit(): checks.GitDecl | null {
    const { repo, trust } = this.dependencies;
    return checks.loadOrNone(repo, { refusal: trust.refusal })?.git ?? null;
  }

  private async gitHostOf(remote: string): Promise<Resolved | null> {
    const { git, repo } = this.dependencies;
    if (git === null) return null;
    const url: string | null = await remoteUrl(repo, remote);
    return url === null ? null : git.resolve(url);
  }

  private save(): void {
    writeJson(this.dependencies.file, this.records);
  }
}

function subjectOf(title: string): string {
  const line: string = title.trim().split("\n")[0].replace(/\s+/g, " ");
  if (line === "") return "Changes made in luxebots";
  return line.length > MAX_SUBJECT_LENGTH ? `${line.slice(0, MAX_SUBJECT_LENGTH - 1)}…` : line;
}
