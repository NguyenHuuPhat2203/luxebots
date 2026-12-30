/**
 * The project's conductor: which job holds which file of the repo, across the features' coder
 * tasks and every chat's developer, and which of them is writing right now. A job holds a file
 * from its first write (a plan task: from its start, for the files it declares) until its change
 * is approved or rejected: a Reject puts its files back, so two changes waiting for a human never
 * share a file. A plan task starts only once none of its declared files is held by another job and
 * none goes with (co-change, `repo/cochange.ts`) a file of a job writing right now: until then it
 * waits, and its feature is told why. A chat's developer knows its files only as it writes them:
 * a write into a file another job holds is refused with a reason the model reads. A chat's holds
 * are its open change's files (`watch`); a task's are kept here until the orchestrator sees its
 * change decided (`settle`). The checks ask who is writing in the tree they check (`busy`,
 * `quiet`): a red run while another job was writing there runs again once it has stopped.
 * A feature in a git worktree of its own writes in another tree of the same repo: its files and
 * a chat's never hold each other, and a file both change is only said (`elsewhere`), since the
 * merge of its branch will have to put the two together.
 */
import path from "node:path";
import { cochange, coupled, type Graph } from "../repo/cochange.ts";
import { Latch, withTimeout } from "../std/aio.ts";
import { relativeTo, resolveReal } from "../std/compat.ts";

/** A job that writes files: a feature's coder task (`feature`, `task`), or a chat's developer. */
export interface Holder {
  readonly key: string;
  /** how a person reads it */
  readonly label: string;
  readonly feature?: string;
  readonly task?: string;
}

export const taskHolder = (feature: string, task: string): Holder => ({
  key: `task:${feature}:${task}`,
  label: `task ${task} of feature ${feature}`,
  feature,
  task,
});

export const chatHolder = (chat: string): Holder => ({
  key: `chat:${chat}`,
  label: `chat ${chat}`,
});

/** A chat's open change as `Changes.held` gives it: its files, relative to `cwd`. */
export interface ChatHold {
  chat: string;
  id: number;
  cwd: string;
  files: readonly string[];
}

/** How long a red run's second try waits for the others to stop writing before it runs anyway. */
const QUIET_MS = 10 * 60 * 1000;

/** What a job holds: each file by the key it is compared with, and how it is shown; `root`: the key of the tree it writes in. */
interface HeldFiles {
  key: string;
  label: string;
  root: string;
  files: Map<string, string>;
}

/** A file as holds are compared: absolute, its real path, forward slashes, lower case. */
function keyOf(file: string, cwd: string): string {
  return resolveReal(path.resolve(cwd, file))
    .replaceAll("\\", "/")
    .replace(/\/+$/, "")
    .toLowerCase();
}

/** `a` and `b` name the same file, or one is a folder the other is in. */
const clash = (a: string, b: string): boolean =>
  a === b || a.startsWith(`${b}/`) || b.startsWith(`${a}/`);

/** What is said of `files` (`Conductor.elsewhere`) that another tree of the repo changes too. */
export const apartNote = (files: readonly string[]): string =>
  `also changed in another working tree of this repo: ${files.join(", ")}; the merge will have to put the two together`;

export class Conductor {
  /** task key -> its feature, task and what it holds */
  private readonly tasks = new Map<string, HeldFiles & { feature: string; task: string }>();
  /** key -> how many of its runs are on (a chat's turn may start another inside itself) */
  private readonly runs = new Map<string, number>();
  /** key -> how many of its runs are in the repo's checks, not writing */
  private readonly checks = new Map<string, number>();
  private readonly labels = new Map<string, string>();
  /** key -> when it last wrote a file (ms) */
  private readonly lastWrite = new Map<string, number>();
  /** key -> when its runs began (ms): what it wrote since then it may have left half done */
  private readonly began = new Map<string, number>();
  /** key -> the tree its runs write in (`keyOf(".", cwd)`) */
  private readonly trees = new Map<string, string>();
  private chats: () => readonly ChatHold[] = () => [];
  /** set and replaced at every move: whoever waits looks again */
  private moved = new Latch();
  private readonly off: boolean;
  private readonly quietMs: number;
  private readonly now: () => number;

  /** `off`: a company server, where the repos are on its users' machines and nothing is held. `now`: the clock (ms). */
  constructor(opts: { off?: boolean; quietMs?: number; now?: () => number } = {}) {
    this.off = opts.off ?? false;
    this.quietMs = opts.quietMs ?? QUIET_MS;
    this.now = opts.now ?? Date.now;
  }

  /** Where the chats' holds come from: their open changes (`Changes.held`). */
  watch(chats: () => readonly ChatHold[]): void {
    this.chats = chats;
  }

  /** What is held or written moved (a change decided, a turn over): whoever waits looks again. */
  wake(): void {
    const moved = this.moved;
    this.moved = new Latch();
    moved.set();
  }

