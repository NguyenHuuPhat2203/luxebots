import { randomBytes } from "node:crypto";
import path from "node:path";
import type { GitConfig, Resolved } from "../core/git_config.ts";
import { projectDir } from "../core/home.ts";
import type { MergeRequest } from "../core/wire.ts";
import { GitHostError } from "../integrations/git_contract.ts";
import * as checks from "../repo/checks.ts";
import type { Trust } from "../repo/trust.ts";
import {
  commitAndPush,
  createWorktree,
  defaultBase,
  hasChanges,
  isWorktreeReady,
  makeBranchName,
  mergeBase,
  remoteUrl,
  removeWorktree,
  WorktreeError,
} from "../repo/worktree.ts";
import { isAbort, Lock } from "../std/aio.ts";
import { errorText } from "../std/errors.ts";
import { redactTokens } from "../std/redact.ts";
import type { Sleep } from "./runner.ts";
import { featureTitle, oneLine, prBody } from "./slips.ts";
import {
  EventKind,
  type Feature,
  type FeatureEvent,
  type FeatureGit,
  type Limits,
  newEvent,
  State,
} from "./state.ts";

export const FEATURE_ID: RegExp = /^[a-z0-9][a-z0-9_-]*$/i;

const DEFAULT_REMOTE = "origin";
const COMMIT_SUBJECT_CHARS = 72;
const REQUEST_TITLE_CHARS = 120;
const SHORT_SHA_CHARS = 7;
const BRANCH_SUFFIX_BYTES = 2;
const MS_PER_SECOND = 1000;

export function commitText(
  feature: Readonly<Feature>,
  secrets: Readonly<Record<string, string>> = {},
): string {
  const clean = (text: string): string => redactTokens(text, secrets);
  const changes = [...(feature.shipped.size > 0 ? feature.shipped : feature.changes)].slice(
    feature.pushedChanges,
  );
  const fixSummary =
    feature.pushedChanges > 0
      ? oneLine(clean(changes[0]?.[1].summary ?? ""), COMMIT_SUBJECT_CHARS)
      : "";
  const subject = fixSummary
    ? `fix(${feature.id}): ${fixSummary}`
    : `feat(${feature.id}): ${featureTitle(feature, COMMIT_SUBJECT_CHARS, clean)}`;
  const body = changes.map(
    ([task, change]) => `- ${task}: ${oneLine(clean(change.summary)) || "no summary"}`,
  );
  return clean(body.length > 0 ? `${subject}\n\n${body.join("\n")}` : subject);
}

const SECTION_START = "<!-- luxebots:start -->";
const SECTION_END = "<!-- luxebots:end -->";

export const luxebotsSection = (body: string): string =>
  `${SECTION_START}\n${body}\n${SECTION_END}`;

export function withLuxebotsSection(text: string, body: string): string {
  const from = text.indexOf(SECTION_START);
  const end = text.lastIndexOf(SECTION_END);
  return from < 0 || end < from
    ? text
    : text.slice(0, from) + luxebotsSection(body) + text.slice(end + SECTION_END.length);
}

function conflictText(base: string, files: readonly string[]): string {
  if (files.length === 0) {
    return (
      `It conflicted with ${base}, which is now merged into the files you work in without` +
      " a conflict: check that the change still holds."
    );
  }
  return (
    `It conflicts with ${base}. ${base} is merged into the files you work in, and these` +
    ` conflict: ${files.join(", ")}. Resolve each one so that it does what both sides` +
    " meant, and leave no conflict marker (<<<<<<<, =======, >>>>>>>)."
  );
}

interface FailedRun {
  number: number;
  head: string;
  secrets: Readonly<Record<string, string>>;
}

async function ciReport(
  connection: Resolved,
  { number, head, secrets }: FailedRun,
): Promise<string> {
  const health = await connection.host.health(number);
  let jobs: string;
  try {
    jobs = await connection.host.failedJobs(health.failed);
  } catch (error) {
    if (!(error instanceof GitHostError) || error.transient) throw error;
    const runs = health.failed.map((run) => `${run.name} (${run.url})`).join(", ");
    jobs = `Failed: ${runs}; its jobs could not be read: ${errorText(error)}`;
  }
  return `Its CI failed on commit ${head.slice(0, SHORT_SHA_CHARS)}.\n${redactTokens(connection.scrub(jobs), secrets)}`;
}

