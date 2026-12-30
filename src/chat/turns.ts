import { type Handle, isAbort, Lock, untilAborted } from "../std/aio.ts";
import type { Background } from "../std/background.ts";

export type Ended = "done" | "stopped" | "failed";

const ENDED_SEVERITY: Readonly<Record<Ended, number>> = { done: 0, stopped: 1, failed: 2 };

export interface TurnsOptions {
  readonly background: Background;
  readonly say: (chat: string, text: string) => Promise<void>;
  readonly onTurn?: (chat: string, running: boolean, ended?: Ended) => void;
}

const ignoreLateRejection = (promise: Promise<unknown>): void => {
  promise.catch(() => {});
};

export class Turns {
  private readonly background: Background;
  private readonly say: TurnsOptions["say"];
  private readonly onTurn: TurnsOptions["onTurn"];
  private readonly locks = new Map<string, Lock>();
  private readonly handles = new Map<string, Set<Handle<void>>>();
  private readonly begun = new WeakSet<AbortSignal>();
  private readonly droppedSilently = new WeakSet<AbortSignal>();
  private readonly failures = new WeakSet<AbortSignal>();
  private readonly worst = new Map<string, Ended>();

  constructor(options: TurnsOptions) {
    this.background = options.background;
    this.say = options.say;
    this.onTurn = options.onTurn;
  }

  start(chat: string, turn: (signal: AbortSignal) => Promise<void>): Handle<void> {
    const handle = this.background.spawn((signal) => this.runExclusive(chat, turn, signal));
    const chatHandles = this.handles.get(chat) ?? new Set<Handle<void>>();
    this.handles.set(chat, chatHandles);
    chatHandles.add(handle);
    if (chatHandles.size === 1) this.onTurn?.(chat, true);
    const settle = (ended: Ended): void => this.settled(chat, handle, ended);
    handle.promise.then(
      () => settle(this.failed(handle.signal) ? "failed" : "done"),
      (error) => settle(isAbort(error) && !this.failed(handle.signal) ? "stopped" : "failed"),
    );
    return handle;
  }

  private settled(chat: string, handle: Handle<void>, ended: Ended): void {
    const chatHandles = this.handles.get(chat);
    chatHandles?.delete(handle);
    const before = this.worst.get(chat) ?? "done";
    const worst = ENDED_SEVERITY[ended] > ENDED_SEVERITY[before] ? ended : before;
    if (chatHandles !== undefined && chatHandles.size > 0) {
      this.worst.set(chat, worst);
      return;
    }
    this.worst.delete(chat);
    this.handles.delete(chat);
    this.locks.delete(chat);
    this.onTurn?.(chat, false, worst);
  }

  failWith(signal: AbortSignal, chat: string, text: string): Promise<void> {
    this.failures.add(signal);
    return this.say(chat, text);
  }

  failed(signal: AbortSignal): boolean {
    return this.failures.has(signal);
  }

  private async runExclusive(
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
      signal.throwIfAborted();
      this.begun.add(signal);
      await turn(signal);
    });
    ignoreLateRejection(run);
    try {
      await untilAborted(started.promise, signal);
      await run;
      signal.throwIfAborted();
    } catch (error) {
      if (isAbort(error) && !this.droppedSilently.has(signal)) await this.say(chat, "stopped");
      throw error;
    }
  }

  stop(chat: string): boolean {
    const chatHandles = this.handles.get(chat);
    if (chatHandles === undefined) return false;
    const all = [...chatHandles];
    let isSaid = all.some((handle) => this.begun.has(handle.signal));
    for (const handle of all) {
      if (!this.begun.has(handle.signal)) {
        if (isSaid) this.droppedSilently.add(handle.signal);
        isSaid = true;
      }
      handle.abort();
    }
    return true;
  }

  running(chat: string): boolean {
    return this.handles.has(chat);
  }
}
