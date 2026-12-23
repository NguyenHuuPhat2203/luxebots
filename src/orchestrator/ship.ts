/**
 * A feature's git side, for the features that have one: the worktree its agents work in, the
 * push of its branch and the request to merge it becomes after the done gate, and the look
 * for that merge, its CI and its conflicts. Like `AgentRunner` it returns the events the flow
 * goes on from and writes none to the log itself.
 */
import { randomBytes } from "node:crypto";
import path from "node:path";
import { redactTokens } from "../core/flow.ts";
import type { GitConfig, Resolved } from "../core/git_config.ts";
import { projectDir } from "../core/home.ts";
import type { FeaturePR } from "../core/wire.ts";
import { GitHostError } from "../integrations/git_host.ts";
import * as checks from "../repo/checks.ts";
import type { Trust } from "../repo/trust.ts";
import {
  commitAndPush,
  createWorktree,
  defaultBase,
  hasChanges,
  makeBranchName,
  mergeBase,
  ready,
  remoteUrl,
  removeWorktree,
  WorktreeError,
} from "../repo/worktree.ts";
import { isAbort, Lock } from "../std/aio.ts";
import { errorText } from "../std/compat.ts";
import type { Sleep } from "./runner.ts";
import { prBody } from "./slips.ts";
import {
  type Event,
  EventKind,
  type Feature,
  type FeatureGit,
  type Limits,
  newEvent,
  oneLine,
  State,
  title,
} from "./state.ts";

/** A feature id as a folder name: nothing in it climbs out of the folder it is joined to. */
export const FEATURE_ID = /^[a-z0-9][a-z0-9_-]*$/i;

/**
 * The message of the commit a feature's work is pushed as: `feat(<id>): <title>`, then one line for
 * each task's change. Pushed again after a fix round: `fix(<id>): <the first change>` and only the
 * changes since the push before.
 */
export function commitText(f: Readonly<Feature>): string {
  const changes = [...(f.shipped.size > 0 ? f.shipped : f.changes)].slice(f.pushed);
  const fix = f.pushed > 0 && oneLine(changes[0]?.[1].summary ?? "", 72);
  const subject = fix ? `fix(${f.id}): ${fix}` : `feat(${f.id}): ${title(f, 72)}`;
  const body = changes.map(([task, c]) => `- ${task}: ${oneLine(c.summary) || "no summary"}`);
  return redactTokens(body.length > 0 ? `${subject}\n\n${body.join("\n")}` : subject);
}

const START = "<!-- luxebots:start -->";
const END = "<!-- luxebots:end -->";

/** luxebots' part of a request's description, between marks a reader does not see: what a later push replaces. */
export const marked = (body: string): string => `${START}\n${body}\n${END}`;

/** `text` with luxebots' part now `body` and what a human wrote around it kept; as it is when it has no such part. */
export function redescribed(text: string, body: string): string {
  const from = text.indexOf(START);
  const to = text.lastIndexOf(END);
  return from < 0 || to < from
    ? text
    : text.slice(0, from) + marked(body) + text.slice(to + END.length);
}

/** What `Shipping` works with. */
export interface ShippingDeps {
  /** the owner's git hosts; null: none here (a company server, a terminal chat's own app) */
  git: GitConfig | null;
  /** the repo the features branch from; null: the project has none on this disk */
  repo: string | null;
  /** the feature as its log says (read, never changed), and every feature */
  feature: (feature_id: string) => Readonly<Feature>;
  features: () => Readonly<Feature>[];
  notify: (feature_id: string, text: string) => Promise<void>;
  /** writes the feature's record into the checkout at `dir` */
  record: (f: Readonly<Feature>, dir: string) => Promise<void>;
  limits: Limits;
  sleep: Sleep;
  /** ms since the epoch; default: the clock */
  now?: () => number;
  /** whether the repo's human trusts it: a worktree's checks file answers to it too */
  trust: Trust | null;
}

export class Shipping {
  private readonly git: GitConfig | null;
  private readonly repo: string | null;
  private readonly feature: ShippingDeps["feature"];
  private readonly features: ShippingDeps["features"];
  private readonly notify: ShippingDeps["notify"];
  private readonly record: ShippingDeps["record"];
  private readonly limits: Limits;
  private readonly sleep: Sleep;
  private readonly now: () => number;
  private readonly trust: Trust | null;
  /** feature -> one making of its worktree at a time */
  private readonly making = new Map<string, Lock>();
  /** one look at the hosts at a time */
  private readonly looking = new Lock();
  private lookedAt = 0;
  /** feature -> what it was told of a look that failed: each reason once */
  private readonly told = new Map<string, Set<string>>();

