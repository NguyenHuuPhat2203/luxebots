import path from "node:path";
import { type CochangeGraph, cochange, isCoupled } from "../repo/cochange.ts";
import { Latch, withTimeout } from "../std/aio.ts";
import { relativeTo, resolveReal } from "../std/compat.ts";

export interface Holder {
  readonly key: string;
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

export interface ChatHold {
  chat: string;
  id: number;
  cwd: string;
  files: readonly string[];
}

export interface ConductorOptions {
  off?: boolean;
  quietMs?: number;
  now?: () => number;
}

const DEFAULT_QUIET_MS: number = 10 * 60 * 1000;

interface HeldFiles {
  key: string;
  label: string;
  rootKey: string;
  files: Map<string, string>;
}

interface TaskHeldFiles extends HeldFiles {
  feature: string;
  task: string;
}

interface ChatHeldFiles {
  signature: string;
  held: HeldFiles;
}

interface WriteTarget {
  relativePath: string;
  key: string;
}

interface Blockage {
  reason: string;
  isHeld: boolean;
}

function comparable(absolutePath: string): string {
  return absolutePath.replaceAll("\\", "/").replace(/\/+$/, "").toLowerCase();
}

function holdKey(file: string, cwd: string): string {
  return comparable(resolveReal(path.resolve(cwd, file)));
}

function writeTarget(file: string, cwd: string): WriteTarget | null {
  const absolutePath = resolveReal(path.resolve(cwd, file));
  const relativePath = relativeTo(resolveReal(cwd), absolutePath);
  if (relativePath === null || relativePath === ".") return null;
  return { relativePath, key: comparable(absolutePath) };
}

const overlaps = (first: string, second: string): boolean =>
  first === second || first.startsWith(`${second}/`) || second.startsWith(`${first}/`);

const inside = (key: string, rootKey: string): string | null =>
  key.startsWith(`${rootKey}/`) ? key.slice(rootKey.length + 1) : null;

function chatHeldFiles(hold: ChatHold): HeldFiles {
  return {
    key: chatHolder(hold.chat).key,
    label: `change #${hold.id} of chat ${hold.chat}`,
    rootKey: holdKey(".", hold.cwd),
    files: new Map(hold.files.map((file) => [holdKey(file, hold.cwd), file])),
  };
}

function heldBlockage(
  others: readonly HeldFiles[],
  wanted: ReadonlyMap<string, string>,
): Blockage | null {
  const wantedKeys = [...wanted.keys()];
  for (const other of others) {
    for (const [key, shown] of other.files) {
      if (wantedKeys.some((wantedKey) => overlaps(wantedKey, key))) {
        const reason = `${shown} is held by ${other.label} until that change is approved or rejected`;
        return { reason, isHeld: true };
      }
    }
  }
  return null;
}

function sharedHistory(ours: string, theirs: string, graph: CochangeGraph): string | null {
  for (const first of graph.knownFiles(ours)) {
    for (const second of graph.knownFiles(theirs)) {
      const pair = graph.pair(first, second);
      if (first !== second && isCoupled(pair)) {
        return `changed together in ${pair.shared} of ${pair.union} commits`;
      }
    }
  }
  return null;
}

function couplingWith(
  other: HeldFiles,
  wanted: ReadonlyMap<string, string>,
  graph: CochangeGraph,
  rootKey: string,
): { wanted: string; shown: string; history: string } | null {
  for (const [key, shown] of other.files) {
    const theirs = inside(key, rootKey);
    if (theirs === null) continue;
    for (const [wantedKey, wantedFile] of wanted) {
      const ours = inside(wantedKey, rootKey);
      const history = ours === null ? null : sharedHistory(ours, theirs, graph);
      if (history !== null) return { wanted: wantedFile, shown, history };
    }
  }
  return null;
}

export const apartNote = (files: readonly string[]): string =>
  `also changed in another working tree of this repo: ${files.join(", ")}; the merge will have to put the two together`;

export class Conductor {
  private readonly tasks = new Map<string, TaskHeldFiles>();
  private chatSets = new Map<string, ChatHeldFiles>();
  private readonly runs = new Map<string, number>();
  private readonly checks = new Map<string, number>();
  private readonly labels = new Map<string, string>();
  private readonly lastWriteMs = new Map<string, number>();
  private readonly runsBeganMs = new Map<string, number>();
  private readonly trees = new Map<string, string>();
  private chats: () => readonly ChatHold[] = () => [];
  private nextMove: Latch = new Latch();
  private readonly off: boolean;
  private readonly quietMs: number;
  private readonly now: () => number;

  constructor(options: ConductorOptions = {}) {
    this.off = options.off ?? false;
    this.quietMs = options.quietMs ?? DEFAULT_QUIET_MS;
    this.now = options.now ?? Date.now;
  }

  watch(chats: () => readonly ChatHold[]): void {
    this.chats = chats;
  }