export interface ShippingDependencies {
  git: GitConfig | null;
  repo: string | null;
  feature: (featureId: string) => Readonly<Feature>;
  features: () => Readonly<Feature>[];
  notify: (featureId: string, text: string) => Promise<void>;
  record: (feature: Readonly<Feature>, folder: string) => Promise<void>;
  limits: Limits;
  sleep: Sleep;
  now?: () => number;
  trust: Trust | null;
  secrets?: () => Readonly<Record<string, string>>;
}

interface Checkout {
  worktreesRoot: string;
  dir: string;
  base: string;
  remote: string;
}

interface PushJob {
  feature: Readonly<Feature>;
  git: FeatureGit;
  checkout: Checkout;
  target: Resolved;
  declared: checks.GitDecl | null;
  signal: AbortSignal;
}

interface HostPoll {
  git: GitConfig;
  emit: (event: FeatureEvent) => Promise<void>;
  hosts: Map<string, Resolved | null>;
}

export class Shipping {
  private readonly dependencies: ShippingDependencies;
  private readonly now: () => number;
  private readonly making = new Map<string, Lock>();
  private readonly looking: Lock = new Lock();
  private lookedAtMs: number = 0;
  private readonly told = new Map<string, Set<string>>();

  constructor(dependencies: ShippingDependencies) {
    this.dependencies = dependencies;
    this.now = dependencies.now ?? Date.now;
  }

  root(): string {
    const { repo } = this.dependencies;
    if (!repo) throw new WorktreeError("no repository configured");
    return path.join(projectDir(repo), "worktrees");
  }

  dir(featureId: string): string {
    if (!FEATURE_ID.test(featureId)) {
      throw new WorktreeError(`invalid feature id for worktree: ${featureId}`);
    }
    return path.join(this.root(), featureId);
  }

  private secrets(): Readonly<Record<string, string>> {
    return this.dependencies.secrets?.() ?? {};
  }

  private declared(): checks.GitDecl | null {
    const { repo } = this.dependencies;
    const refusal = this.dependencies.trust?.refusal ?? checks.NEVER_REFUSED;
    return repo ? (checks.loadOrNone(repo, { refusal })?.git ?? null) : null;
  }

  async remoteUrl(): Promise<string | null> {
    const { repo } = this.dependencies;
    return repo ? remoteUrl(repo, this.declared()?.remote ?? DEFAULT_REMOTE) : null;
  }

  private async host(remote: string): Promise<Resolved | null> {
    const { git, repo } = this.dependencies;
    if (!git || !repo) return null;
    const url = await remoteUrl(repo, remote);
    return url ? git.resolve(url) : null;
  }

  async resolvedRemote(): Promise<Resolved | null> {
    return this.host(this.declared()?.remote ?? DEFAULT_REMOTE);
  }

  async snapshot(request: string, featureId: string): Promise<FeatureGit | null> {
    const { repo, git } = this.dependencies;
    if (!repo || !git?.hostingOn()) return null;
    const declared = this.declared();
    const remote = declared?.remote ?? DEFAULT_REMOTE;
    if ((await this.host(remote)) === null) return null;
    const base = declared?.base ?? (await defaultBase(repo, remote));
    const suffix = randomBytes(BRANCH_SUFFIX_BYTES).toString("hex");
    return { branch: makeBranchName(featureId, suffix, request), base, remote };
  }

  async worktree(featureId: string, signal?: AbortSignal): Promise<string> {
    const { git } = this.dependencies.feature(featureId);
    const { repo } = this.dependencies;
    if (!git || !repo) return repo ?? process.cwd();
    let lock = this.making.get(featureId);
    if (lock === undefined) {
      lock = new Lock();
      this.making.set(featureId, lock);
    }
    return lock.run(() => this.makeWorktree(featureId, git, signal), signal);
  }

  private async makeWorktree(
    featureId: string,
    git: FeatureGit,
    signal?: AbortSignal,
  ): Promise<string> {
    const { repo, notify, feature } = this.dependencies;
    if (!repo) throw new WorktreeError("no repository configured");
    const folder = this.dir(featureId);
    const declared = this.declared();
    const target = await this.host(git.remote);
    if (target === null && !isWorktreeReady(folder)) {
      throw new WorktreeError("git host is disconnected or the repo's remote is on none (/git)");
    }
    const startFrom = feature(featureId).mergeRequest ? git.branch : undefined;
    const made = await createWorktree({
      repo,
      worktreesRoot: this.root(),
      dir: folder,
      branch: git.branch,
      base: git.base,
      remote: git.remote,
      from: startFrom,
      url: target?.url ?? "",
      auth: target?.auth ?? null,
      setup: declared?.setup ?? null,
      setupTimeoutS: declared?.setupTimeoutS,
      signal,
    });
    if (made.note) await notify(featureId, made.note);
    return folder;
  }

