/**
 * The tasks that work in a copy of the project's code: a git worktree of its own for a chat, on
 * its own branch, so two tasks never write over each other and the human's folder stays as it is.
 * The copy is made at the chat's first developer turn, from the last commit, and stays (the
 * agent's session is bound to its path) until the human discards it. What it holds goes on when
 * the human says so: into the folder, as changes not committed (`bring`), or to the git host as a
 * request to merge (`request`). A folder both sides changed is taken into the copy for the
 * agent to put together (`mix`). Kept in `<project>/copies.json`.
 */
import { randomBytes } from "node:crypto";
import path from "node:path";
import { redactTokens } from "../core/flow.ts";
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
  uncommitted,
  WorktreeError,
} from "../repo/worktree.ts";
import { Lock } from "../std/aio.ts";
import { errorText, isDir, readJson, unixNow, writeJson } from "../std/compat.ts";

/** One copy, as it is kept. */
interface Rec {
  /** its folder's name; never changes, since the agent's session is bound to the path */
  id: string;
  /** the chats that work in it: the one it was made for and its forks */
  chats: string[];
  branch: string;
  /** the branch the folder was on when the copy was made; null: none */
  base: string | null;
  /** the commit the folder and the copy last had in common; null: the copy is not made yet */
  from: string | null;
  /** the request to merge its branch, once there is one */
  pr: { ref: string; url: string } | null;
  /** the repo's remote is on a connected git host, as last seen */
  host: boolean;
  /** the files that kept it from going into the folder: both sides changed them */
  clash: string[];
  /** the files an agent was given with git's conflict markers in them */
  mixed: string[];
  /** when its work was last committed (unix seconds): what was asked later is what the next commit holds */
  at?: number;
}

export interface CopiesDeps {
  repo: string;
  /** `<project>/copies.json` */
  file: string;
  /** the owner's git hosts; null: none here */
  git: Pick<GitConfig, "resolve"> | null;
  /** whether the repo's human trusts it: a copy's checks file answers to it too */
  trust: Pick<Trust, "covers">;
  /** what a chat is about: its human's first words */
  title: (chat: string) => string;
  /** what its human typed in it, whole, oldest first */
  asked: (chat: string) => { text: string; at?: number }[];
  notify: (chat: string, text: string) => Promise<void>;
}

/** How many files a note names before it counts the rest. */
const NAMED = 5;

const listed = (files: readonly string[]): string =>
  files.slice(0, NAMED).join(", ") +
  (files.length > NAMED ? ` and ${files.length - NAMED} more` : "");

export class Copies {
  private readonly d: CopiesDeps;
  private readonly recs: Rec[];
  /** copy -> one git job on it at a time */
  private readonly locks = new Map<string, Lock>();

  constructor(deps: CopiesDeps) {
    this.d = deps;
    this.recs = readJson<Rec[]>(deps.file, []);
    for (const r of this.recs) deps.trust.covers(this.dir(r));
  }

  /** Whether a task of this project can have a copy: the folder is the top of a git repository with a commit in it. */
  async can(): Promise<boolean> {
    return (await isRepoRoot(this.d.repo)) && (await headOf(this.d.repo)) !== null;
  }

  /** From now on `chat` works in a copy of its own (made at its first turn); nothing changes when it has one. */
  choose(chat: string, title: string): void {
    if (this.of(chat) !== null) return;
    const tag = randomBytes(4).toString("hex");
    const rec: Rec = {
      id: `task-${tag}`,
      chats: [chat],
      branch: makeBranchName("task", tag.slice(0, 4), title),
      base: null,
      from: null,
      pr: null,
      host: false,
      clash: [],
      mixed: [],
    };
    this.recs.push(rec);
    this.d.trust.covers(this.dir(rec));
    this.save();
  }

  /** `fork` works where `chat` does: its developer continues the same session, which is bound to the folder. */
  share(chat: string, fork: string): void {
    const rec = this.of(chat);
    if (rec === null) return;
    rec.chats.push(fork);
    this.save();
  }

  /** The folder `chat` works in: its copy's, there yet or not, or the repo. */
  where(chat: string): string {
    const rec = this.of(chat);
    return rec === null ? this.d.repo : this.dir(rec);
  }

  /** The copy `chat` works in as the UI shows it; null: it works in the repo's folder. */
  view(chat: string): CopyView | null {
    const rec = this.of(chat);
    if (rec === null) return null;
    const { branch, pr, host, clash } = rec;
    return { branch, dir: this.dir(rec), pr, host, clash: [...clash] };
  }