  constructor(deps: ShippingDeps) {
    this.git = deps.git;
    this.repo = deps.repo;
    this.feature = deps.feature;
    this.features = deps.features;
    this.notify = deps.notify;
    this.record = deps.record;
    this.limits = deps.limits;
    this.sleep = deps.sleep;
    this.now = deps.now ?? Date.now;
    this.trust = deps.trust;
  }

  /** The folder every worktree of the project is under: in the project's state, never in the repo. */
  root(): string {
    if (!this.repo) throw new WorktreeError("no repository configured");
    return path.join(projectDir(this.repo), "worktrees");
  }

  /** Where a feature's worktree is. */
  dir(feature_id: string): string {
    if (!FEATURE_ID.test(feature_id)) {
      throw new WorktreeError(`invalid feature id for worktree: ${feature_id}`);
    }
    return path.join(this.root(), feature_id);
  }

  /** The repo's `[git]` table; null when it declares none, or its checks file may not be read. */
  private declared(): checks.GitDecl | null {
    return this.repo ? (checks.loadOrNone(this.repo)?.git ?? null) : null;
  }

  /** The URL of the remote the repo ships to (`[git] remote`, default `origin`); null: it has none. */
  async remoteUrl(): Promise<string | null> {
    return this.repo ? remoteUrl(this.repo, this.declared()?.remote ?? "origin") : null;
  }

  /** The repo's `remote` as a project of a connected host; null: it is none, or nothing is connected. */
  private async host(remote: string): Promise<Resolved | null> {
    if (!this.git || !this.repo) return null;
    const url = await remoteUrl(this.repo, remote);
    return url ? this.git.resolve(url) : null;
  }

  /** The repo's `[git] remote` on its connected host: what the repo bot talks to; null: none. */
  async resolved(): Promise<Resolved | null> {
    return this.host(this.declared()?.remote ?? "origin");
  }

  /**
   * What a new feature keeps of git for as long as it lives: its branch, the branch it merges
   * into, the remote. Null: this feature ships nothing (hosting is off, or the repo's remote is
   * on no connected host) and works in the repo itself.
   */
  async snapshot(request: string, feature_id: string): Promise<FeatureGit | null> {
    if (!this.repo || !this.git?.hostingOn()) return null;
    const decl = this.declared();
    const remote = decl?.remote ?? "origin";
    if ((await this.host(remote)) === null) return null;
    const base = decl?.base ?? (await defaultBase(this.repo, remote));
    const branch = makeBranchName(feature_id, randomBytes(2).toString("hex"), request);
    return { branch, base, remote };
  }

  /**
   * The feature's worktree, made when it is not there and set up when its setup never
   * finished (see `createWorktree`). A feature with no git side works in the repo.
   */
  async worktree(feature_id: string, signal?: AbortSignal): Promise<string> {
    const { git, pr } = this.feature(feature_id);
    const repo = this.repo;
    if (!git || !repo) return repo ?? process.cwd();
    const dir = this.dir(feature_id);
    this.trust?.covers(dir); // its checks file is a branch's, not the one its human read
    let lock = this.making.get(feature_id);
    if (lock === undefined) {
      lock = new Lock();
      this.making.set(feature_id, lock);
    }
    return lock.run(async () => {
      const decl = this.declared();
      const to = await this.host(git.remote);
      if (to === null && !ready(dir)) {
        throw new WorktreeError("git host is disconnected or the repo's remote is on none (/git)");
      }
      const made = await createWorktree({
        repo,
        worktreesRoot: this.root(),
        dir,
        branch: git.branch,
        base: git.base,
        remote: git.remote,
        from: pr ? git.branch : undefined, // made anew in a fix round: from what was pushed
        url: to?.url ?? "",
        auth: to?.auth ?? null,
        setup: decl?.setup ?? null,
        setupTimeoutS: decl?.setup_timeout,
        signal,
      });
      if (made.note) await this.notify(feature_id, made.note);
      return dir;
    }, signal);
  }

  /** The feature is over or starts anew (merged, closed, declined, deleted): its worktree and local branch go. */
  async drop(f: Readonly<Feature>): Promise<void> {
    this.told.delete(f.id);
    this.making.delete(f.id);
    if (!f.git || !this.repo) return;
    await removeWorktree(this.repo, this.root(), this.dir(f.id), f.git.branch);
  }