  async drop(feature: Readonly<Feature>): Promise<void> {
    this.told.delete(feature.id);
    this.making.delete(feature.id);
    const { repo } = this.dependencies;
    if (!feature.git || !repo) return;
    const { branch } = feature.git;
    const removal = { repo, worktreesRoot: this.root(), dir: this.dir(feature.id), branch };
    const { leftBranch } = await removeWorktree(removal);
    if (leftBranch) {
      await this.dependencies.notify(
        feature.id,
        `git would not delete the branch ${branch}: delete it yourself`,
      );
    }
  }

  async ship(featureId: string, signal: AbortSignal): Promise<FeatureEvent> {
    const failed = (reason: string): FeatureEvent =>
      newEvent(featureId, EventKind.PR_FAILED, { reason });
    const feature = this.dependencies.feature(featureId);
    const { git } = feature;
    if (!git) return failed("feature has no git branch configured");
    if (!this.dependencies.repo) return failed("no repository configured");
    try {
      const folder = await this.worktree(featureId, signal);
      const { base, remote } = git;
      const checkout = { worktreesRoot: this.root(), dir: folder, base, remote };
      if (!(await hasChanges(checkout))) {
        return failed("no changes to ship in a merge/pull request");
      }
      await this.dependencies.record(feature, folder);
      if (!this.dependencies.git) return failed("git hosting is not configured");
      const target = await this.host(remote);
      if (!target) return failed("git host is disconnected or remote is unrecognized");
      const declared = this.declared();
      return await this.push({ feature, git, checkout, target, declared, signal });
    } catch (error) {
      if (isAbort(error)) throw error;
      return failed(errorText(error));
    }
  }

  private async push(job: PushJob): Promise<FeatureEvent> {
    const { feature, target, signal } = job;
    const { git, notify, sleep, limits } = this.dependencies;
    const delaysS = limits.retryDelaysS;
    for (let attempt = 0; ; attempt++) {
      try {
        return await this.pushOnce(job);
      } catch (error) {
        if (isAbort(error)) throw error;
        const delayS: number | undefined = delaysS[attempt];
        const reason = target.scrub(errorText(error));
        const mayPass =
          (error instanceof WorktreeError || error instanceof GitHostError) && error.transient;
        if (!mayPass || delayS === undefined) {
          await git?.setError(target.ref.provider, reason);
          return newEvent(feature.id, EventKind.PR_FAILED, { reason });
        }
        const again = `retry ${attempt + 1}/${delaysS.length} in ${delayS}s`;
        await notify(feature.id, `PR shipping failed (${reason}); ${again}`);
        await sleep(delayS * MS_PER_SECOND, signal);
      }
    }
  }

  private async pushOnce(job: PushJob): Promise<FeatureEvent> {
    const { feature, git, checkout, target, declared, signal } = job;
    const secrets: Readonly<Record<string, string>> = this.secrets();
    const body = prBody(feature, this.dependencies.limits, secrets);
    await commitAndPush({
      ...checkout,
      branch: git.branch,
      url: target.url,
      message: commitText(feature, secrets),
      auth: target.auth,
      signal,
    });
    const open = await target.host.findOpenMergeRequest(git.branch, git.base);
    if (open) await this.redescribe(feature.id, target, open, body);
    const request =
      open ??
      (await target.host.openMergeRequest({
        branch: git.branch,
        base: git.base,
        title: featureTitle(feature, REQUEST_TITLE_CHARS, (text: string): string =>
          redactTokens(text, secrets),
        ),
        body: luxebotsSection(body),
        draft: declared?.draft ?? false,
        labels: declared?.labels ?? [],
      }));
    await this.dependencies.git?.setError(target.ref.provider, "");
    return newEvent(feature.id, EventKind.PR_OPENED, {
      provider: request.provider,
      number: request.number,
      url: request.url,
      branch: request.branch || git.branch,
      base: request.base || git.base,
    });
  }

  private async redescribe(
    featureId: string,
    target: Resolved,
    request: MergeRequest,
    body: string,
  ): Promise<void> {
    try {
      const text = await target.host.description(request.number);
      const next = withLuxebotsSection(text, body);
      if (next !== text) await target.host.setDescription(request.number, next);
    } catch (error) {
      const why = target.scrub(errorText(error));
      await this.dependencies.notify(
        featureId,
        `the description of ${request.ref} was not updated: ${why}`,
      );
    }
  }

  private async tellOnce(featureId: string, text: string): Promise<void> {
    const said = this.told.get(featureId) ?? new Set<string>();
    if (said.has(text)) return;
    this.told.set(featureId, said.add(text));
    await this.dependencies.notify(featureId, text);
  }

