/**
 * What asyncio gave Python and Promises do not: cancellation, Lock, Queue, Event, wait_for.
 * Cancellation is an `AbortSignal` passed down to every wait; `isAbort` tells it apart.
 */
import { setTimeout as delay } from "node:timers/promises";

/** True for an AbortError: ours, or what Node throws when an AbortSignal aborts. */
export function isAbort(e: unknown): boolean {
  return (
    typeof e === "object" &&
    e !== null &&
    ((e as { name?: unknown }).name === "AbortError" ||
      (e as { code?: unknown }).code === "ABORT_ERR")
  );
}

/** The error a wait throws when `signal` aborts: its reason if that is an AbortError, else a new one. */
export function abortError(signal: AbortSignal): unknown {
  return isAbort(signal.reason)
    ? signal.reason
    : new DOMException("This operation was aborted", { name: "AbortError", cause: signal.reason });
}

/** asyncio.sleep: resolves after `ms`, rejects with an abort error when `signal` aborts. */
export async function sleep(ms: number, signal?: AbortSignal): Promise<void> {
  try {
    await delay(ms, undefined, { signal });
  } catch (e) {
    throw signal?.aborted ? abortError(signal) : e;
  }
}

/** Wait for `p`, but reject with an abort error as soon as `signal` aborts (`p` keeps running). */
export function untilAborted<T>(p: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return p;
  return new Promise<T>((resolve, reject) => {
    if (signal.aborted) return reject(abortError(signal));
    const onAbort = () => reject(abortError(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    p.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

/** asyncio.wait_for: `p`'s value, or a TimeoutError after `ms` (`p` keeps running). */
export function withTimeout<T>(p: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(
      () => reject(Object.assign(new Error(`timed out after ${ms} ms`), { name: "TimeoutError" })),
      ms,
    );
  });
  return Promise.race([p, late]).finally(() => clearTimeout(timer));
}

/** One who waits in a line: called to let it go on. `first`: whether it goes ahead of the others (`Slots`). */
type Waiter<T> = ((x: T) => void) & { first?: () => boolean };

/** Park a caller in `list` until something calls the function it left there. */
function park<T>(list: Waiter<T>[], signal?: AbortSignal, first?: () => boolean): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    if (signal?.aborted) return reject(abortError(signal));
    const wake: Waiter<T> = (x) => {
      signal?.removeEventListener("abort", onAbort);
      resolve(x);
    };
    wake.first = first;
    const onAbort = () => {
      list.splice(list.indexOf(wake), 1);
      reject(abortError(signal as AbortSignal));
    };
    list.push(wake);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

/** asyncio.Lock: one holder at a time, FIFO. */
export class Lock {
  private held = false;
  private waiters: Array<() => void> = [];

  /** `signal` only ends the wait for the lock, not `fn` (which gets the signal itself). */
  async run<T>(fn: () => Promise<T>, signal?: AbortSignal): Promise<T> {
    if (this.held) await park(this.waiters, signal);
    this.held = true;
    try {
      return await fn();
    } finally {
      const next = this.waiters.shift();
      if (next) next();
      else this.held = false;
    }
  }
}

/**
 * At most `limit()` holders at a time, in order of arrival, those whose `first` says so ahead
 * of the others. The limit is read each time one comes, so it may change meanwhile; a raised one
 * lets the waiters in at the next move. `hold` takes a place without waiting for one.
 */
export class Slots {
  private readonly limit: () => number;
  private max = 0;
  private taken = 0;
  private readonly waiters: Waiter<void>[] = [];

  constructor(limit: () => number) {
    this.limit = limit;
  }

  /**
   * `signal` only ends the wait for a slot, not `fn`. `waits` is told the limit before a wait.
   * `first`, asked each time a place frees, puts it ahead in the line.
   */
  async run<T>(
    fn: () => Promise<T>,
    signal?: AbortSignal,
    waits?: (limit: number) => Promise<void>,
    first?: () => boolean,
  ): Promise<T> {
    this.max = this.limit();
    this.next();
    if (this.full()) await waits?.(this.max);
    if (this.full())
      await park(this.waiters, signal, first); // who wakes it has taken the slot for it
    else this.taken += 1;
    try {
      return await fn();
    } finally {
      this.taken -= 1;
      this.next();
    }
  }

  /** `fn` with a place taken at once, over the limit if need be: someone waits for it. */
  async hold<T>(fn: () => Promise<T>): Promise<T> {
    this.taken += 1;
    try {
      return await fn();
    } finally {
      this.taken -= 1;
      this.next();
    }
  }

  /** `fn` with the place its caller holds lent out meanwhile (it only waits), taken back at once after. */
  async away<T>(fn: () => Promise<T>): Promise<T> {
    this.taken -= 1;
    this.next();
    try {
      return await fn();
    } finally {
      this.taken += 1;
    }
  }

  private full(): boolean {
    return this.waiters.length > 0 || this.taken >= this.max;
  }

  private next(): void {
    while (this.waiters.length > 0 && this.taken < this.max) {
      this.taken += 1;
      const ahead = this.waiters.findIndex((w) => w.first?.());
      const [wake] = this.waiters.splice(Math.max(ahead, 0), 1);
      wake?.();
    }
  }
}

/** asyncio.Queue (unbounded): `get` waits for an item. */
export class Queue<T> {
  private items: T[] = [];
  private getters: Array<(x: T) => void> = [];

  put(x: T): void {
    const getter = this.getters.shift();
    if (getter) getter(x);
    else this.items.push(x);
  }

  get(signal?: AbortSignal): Promise<T> {
    if (signal?.aborted) return Promise.reject(abortError(signal));
    if (this.items.length > 0) return Promise.resolve(this.items.shift() as T);
    return park(this.getters, signal);
  }

  get size(): number {
    return this.items.length;
  }

  /** Take out the first waiting item `match` accepts; undefined: none waits. */
  remove(match: (x: T) => boolean): T | undefined {
    const i = this.items.findIndex(match);
    return i < 0 ? undefined : this.items.splice(i, 1)[0];
  }

  empty(): boolean {
    return this.items.length === 0;
  }
}

/** asyncio.Event: `set` wakes every waiter; it stays set. */
export class Latch {
  private flag = false;
  private waiters: Array<() => void> = [];

  set(): void {
    this.flag = true;
    for (const wake of this.waiters.splice(0)) wake();
  }

  wait(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(abortError(signal));
    if (this.flag) return Promise.resolve();
    return park(this.waiters, signal);
  }
}

/** asyncio.Task: a running `fn` with the signal that cancels it. */
export interface Handle<T> {
  readonly promise: Promise<T>;
  readonly signal: AbortSignal;
  readonly done: boolean;
  abort(): void;
}

/** asyncio.create_task: start `fn` now; `abort()` aborts the signal `fn` was given. */
export function spawn<T>(fn: (signal: AbortSignal) => Promise<T>): Handle<T> {
  const controller = new AbortController();
  const promise = (async () => fn(controller.signal))();
  let done = false;
  // Also marks `promise` handled: a task nobody awaits must not crash the process.
  promise.then(
    () => {
      done = true;
    },
    () => {
      done = true;
    },
  );
  return {
    promise,
    signal: controller.signal,
    get done() {
      return done;
    },
    abort: () => controller.abort(),
  };
}