  wake(): void {
    const move = this.nextMove;
    this.nextMove = new Latch();
    move.set();
  }

  private chatHolds(): HeldFiles[] {
    const current = new Map<string, ChatHeldFiles>();
    for (const hold of this.chats()) {
      const key = chatHolder(hold.chat).key;
      const signature = [hold.id, hold.cwd, ...hold.files].join("\0");
      const known = this.chatSets.get(key);
      current.set(
        key,
        known?.signature === signature ? known : { signature, held: chatHeldFiles(hold) },
      );
    }
    this.chatSets = current;
    return [...current.values()].map((chat) => chat.held);
  }

  private holdsBut(holderKey: string): HeldFiles[] {
    return [...this.tasks.values(), ...this.chatHolds()].filter((held) => held.key !== holderKey);
  }

  private isWriting(holderKey: string): boolean {
    return (this.runs.get(holderKey) ?? 0) > 0 && (this.checks.get(holderKey) ?? 0) === 0;
  }

  private writesIn(holderKey: string, rootKey: string): boolean {
    return (this.trees.get(holderKey) ?? rootKey) === rootKey;
  }

  refusal(holder: Holder, file: string, cwd: string): string | null {
    if (this.off) return null;
    const target = writeTarget(file, cwd);
    return target === null ? null : this.targetRefusal(holder, target);
  }

  claim(holder: Holder, file: string, cwd: string): void {
    if (this.off) return;
    const target = writeTarget(file, cwd);
    if (target !== null) this.claimTarget(holder, target, cwd);
  }

  claimWrite(holder: Holder, file: string, cwd: string): string | null {
    if (this.off) return null;
    const target = writeTarget(file, cwd);
    if (target === null) return null;
    const reason = this.targetRefusal(holder, target);
    if (reason === null) this.claimTarget(holder, target, cwd);
    return reason;
  }

  private targetRefusal(holder: Holder, target: WriteTarget): string | null {
    const other = this.holdsBut(holder.key).find((held) =>
      [...held.files.keys()].some((key) => target.key === key || target.key.startsWith(`${key}/`)),
    );
    if (other === undefined) return null;
    return (
      `${target.relativePath} is held by ${other.label} until that change is approved or rejected: leave it` +
      " as it is. Do what you can without it, and say what waits on it."
    );
  }

  private claimTarget(holder: Holder, target: WriteTarget, cwd: string): void {
    this.lastWriteMs.set(holder.key, this.now());
    this.labels.set(holder.key, holder.label);
    this.trees.set(holder.key, holdKey(".", cwd));
    this.tasks.get(holder.key)?.files.set(target.key, target.relativePath);
  }

  hold(holder: Holder, files: readonly string[], cwd: string): void {
    const { key, label, feature, task } = holder;
    if (this.off || feature === undefined || task === undefined) return;
    let held = this.tasks.get(key);
    if (held === undefined) {
      held = { key, label, feature, task, rootKey: holdKey(".", cwd), files: new Map() };
      this.tasks.set(key, held);
    }
    for (const file of files) held.files.set(holdKey(file, cwd), file);
  }

  async admit(
    holder: Holder,
    declared: readonly string[],
    cwd: string,
    signal: AbortSignal,
    say: (text: string) => Promise<void>,
  ): Promise<void> {
    if (this.off) return;
    const wanted = new Map(declared.map((file) => [holdKey(file, cwd), file]));
    let told = "";
    let graph = await cochange(cwd);
    let isGraphStale = false;
    for (;;) {
      const move = this.nextMove;
      const blockage = this.blockage(holder.key, wanted, graph, cwd);
      if (isGraphStale && blockage?.isHeld !== true) {
        graph = await cochange(cwd);
        isGraphStale = false;
        continue;
      }
      if (blockage === null) break;
      if (blockage.reason !== told) {
        told = blockage.reason;
        await say(`${holder.label} waits: ${told}`);
      }
      await move.wait(signal);
      isGraphStale = true;
    }
    this.hold(holder, declared, cwd);
    if (told) await say(`${holder.label} starts`);
  }

  private blockage(
    holderKey: string,
    wanted: ReadonlyMap<string, string>,
    graph: CochangeGraph | null,
    cwd: string,
  ): Blockage | null {
    const others = this.holdsBut(holderKey);
    const held = heldBlockage(others, wanted);
    if (held !== null || graph === null) return held;
    const rootKey = holdKey(".", cwd);
    for (const other of others) {
      if (!this.isWriting(other.key)) continue;
      const coupling = couplingWith(other, wanted, graph, rootKey);
      if (coupling === null) continue;
      const writer = this.labels.get(other.key) ?? other.label;
      const reason = `${coupling.wanted} goes with ${coupling.shown} (${coupling.history}), and ${writer} is writing now`;
      return { reason, isHeld: false };
    }
    return null;
  }