  /**
   * After the done gate: the feature's record written into its worktree, its work committed
   * and pushed, its request to merge opened -> `PR_OPENED`, or `PR_FAILED` with the reason. A
   * Stop rejects with an abort error.
   */
  async ship(feature_id: string, signal: AbortSignal): Promise<Event> {
    const failed = (reason: string) => newEvent(feature_id, EventKind.PR_FAILED, { reason });
    const f = this.feature(feature_id);
    if (!f.git) return failed("feature has no git branch configured");
    if (!this.repo) return failed("no repository configured");
    try {
      const dir = await this.worktree(feature_id, signal);
      const at = { worktreesRoot: this.root(), dir, base: f.git.base, remote: f.git.remote };
      // Asked before the record is written: a feature that changed nothing opens no request
      // that holds its record alone.
      if (!(await hasChanges(at))) return failed("no changes to ship in a merge/pull request");
      await this.record(f, dir);
      if (!this.git) return failed("git hosting is not configured");
      const to = await this.host(f.git.remote);
      if (!to) return failed("git host is disconnected or remote is unrecognized");
      return await this.push(f, f.git, at, to, signal);
    } catch (e) {
      if (isAbort(e)) throw e;
      return failed(errorText(e));
    }
  }

  /**
   * Commit, push, then the request: the one a cut-off try already opened, else a new one. A
   * failure that may pass (the host or the network was down) is tried again after each wait
   * of `retry_backoff_s`.
   */
  private async push(
    f: Readonly<Feature>,
    git: FeatureGit,
    at: { worktreesRoot: string; dir: string; base: string; remote: string },
    to: Resolved,
    signal: AbortSignal,
  ): Promise<Event> {
    const decl = this.declared();
    const message = commitText(f);
    const body = prBody(f, this.limits);
    const request = {
      branch: git.branch,
      base: git.base,
      title: redactTokens(title(f, 120)),
      body: marked(body),
      draft: decl?.draft ?? false,
      labels: decl?.labels ?? [],
    };
    const backoff = this.limits.retry_backoff_s;
    for (let attempt = 0; ; attempt++) {
      try {
        await commitAndPush({
          ...at,
          branch: git.branch,
          url: to.url,
          message,
          auth: to.auth,
          signal,
        });
        const open = await to.host.findOpenPR(git.branch, git.base);
        if (open) await this.redescribe(f.id, to, open, body);
        const pr = open ?? (await to.host.createPR(request));
        await this.git?.setError(to.ref.provider, "");
        return newEvent(f.id, EventKind.PR_OPENED, {
          provider: pr.provider,
          number: pr.number,
          url: pr.url,
          branch: pr.branch || git.branch,
          base: pr.base || git.base,
        });
      } catch (e) {
        if (isAbort(e)) throw e;
        const delay: number | undefined = backoff[attempt];
        const reason = to.scrub(errorText(e));
        const mayPass = (e instanceof WorktreeError || e instanceof GitHostError) && e.transient;
        if (!mayPass || delay === undefined) {
          await this.git?.setError(to.ref.provider, reason);
          return newEvent(f.id, EventKind.PR_FAILED, { reason });
        }
        const again = `retry ${attempt + 1}/${backoff.length} in ${delay}s`;
        await this.notify(f.id, `PR shipping failed (${reason}); ${again}`);
        await this.sleep(delay * 1000, signal);
      }
    }
  }

  /** An open request says what was pushed to it since. The push is done: a description the host refuses is told, not tried again. */
  private async redescribe(
    feature_id: string,
    to: Resolved,
    pr: FeaturePR,
    body: string,
  ): Promise<void> {
    try {
      const text = await to.host.description(pr.number);
      const next = redescribed(text, body);
      if (next !== text) await to.host.setDescription(pr.number, next);
    } catch (e) {
      const why = to.scrub(errorText(e));
      await this.notify(feature_id, `the description of ${pr.ref} was not updated: ${why}`);
    }
  }

  /** A look that failed, said in the feature once for each reason until a look works again. */
  private async tell(feature_id: string, text: string): Promise<void> {
    const said = this.told.get(feature_id) ?? new Set<string>();
    if (said.has(text)) return;
    this.told.set(feature_id, said.add(text));
    await this.notify(feature_id, text);
  }