  /** The branch of every copy that was made, with the chat it is for. */
  branches(): { branch: string; chat: string }[] {
    return this.recs.flatMap((r) =>
      r.from === null ? [] : { branch: r.branch, chat: r.chats[0] },
    );
  }

  /** The chats that work in the same copy as `chat`, itself included; none when it has none. */
  sharing(chat: string): readonly string[] {
    return this.of(chat)?.chats ?? [];
  }

  /**
   * The folder `chat`'s developer is about to work in. Its copy is made (and set up with the
   * repo's `[git] setup`) when it is not there; a copy that cannot be made throws: the turn
   * never falls back to the human's folder.
   */
  async enter(chat: string, signal?: AbortSignal): Promise<string> {
    const { repo, notify } = this.d;
    const rec = this.of(chat);
    if (rec === null) return repo;
    const dir = this.dir(rec);
    await this.lock(rec).run(async () => {
      const decl = this.declared();
      const host = (await this.host(decl?.remote ?? "origin")) !== null;
      if (host !== rec.host) {
        rec.host = host;
        this.save();
      }
      if (isWorktreeReady(dir)) return;
      if (rec.from === null) {
        rec.base = await branchOf(repo);
        rec.from = await headOf(repo);
        if (rec.from === null) throw new WorktreeError("the folder has no commit yet");
        this.save();
        const left = await uncommitted(repo);
        await notify(
          chat,
          `this task works in its own copy of the code, on branch ${rec.branch}` +
            (left > 0
              ? `; it starts from your last commit, so the ${left} file${left === 1 ? "" : "s"} you have not committed ${left === 1 ? "is" : "are"} not in it`
              : ""),
        );
      }
      if (decl?.setup) await notify(chat, `setting the copy up: ${decl.setup.join(" ")}`);
      await createLocalWorktree({
        repo,
        worktreesRoot: this.root(),
        dir,
        branch: rec.branch,
        setup: decl?.setup ?? null,
        setupTimeoutS: decl?.setupTimeout,
        signal,
      });
    }, signal);
    return dir;
  }

  /**
   * What the copy holds goes into the repo's folder, not committed -> what to say. When the
   * folder and the copy changed the same lines nothing is written: it throws, and `view` names
   * the files (`clash`).
   */
  bring(chat: string): Promise<string> {
    return this.job(chat, async (rec, at) => {
      const { files, conflicts } = await bringBack({ ...at, from: rec.from as string });
      rec.clash = conflicts;
      if (conflicts.length > 0) {
        this.save();
        throw new WorktreeError(
          `you and this task both changed ${listed(conflicts)}, so nothing was brought into your folder`,
        );
      }
      rec.from = await headOf(at.dir); // the folder has it from here on
      rec.mixed = [];
      this.save();
      return files.length === 0
        ? "your folder has all of it already"
        : `brought ${files.length} file${files.length === 1 ? "" : "s"} into your folder, not committed: ${listed(files)}`;
    });
  }

  /** The copy's branch is pushed and its request to merge opened, or brought up to date -> what to say. */
  request(chat: string): Promise<string> {
    return this.job(chat, async (rec, at) => {
      const { repo, title, asked } = this.d;
      const decl = this.declared();
      const remote = decl?.remote ?? "origin";
      const to = await this.host(remote);
      if (to === null) {
        throw new WorktreeError(
          "this project is on no connected git host: connect GitHub or GitLab in Settings › Connections",
        );
      }
      const own =
        rec.base !== null && (await resolveBaseRef(repo, remote, rec.base)) !== null
          ? rec.base
          : null;
      const base = decl?.base ?? own ?? (await defaultBase(repo, remote));
      try {
        await commitAndPush({
          ...at,
          branch: rec.branch,
          base,
          remote,
          url: to.url,
          message: this.message(chat, rec),
          auth: to.auth,
        });
        const open = await to.host.findOpenPR(rec.branch, base);
        const pr =
          open ??
          (await to.host.createPR({
            branch: rec.branch,
            base,
            title: redactTokens(subjectOf(title(chat))),
            // the first request only: what else is said in a chat is not for the request's readers
            body: redactTokens(
              `Asked for in luxebots:\n\n${(asked(chat)[0]?.text ?? title(chat)).trim().replace(/^/gm, "> ")}`,
            ),
            draft: decl?.draft ?? false,
            labels: decl?.labels ?? [],
          }));
        rec.pr = { ref: pr.ref, url: pr.url };
        rec.mixed = [];
        this.save();
        return open ? `pushed to ${pr.ref}: ${pr.url}` : `opened ${pr.ref}: ${pr.url}`;
      } catch (e) {
        throw new WorktreeError(to.scrub(errorText(e)));
      }
    });
  }

