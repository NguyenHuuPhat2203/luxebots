/** The turns of the chats: one at a time per chat, which of them a Stop reaches, and how a chat's last one ended. */
import { abortable, type Handle, isAbort, Lock } from "../std/aio.ts";
import type { Background } from "../std/background.ts";

export type Ended = "done" | "stopped" | "failed";

const RANK: Readonly<Record<Ended, number>> = { done: 0, stopped: 1, failed: 2 };

export interface TurnsOptions {
  /** Runs the turns. */
  readonly background: Background;
  /** Says `text` in `chat` (the chat hears `stopped`). */
  readonly say: (chat: string, text: string) => Promise<void>;
  /** A chat's turn began (`running`) or its last one ended; called only when that changes. */
  readonly onTurn?: (chat: string, running: boolean, ended?: Ended) => void;
}

export class Turns {
  private readonly background: Background;
  private readonly say: TurnsOptions["say"];
  private readonly onTurn: TurnsOptions["onTurn"];
  /** A chat's turns share its sessions: the next one waits; other chats run alongside. */
  private readonly locks = new Map<string, Lock>();
  /** The handles of a chat's turns that have not settled: what `stop` aborts. */
  private readonly handles = new Map<string, Set<Handle<void>>>();
  /** Turns whose lock body began (not dropped while they waited). */
  private readonly begun = new WeakSet<AbortSignal>();
  /** Turns a `stop` dropped while they waited: the chat hears `stopped` once, from another. */
  private readonly quiet = new WeakSet<AbortSignal>();
  /** Turns that hit an error they said in the chat (the turn still resolves). */
  private readonly failures = new WeakSet<AbortSignal>();
  /** The worst way a settled turn ended, while the chat's other turns go on. */
  private readonly worst = new Map<string, Ended>();

  constructor(opts: TurnsOptions) {
    this.background = opts.background;
    this.say = opts.say;
    this.onTurn = opts.onTurn;
  }

  /**
   * Run `turn` as the next turn of `chat`: it waits for the chat's running one (`alone`). Its
   * handle is kept until it settles, and `onTurn` hears when the chat's first turn starts and
   * when its last one is done (how that one ended).
   */
  start(chat: string, turn: (signal: AbortSignal) => Promise<void>): Handle<void> {
    const h = this.background.spawn((signal) => this.alone(chat, turn, signal));
    const mine = this.handles.get(chat) ?? new Set<Handle<void>>();
    this.handles.set(chat, mine);
    mine.add(h);
    if (mine.size === 1) this.onTurn?.(chat, true);
    h.promise.then(
      () => this.settled(chat, mine, h, this.failed(h.signal) ? "failed" : "done"),
      (e) =>
        this.settled(chat, mine, h, isAbort(e) && !this.failed(h.signal) ? "stopped" : "failed"),
    );
    return h;
  }

  /** A turn is over; when it was the chat's last, the worst way any of them ended is told. */
  private settled(chat: string, set: Set<Handle<void>>, h: Handle<void>, ended: Ended): void {
    set.delete(h);
    const before = this.worst.get(chat) ?? "done";
    const worst = RANK[ended] > RANK[before] ? ended : before;
    if (set.size > 0) {
      this.worst.set(chat, worst);
      return;
    }
    this.worst.delete(chat);
    this.handles.delete(chat);
    this.onTurn?.(chat, false, worst);
  }

  /** The turn of `signal` said an error in its chat (it still resolves): it ends `failed`. */
  fail(signal: AbortSignal): void {
    this.failures.add(signal);
  }

  /** Whether the turn of `signal` said an error in its chat. */
  failed(signal: AbortSignal): boolean {
    return this.failures.has(signal);
  }

  /**
   * One turn of a chat at a time. Stop (abort) ends what was running or queued: a queued
   * turn is dropped at once, a running one is waited for until it has stopped and let go
   * of the chat's lock; the chat is told `stopped` (once per `stop`: see `quiet`).
   */
  private async alone(
    chat: string,
    turn: (signal: AbortSignal) => Promise<void>,
    signal: AbortSignal,
  ): Promise<void> {
    let lock = this.locks.get(chat);
    if (lock === undefined) {
      lock = new Lock();
      this.locks.set(chat, lock);
    }
    const started = Promise.withResolvers<void>();
    const run = lock.run(async () => {
      started.resolve();
      signal.throwIfAborted(); // dropped while it waited: it never begins
      this.begun.add(signal);
      await turn(signal);
    });
    run.catch(() => {}); // a dropped turn rejects later, when the lock reaches it
    try {
      await abortable(started.promise, signal);
      await run;
      signal.throwIfAborted(); // Stop came during a step that cannot be interrupted
    } catch (e) {
      if (isAbort(e) && !this.quiet.has(signal)) await this.say(chat, "stopped");
      throw e;
    }
  }

  /**
   * Stop every turn of `chat`, the running one and those waiting in line; false: there was
   * none. The chat hears `stopped` once: the turn that had begun says it, those dropped while
   * they waited stay quiet (when none had begun, the first of them says it).
   */
  stop(chat: string): boolean {
    const mine = this.handles.get(chat);
    if (mine === undefined) return false;
    const all = [...mine];
    let loud = all.some((h) => this.begun.has(h.signal));
    for (const h of all) {
      if (!this.begun.has(h.signal)) {
        if (loud) this.quiet.add(h.signal);
        loud = true;
      }
      h.abort();
    }
    return true;
  }

  /** A turn of `chat` runs or waits in line. */
  running(chat: string): boolean {
    return this.handles.has(chat);
  }

  /** How many chats currently have a turn running or waiting in line. */
  activeCount(): number {
    return this.handles.size;
  }
}