  /** Every job's holds but `me`'s. */
  private holds(me: string): HeldFiles[] {
    const out: HeldFiles[] = [...this.tasks.values()].filter((t) => t.key !== me);
    for (const c of this.chats()) {
      const key = chatHolder(c.chat).key;
      if (key === me) continue;
      const files = new Map(c.files.map((f) => [keyOf(f, c.cwd), f]));
      const label = `change #${c.id} of chat ${c.chat}`;
      out.push({ key, label, root: keyOf(".", c.cwd), files });
    }
    return out;
  }

  private writing(key: string): boolean {
    return (this.runs.get(key) ?? 0) > 0 && (this.checks.get(key) ?? 0) === 0;
  }

  /** `key` writes in the tree `root` (a job not seen running yet may write anywhere). */
  private within(key: string, root: string): boolean {
    return (this.trees.get(key) ?? root) === root;
  }

  /**
   * `h` is about to write `file` -> null, and the file is `h`'s from now on (a task's until its
   * change is decided; a chat's change keeps it itself); or why not, for the model: another job
   * holds it. A file outside the repo `cwd` is nobody's.
   */
  refuse(h: Holder, file: string, cwd: string): string | null {
    if (this.off) return null;
    const rel = relativeTo(resolveReal(cwd), resolveReal(path.resolve(cwd, file)));
    if (rel === null || rel === ".") return null;
    const key = keyOf(rel, cwd);
    for (const other of this.holds(h.key)) {
      for (const k of other.files.keys()) {
        if (key === k || key.startsWith(`${k}/`)) {
          return (
            `${rel} is held by ${other.label} until that change is approved or rejected: leave it` +
            " as it is. Do what you can without it, and say what waits on it."
          );
        }
      }
    }
    this.lastWrite.set(h.key, this.now());
    this.labels.set(h.key, h.label);
    this.trees.set(h.key, keyOf(".", cwd)); // what it wrote is in this tree
    this.tasks.get(h.key)?.files.set(key, rel);
    return null;
  }

  /**
   * Holds for task `h`, as if it had written `files` (paths in the repo `cwd`): a task that starts
   * holds what it declared; after a restart, what it had written.
   */
  hold(h: Holder, files: readonly string[], cwd: string): void {
    if (this.off || h.feature === undefined || h.task === undefined) return;
    let t = this.tasks.get(h.key);
    if (t === undefined) {
      const { key, label } = h;
      t = { key, label, feature: h.feature, task: h.task, root: keyOf(".", cwd), files: new Map() };
      this.tasks.set(h.key, t);
    }
    for (const f of files) t.files.set(keyOf(f, cwd), f);
  }

  /**
   * Plan task `h` may start: none of the files it `declared` is held by another job, and none
   * goes with a file of a job writing now. Until then it waits; `say` tells its feature why (and
   * when it starts after a wait). Then it holds what it declared.
   */
  async admit(
    h: Holder,
    declared: readonly string[],
    cwd: string,
    signal: AbortSignal,
    say: (text: string) => Promise<void>,
  ): Promise<void> {
    if (this.off) return;
    const mine = new Map(declared.map((f) => [keyOf(f, cwd), f]));
    let told = "";
    for (;;) {
      const graph = await cochange(cwd);
      const moved = this.moved; // a move from here on wakes the wait below
      const why = this.blocked(h.key, mine, graph, cwd);
      if (why === null) break;
      if (why !== told) {
        told = why;
        await say(`${h.label} waits: ${why}`);
      }
      await moved.wait(signal);
    }
    this.hold(h, declared, cwd); // before any await: nothing can take them in between
    if (told) await say(`${h.label} starts`);
  }

  /** Why the files `mine` cannot be started on yet, or null. */
  private blocked(
    me: string,
    mine: Map<string, string>,
    graph: Graph | null,
    cwd: string,
  ): string | null {
    const others = this.holds(me);
    for (const o of others) {
      for (const [k, shown] of o.files) {
        if ([...mine.keys()].some((d) => clash(d, k))) {
          return `${shown} is held by ${o.label} until that change is approved or rejected`;
        }
      }
    }
    if (graph === null) return null;
    const root = `${keyOf(".", cwd)}/`;
    const inRepo = (k: string): string | null => (k.startsWith(root) ? k.slice(root.length) : null);
    for (const o of others) {
      if (!this.writing(o.key)) continue;
      for (const [k, shown] of o.files) {
        const theirs = inRepo(k);
        if (theirs === null) continue;
        for (const [d, wanted] of mine) {
          const ours = inRepo(d);
          if (ours === null) continue;
          for (const a of graph.files(ours)) {
            for (const b of graph.files(theirs)) {
              const p = graph.pair(a, b);
              if (a !== b && coupled(p)) {
                const who = this.labels.get(o.key) ?? o.label; // the job writing, not its change
                return (
                  `${wanted} goes with ${shown} (changed together in ${p.shared} of ${p.union}` +
                  ` commits), and ${who} is writing now`
                );
              }
            }
          }
        }
      }
    }
    return null;
  }

  /**
   * The tasks of `feature` that still hold their files: the others' are given back (their change
   * was decided, or the feature moved on, stopped or started over).
   */
  settle(feature: string, holding: ReadonlySet<string>): void {
    let freed = false;
    for (const [key, t] of this.tasks) {
      if (t.feature === feature && !holding.has(t.task)) {
        this.tasks.delete(key);
        freed = true;
      }
    }
    if (freed) this.wake();
  }