  /**
   * What changed in the repo's folder is taken into the copy -> what its developer is asked to do:
   * null when nothing is left to put together by hand.
   */
  mix(chat: string): Promise<string | null> {
    return this.job(chat, async (rec, at) => {
      const { from, conflicts } = await takeIn({ ...at, from: rec.from as string });
      Object.assign(rec, { from, clash: [], mixed: conflicts });
      this.save();
      return conflicts.length === 0
        ? null
        : `The human's folder changed the same lines as you did. Their changes are in your working tree now, with git's conflict markers in: ${conflicts.join(", ")}.` +
            " Resolve them: keep what both sides meant, and leave no marker. Then say in a line or two what you put together.";
    });
  }

  /** The copy and its branch are removed, with what was not brought or pushed; the chat's next turn makes a new one. */
  async discard(chat: string): Promise<void> {
    const rec = this.of(chat);
    if (rec === null) return;
    await this.lock(rec).run(async () => {
      const dir = this.dir(rec);
      await removeWorktree(this.d.repo, this.root(), dir, rec.branch);
      if (isDir(dir))
        throw new WorktreeError(`${dir} could not be removed: a program has a file open in it`);
      const tag = randomBytes(2).toString("hex"); // the old branch may be on the host still
      const branch = makeBranchName("task", tag, this.d.title(chat));
      Object.assign(rec, { branch, base: null, from: null, pr: null, clash: [], mixed: [] });
      this.save();
    });
  }

  /** `chat` was deleted: it works in no copy any more. Its copy stays for the chats that share it; else `discard` it first. */
  leave(chat: string): void {
    const rec = this.of(chat);
    if (rec === null) return;
    rec.chats = rec.chats.filter((c) => c !== chat);
    if (rec.chats.length === 0) this.recs.splice(this.recs.indexOf(rec), 1);
    this.save();
  }

  /** `fn` on the copy of `chat`, its work committed first; one at a time. */
  private async job<T>(
    chat: string,
    fn: (rec: Rec, at: { repo: string; worktreesRoot: string; dir: string }) => Promise<T>,
  ): Promise<T> {
    const rec = this.of(chat);
    if (rec === null) throw new WorktreeError("this chat works in your folder, not in a copy");
    return this.lock(rec).run(async () => {
      const at = { repo: this.d.repo, worktreesRoot: this.root(), dir: this.dir(rec) };
      if (rec.from === null || !isWorktreeReady(at.dir)) {
        throw new WorktreeError("this task has no copy yet: nothing was done in it");
      }
      const left = filesWithConflictMarkers(at.dir, rec.mixed);
      if (left.length > 0) {
        throw new WorktreeError(
          `conflict markers are left in ${listed(left)}: ask the agent to finish them`,
        );
      }
      if ((await commitAll({ ...at, message: this.message(chat, rec) })) !== null) {
        rec.at = unixNow();
        this.save();
      }
      return fn(rec, at);
    });
  }

  /** What the next commit of the copy says: the first thing asked since the last one. */
  private message(chat: string, rec: Rec): string {
    const next = this.d.asked(chat).find((m) => (m.at ?? 0) > (rec.at ?? 0));
    if (next === undefined && rec.mixed.length > 0) return "Put together with the project's folder";
    return redactTokens(subjectOf(next?.text ?? this.d.title(chat)));
  }

  private of(chat: string): Rec | null {
    return this.recs.find((r) => r.chats.includes(chat)) ?? null;
  }

  private root(): string {
    return path.join(projectDir(this.d.repo), "worktrees");
  }

  private dir(rec: Rec): string {
    return path.join(this.root(), rec.id);
  }

  private lock(rec: Rec): Lock {
    let lock = this.locks.get(rec.id);
    if (lock === undefined) {
      lock = new Lock();
      this.locks.set(rec.id, lock);
    }
    return lock;
  }

  /** The repo's `[git]` table; null: none, or its checks file may not be read (a repo not trusted). */
  private declared(): checks.GitDecl | null {
    return checks.loadOrNone(this.d.repo)?.git ?? null;
  }

  private async host(remote: string): Promise<Resolved | null> {
    const url = this.d.git === null ? null : await remoteUrl(this.d.repo, remote);
    return url === null ? null : (this.d.git?.resolve(url) ?? null);
  }

  private save(): void {
    writeJson(this.d.file, this.recs);
  }
}

/** The first line of `title` as a commit's subject. */
function subjectOf(title: string): string {
  const line = title.trim().split("\n")[0].replace(/\s+/g, " ");
  return line === ""
    ? "Changes made in luxebots"
    : line.length > 72
      ? `${line.slice(0, 71)}…`
      : line;
}