  settle(feature: string, holding: ReadonlySet<string>): void {
    let isFreed = false;
    for (const [key, held] of this.tasks) {
      if (held.feature === feature && !holding.has(held.task)) {
        this.tasks.delete(key);
        isFreed = true;
      }
    }
    if (isFreed) this.wake();
  }

  async running<T>(holder: Holder, cwd: string, work: () => Promise<T>): Promise<T> {
    if (this.off) return work();
    this.labels.set(holder.key, holder.label);
    this.trees.set(holder.key, holdKey(".", cwd));
    const depth = this.runs.get(holder.key) ?? 0;
    if (depth === 0) this.runsBeganMs.set(holder.key, this.now());
    this.runs.set(holder.key, depth + 1);
    try {
      return await work();
    } finally {
      const left = (this.runs.get(holder.key) ?? 1) - 1;
      if (left > 0) this.runs.set(holder.key, left);
      else {
        this.runs.delete(holder.key);
        this.runsBeganMs.delete(holder.key);
      }
      this.wake();
    }
  }

  async checking<T>(holder: Holder, work: () => Promise<T>): Promise<T> {
    if (this.off) return work();
    this.labels.set(holder.key, holder.label);
    this.checks.set(holder.key, (this.checks.get(holder.key) ?? 0) + 1);
    this.wake();
    try {
      return await work();
    } finally {
      const left = (this.checks.get(holder.key) ?? 1) - 1;
      if (left > 0) this.checks.set(holder.key, left);
      else this.checks.delete(holder.key);
    }
  }

  wrote(holder: Holder): void {
    if (!this.off) this.lastWriteMs.set(holder.key, this.now());
  }

  private hasHalfDoneWork(holderKey: string): boolean {
    const lastWriteMs = this.lastWriteMs.get(holderKey) ?? -1;
    const beganMs = this.runsBeganMs.get(holderKey) ?? Number.POSITIVE_INFINITY;
    return this.isWriting(holderKey) && lastWriteMs >= beganMs;
  }

  busy(asker: Holder, sinceMs: number, cwd: string): string[] {
    const rootKey = holdKey(".", cwd);
    const isOtherHere = (key: string): boolean => key !== asker.key && this.writesIn(key, rootKey);
    const halfDone = [...this.runs.keys()].filter(
      (key) => isOtherHere(key) && this.hasHalfDoneWork(key),
    );
    const wroteSince = [...this.lastWriteMs]
      .filter(([key, writtenMs]) => isOtherHere(key) && writtenMs >= sinceMs)
      .map(([key]) => key);
    return [...new Set([...halfDone, ...wroteSince].map((key) => this.labels.get(key) ?? key))];
  }

  inUse(cwd: string): boolean {
    const rootKey = holdKey(".", cwd);
    return (
      [...this.runs.keys()].some((key) => this.trees.get(key) === rootKey) ||
      this.holdsBut("").some((held) => held.rootKey === rootKey && held.files.size > 0)
    );
  }

  async quiet(asker: Holder, cwd: string, signal?: AbortSignal): Promise<void> {
    const rootKey = holdKey(".", cwd);
    const deadlineMs = this.now() + this.quietMs;
    const isHalfDoneElsewhere = (key: string): boolean =>
      key !== asker.key && this.writesIn(key, rootKey) && this.hasHalfDoneWork(key);
    for (;;) {
      const move = this.nextMove;
      if (![...this.runs.keys()].some(isHalfDoneElsewhere)) return;
      const leftMs = deadlineMs - this.now();
      if (leftMs <= 0) return;
      try {
        await withTimeout(move.wait(signal), leftMs);
      } catch (error) {
        if (error instanceof Error && error.name === "TimeoutError") return;
        throw error;
      }
    }
  }

  shared(holder: Holder): string[] {
    const own = this.chats().find((hold) => chatHolder(hold.chat).key === holder.key);
    if (own === undefined) return [];
    const others = this.holdsBut(holder.key);
    const shared: string[] = [];
    for (const file of own.files) {
      const key = holdKey(file, own.cwd);
      const other = others.find((held) =>
        [...held.files.keys()].some((otherKey) => overlaps(key, otherKey)),
      );
      if (other !== undefined) shared.push(`${file} (${other.label})`);
    }
    return shared;
  }

  elsewhere(holder: Holder, files: readonly string[], cwd: string): string[] {
    if (this.off) return [];
    const rootKey = holdKey(".", cwd);
    const others = this.holdsBut(holder.key).filter((held) => held.rootKey !== rootKey);
    const apart: string[] = [];
    for (const file of files) {
      const own = inside(holdKey(file, cwd), rootKey);
      if (own === null) continue;
      const other = others.find((held) =>
        [...held.files.keys()].some((key) => {
          const theirs = inside(key, held.rootKey);
          return theirs !== null && overlaps(own, theirs);
        }),
      );
      if (other !== undefined) apart.push(`${file} (${other.label})`);
    }
    return apart;
  }
}