  /** `fn` is a run of `h` that writes in the tree `cwd`: others see it writing while it runs. */
  async running<T>(h: Holder, cwd: string, fn: () => Promise<T>): Promise<T> {
    if (this.off) return fn();
    this.labels.set(h.key, h.label);
    this.trees.set(h.key, keyOf(".", cwd));
    const n = this.runs.get(h.key) ?? 0;
    if (n === 0) this.began.set(h.key, this.now());
    this.runs.set(h.key, n + 1);
    try {
      return await fn();
    } finally {
      const left = (this.runs.get(h.key) ?? 1) - 1;
      if (left > 0) this.runs.set(h.key, left);
      else {
        this.runs.delete(h.key);
        this.began.delete(h.key);
      }
      this.wake();
    }
  }

  /** `fn` runs the repo's checks for `h`: it is not writing meanwhile, even inside a run. */
  async checking<T>(h: Holder, fn: () => Promise<T>): Promise<T> {
    if (this.off) return fn();
    this.labels.set(h.key, h.label);
    this.checks.set(h.key, (this.checks.get(h.key) ?? 0) + 1);
    this.wake();
    try {
      return await fn();
    } finally {
      const n = (this.checks.get(h.key) ?? 1) - 1;
      if (n > 0) this.checks.set(h.key, n);
      else this.checks.delete(h.key);
    }
  }

  /** A shell command of `h` ran: it may have written files no file tool announced. */
  wrote(h: Holder): void {
    if (!this.off) this.lastWrite.set(h.key, this.now());
  }

  /** `key` is writing and wrote a file in this run: the repo may hold its work half done. */
  private dirty(key: string): boolean {
    return (
      this.writing(key) && (this.lastWrite.get(key) ?? -1) >= (this.began.get(key) ?? Infinity)
    );
  }

  /** Who but `me` has work half done in the tree `cwd` now, or wrote a file there since `since` (ms). */
  busy(me: Holder, since: number, cwd: string): string[] {
    const root = keyOf(".", cwd);
    const out = new Set<string>();
    for (const key of this.runs.keys()) {
      if (key !== me.key && this.within(key, root) && this.dirty(key))
        out.add(this.labels.get(key) ?? key);
    }
    for (const [key, at] of this.lastWrite) {
      if (key !== me.key && this.within(key, root) && at >= since)
        out.add(this.labels.get(key) ?? key);
    }
    return [...out];
  }

  /** Whether a job runs in the tree `cwd` now, or left files in it that a human has not decided on yet (a Reject would put them back). */
  inUse(cwd: string): boolean {
    const root = keyOf(".", cwd);
    return (
      [...this.runs.keys()].some((k) => this.trees.get(k) === root) ||
      this.holds("").some((h) => h.root === root && h.files.size > 0)
    );
  }

  /** Resolves once no job but `me` has work half done in the tree `cwd`, or after `quietMs` all the same. */
  async quiet(me: Holder, cwd: string, signal?: AbortSignal): Promise<void> {
    const root = keyOf(".", cwd);
    const until = this.now() + this.quietMs;
    for (;;) {
      const moved = this.moved;
      const half = (k: string) => k !== me.key && this.within(k, root) && this.dirty(k);
      if (![...this.runs.keys()].some(half)) return;
      const left = until - this.now();
      if (left <= 0) return;
      try {
        await withTimeout(moved.wait(signal), left);
      } catch (e) {
        if ((e as Error).name === "TimeoutError") return;
        throw e;
      }
    }
  }

  /** The files `h`'s open change holds that another job holds too (a shell command wrote them), as `file (label)`. */
  shared(h: Holder): string[] {
    const mine = this.chats().find((c) => chatHolder(c.chat).key === h.key);
    if (mine === undefined) return [];
    const others = this.holds(h.key);
    const out: string[] = [];
    for (const f of mine.files) {
      const key = keyOf(f, mine.cwd);
      const other = others.find((o) => [...o.files.keys()].some((k) => clash(key, k)));
      if (other !== undefined) out.push(`${f} (${other.label})`);
    }
    return out;
  }

  /**
   * The `files` of `h` (in the tree `cwd`) that a job writing in another tree of the repo holds
   * too (a feature in its own worktree), as `file (label)`: the merge will have to put both together.
   */
  elsewhere(h: Holder, files: readonly string[], cwd: string): string[] {
    if (this.off) return [];
    const root = keyOf(".", cwd);
    const inside = (k: string, r: string): string | null =>
      k.startsWith(`${r}/`) ? k.slice(r.length + 1) : null;
    const others = this.holds(h.key).filter((o) => o.root !== root);
    const out: string[] = [];
    for (const f of files) {
      const mine = inside(keyOf(f, cwd), root);
      if (mine === null) continue;
      const other = others.find((o) =>
        [...o.files.keys()].some((k) => {
          const theirs = inside(k, o.root);
          return theirs !== null && clash(mine, theirs);
        }),
      );
      if (other !== undefined) out.push(`${f} (${other.label})`);
    }
    return out;
  }
}