  async requestProblems(feature: Readonly<Feature>, signal?: AbortSignal): Promise<string> {
    if (feature.git === null || feature.mergeRequest === null) return "";
    const connection = await this.host(feature.git.remote);
    if (!connection)
      throw new WorktreeError("git host is disconnected or the repo's remote is on none");
    const health = await connection.host.health(feature.mergeRequest.number);
    const problems: string[] = [];
    if (health.checks === "failed") {
      const { number } = feature.mergeRequest;
      const run: FailedRun = { number, head: health.head, secrets: this.secrets() };
      problems.push(await ciReport(connection, run));
    }
    if (health.conflict ?? feature.mergeRequest.conflict) {
      const { base, remote } = feature.git;
      const folder = await this.worktree(feature.id, signal);
      const files = await mergeBase({
        worktreesRoot: this.root(),
        dir: folder,
        base,
        remote,
        url: connection.url,
        auth: connection.auth,
        signal,
      });
      problems.push(conflictText(base, files));
    }
    return problems.join("\n\n");
  }

  private async healthEvent(
    feature: Readonly<Feature>,
    request: MergeRequest,
    connection: Resolved,
  ): Promise<FeatureEvent | null> {
    const health = await connection.host.health(request.number);
    if (health.unread) {
      await this.tellOnce(feature.id, `could not read the CI of the MR/PR: ${health.unread}`);
    } else {
      this.told.delete(feature.id);
    }
    const conflict = health.conflict ?? request.conflict ?? false;
    const hasNewChecks =
      health.checks !== null && (health.checks !== request.checks || health.head !== request.head);
    if (!hasNewChecks && conflict === (request.conflict ?? false)) return null;
    return newEvent(feature.id, EventKind.PR_HEALTH, {
      head: health.head,
      checks: health.checks,
      conflict,
      failed: health.failed.map((run) => run.name),
    });
  }

  async poll(
    emit: (event: FeatureEvent) => Promise<void>,
    options: { force?: boolean; signal?: AbortSignal } = {},
  ): Promise<number> {
    const { git, repo } = this.dependencies;
    if (!repo || !git?.hostingOn()) return 0;
    const { force = false, signal } = options;
    return this.looking.run(async () => {
      if (signal?.aborted) return 0;
      const now = this.now();
      if (!force && now - this.lookedAtMs < git.pollIntervalS() * MS_PER_SECOND) return 0;
      this.lookedAtMs = now;
      return this.pollWaiting({ git, emit, hosts: new Map() }, signal);
    });
  }

  private async pollWaiting(poll: HostPoll, signal?: AbortSignal): Promise<number> {
    let decided = 0;
    for (const feature of this.dependencies.features()) {
      if (signal?.aborted) break;
      if (feature.state !== State.WAITING_MERGE) continue;
      if (await this.pollFeature(feature, poll)) decided++;
    }
    return decided;
  }

  private async polledHost(remote: string, poll: HostPoll): Promise<Resolved | null> {
    let connection = poll.hosts.get(remote);
    if (connection === undefined) {
      connection = await this.host(remote);
      poll.hosts.set(remote, connection);
    }
    return connection;
  }

  private async pollFeature(feature: Readonly<Feature>, poll: HostPoll): Promise<boolean> {
    const { mergeRequest: request, git } = feature;
    if (request === null || git === null) return false;
    const connection = await this.polledHost(git.remote, poll);
    if (!connection) {
      await this.tellOnce(feature.id, "could not poll MR/PR: git host is disconnected");
      return false;
    }
    try {
      const current = await connection.host.mergeRequest(request.number);
      if (current.state === "open") {
        const changed = await this.healthEvent(feature, request, connection);
        await poll.git.setError(connection.ref.provider, "");
        if (changed !== null) await poll.emit(changed);
        return false;
      }
      this.told.delete(feature.id);
      await poll.git.setError(connection.ref.provider, "");
      const { mergedBy, mergedAt, mergeCommit } = current;
      await poll.emit(
        current.state === "merged"
          ? newEvent(feature.id, EventKind.PR_MERGED, { mergedBy, mergedAt, mergeCommit })
          : newEvent(feature.id, EventKind.PR_CLOSED, { reason: "closed on remote" }),
      );
      return true;
    } catch (error) {
      if (isAbort(error)) throw error;
      const reason = connection.scrub(errorText(error));
      await poll.git.setError(connection.ref.provider, reason);
      await this.tellOnce(feature.id, `could not poll MR/PR: ${reason}`);
      return false;
    }
  }
}