  /**
   * What is wrong with the feature's open request, as a fix round is asked for it: what failed in
   * its CI, and its conflicts, for which its base is merged into the worktree so that the markers
   * are there to resolve. "" when nothing is.
   */
  async trouble(f: Readonly<Feature>, signal?: AbortSignal): Promise<string> {
    if (f.git === null || f.pr === null) return "";
    const at = await this.host(f.git.remote);
    if (!at) throw new WorktreeError("git host is disconnected or the repo's remote is on none");
    const h = await at.host.health(f.pr.number);
    const out: string[] = [];
    if (h.checks === "failed") {
      let jobs: string;
      try {
        jobs = await at.host.failedJobs(h.failed);
      } catch (e) {
        if (!(e instanceof GitHostError) || e.transient) throw e;
        const runs = h.failed.map((r) => `${r.name} (${r.url})`).join(", ");
        jobs = `Failed: ${runs}; its jobs could not be read: ${errorText(e)}`;
      }
      out.push(`Its CI failed on commit ${h.head.slice(0, 7)}.\n${redactTokens(at.scrub(jobs))}`);
    }
    if (h.conflict ?? f.pr.conflict) {
      const { base, remote } = f.git;
      const dir = await this.worktree(f.id, signal);
      const files = await mergeBase({
        worktreesRoot: this.root(),
        dir,
        base,
        remote,
        url: at.url,
        auth: at.auth,
        signal,
      });
      out.push(
        files.length > 0
          ? `It conflicts with ${base}. ${base} is merged into the files you work in, and these` +
              ` conflict: ${files.join(", ")}. Resolve each one so that it does what both sides` +
              " meant, and leave no conflict marker (<<<<<<<, =======, >>>>>>>)."
          : `It conflicted with ${base}, which is now merged into the files you work in without` +
              " a conflict: check that the change still holds.",
      );
    }
    return out.join("\n\n");
  }

  /**
   * How the open request stands, when that changed since it was last seen: `PR_HEALTH`, else
   * null. A CI that may not be read is said once.
   */
  private async stands(f: Readonly<Feature>, pr: FeaturePR, at: Resolved): Promise<Event | null> {
    const h = await at.host.health(pr.number);
    if (h.unread) await this.tell(f.id, `could not read the CI of the MR/PR: ${h.unread}`);
    else this.told.delete(f.id);
    const conflict = h.conflict ?? pr.conflict ?? false;
    const ended = h.checks !== null && (h.checks !== pr.checks || h.head !== pr.head);
    if (!ended && conflict === (pr.conflict ?? false)) return null;
    return newEvent(f.id, EventKind.PR_HEALTH, {
      head: h.head,
      checks: h.checks,
      conflict,
      failed: h.failed.map((r) => r.name),
    });
  }

  /**
   * Look at the hosts for every feature that waits for its merge: `emit` is handed
   * `PR_MERGED` or `PR_CLOSED` for each one decided there, and `PR_HEALTH` for one still open
   * whose CI ended or that came to conflict. Returns how many were decided. Not more often
   * than the poll interval, unless `force`; nothing while hosting is off.
   */
  async poll(
    emit: (event: Event) => Promise<void>,
    opts: { force?: boolean; signal?: AbortSignal } = {},
  ): Promise<number> {
    const { git } = this;
    if (!this.repo || !git?.hostingOn()) return 0;
    const { force = false, signal } = opts;
    return this.looking.run(async () => {
      if (signal?.aborted) return 0;
      const now = this.now();
      if (!force && now - this.lookedAt < git.pollIntervalS() * 1000) return 0;
      this.lookedAt = now;
      let decided = 0;
      for (const f of this.features()) {
        if (signal?.aborted) break;
        if (f.state !== State.WAITING_MERGE || f.pr === null || f.git === null) continue;
        const at = await this.host(f.git.remote);
        if (!at) {
          await this.tell(f.id, "could not poll MR/PR: git host is disconnected");
          continue;
        }
        try {
          const pr = await at.host.getPR(f.pr.number);
          if (pr.state === "open") {
            const changed = await this.stands(f, f.pr, at);
            await git.setError(at.ref.provider, "");
            if (changed !== null) await emit(changed);
            continue;
          }
          this.told.delete(f.id);
          await git.setError(at.ref.provider, "");
          await emit(
            pr.state === "merged"
              ? newEvent(f.id, EventKind.PR_MERGED, {
                  merged_by: pr.merged_by,
                  merged_at: pr.merged_at,
                  merge_commit: pr.merge_commit,
                })
              : newEvent(f.id, EventKind.PR_CLOSED, { reason: "closed on remote" }),
          );
          decided++;
        } catch (e) {
          if (isAbort(e)) throw e;
          const reason = at.scrub(errorText(e));
          await git.setError(at.ref.provider, reason);
          await this.tell(f.id, `could not poll MR/PR: ${reason}`);
        }
      }
      return decided;
    });
  }
}
