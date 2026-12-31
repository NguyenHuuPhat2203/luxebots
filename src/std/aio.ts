import { setTimeout as delay } from "node:timers/promises";

export function isAbort(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  return (
    ("name" in error && error.name === "AbortError") ||
    ("code" in error && error.code === "ABORT_ERR")
  );
}

export function abortError(signal: AbortSignal): unknown {
  return isAbort(signal.reason)
    ? signal.reason
    : new DOMException("This operation was aborted", { name: "AbortError", cause: signal.reason });
}

export async function sleep(durationMs: number, signal?: AbortSignal): Promise<void> {
  try {
    await delay(durationMs, undefined, { signal });
  } catch (error) {
    throw signal?.aborted ? abortError(signal) : error;
  }
}

export function untilAborted<Value>(promise: Promise<Value>, signal?: AbortSignal): Promise<Value> {
  if (!signal) return promise;
  return new Promise<Value>((resolve, reject): void => {
    if (signal.aborted) {
      reject(abortError(signal));
      return;
    }
    const onAbort = (): void => reject(abortError(signal));
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(resolve, reject).finally(() => signal.removeEventListener("abort", onAbort));
  });
}

class TimeoutError extends Error {
  override name = "TimeoutError";
}

export function withTimeout<Value>(promise: Promise<Value>, timeoutMs: number): Promise<Value> {
  let timer: NodeJS.Timeout | undefined;
  const expiry = Promise.withResolvers<never>();
  timer = setTimeout(
    (): void => expiry.reject(new TimeoutError(`timed out after ${timeoutMs} ms`)),
    timeoutMs,
  );
  return Promise.race([promise, expiry.promise]).finally(() => clearTimeout(timer));
}

type Waiter<Value> = ((value: Value) => void) & { isUrgent?: () => boolean };

interface WaitOptions {
  readonly signal?: AbortSignal;
  readonly isUrgent?: () => boolean;
}

function waitInLine<Value>(line: Waiter<Value>[], options: WaitOptions = {}): Promise<Value> {
  const { signal, isUrgent } = options;
  return new Promise<Value>((resolve, reject): void => {
    if (signal?.aborted) {
      reject(abortError(signal));
      return;
    }
    const wake: Waiter<Value> = (value: Value): void => {
      signal?.removeEventListener("abort", onAbort);
      resolve(value);
    };
    const onAbort = (): void => {
      line.splice(line.indexOf(wake), 1);
      if (signal) reject(abortError(signal));
    };
    wake.isUrgent = isUrgent;
    line.push(wake);
    signal?.addEventListener("abort", onAbort, { once: true });
  });
}

export class Lock {
  private isHeld: boolean = false;
  private readonly waiters: Waiter<void>[] = [];

  async run<Value>(task: () => Promise<Value>, signal?: AbortSignal): Promise<Value> {
    if (this.isHeld) await waitInLine(this.waiters, { signal });
    this.isHeld = true;
    try {
      return await task();
    } finally {
      const next = this.waiters.shift();
      if (next) next();
      else this.isHeld = false;
    }
  }
}

export interface SlotOptions {
  readonly signal?: AbortSignal;
  readonly beforeWait?: (limit: number) => Promise<void>;
  readonly isUrgent?: () => boolean;
}

export class Slots {
  private readonly limit: () => number;
  private currentLimit: number = 0;
  private taken: number = 0;
  private readonly waiters: Waiter<void>[] = [];

  constructor(limit: () => number) {
    this.limit = limit;
  }

  async run<Value>(task: () => Promise<Value>, options: SlotOptions = {}): Promise<Value> {
    const { signal, beforeWait, isUrgent } = options;
    this.currentLimit = this.limit();
    this.admitWaiters();
    if (this.isFull()) await beforeWait?.(this.currentLimit);
    if (this.isFull()) await waitInLine(this.waiters, { signal, isUrgent });
    else this.taken += 1;
    try {
      return await task();
    } finally {
      this.release();
    }
  }

  async hold<Value>(task: () => Promise<Value>): Promise<Value> {
    this.taken += 1;
    try {
      return await task();
    } finally {
      this.release();
    }
  }

  async lendPlaceWhile<Value>(task: () => Promise<Value>): Promise<Value> {
    this.release();
    try {
      return await task();
    } finally {
      this.taken += 1;
    }
  }

  private release(): void {
    this.taken -= 1;
    this.admitWaiters();
  }

  private isFull(): boolean {
    return this.waiters.length > 0 || this.taken >= this.currentLimit;
  }

  private admitWaiters(): void {
    while (this.waiters.length > 0 && this.taken < this.currentLimit) {
      const urgent = this.waiters.findIndex((waiter) => waiter.isUrgent?.());
      const [wake] = this.waiters.splice(Math.max(urgent, 0), 1);
      this.handPlaceTo(wake);
    }
  }

  private handPlaceTo(wake: Waiter<void> | undefined): void {
    this.taken += 1;
    wake?.();
  }
}

export class Queue<Item> {
  private readonly items: Item[] = [];
  private readonly receivers: Waiter<Item>[] = [];
  private maxWaiting: number = Number.POSITIVE_INFINITY;
  private overflowed: () => void = (): void => undefined;

  boundTo(maxWaiting: number, overflowed: () => void): void {
    this.maxWaiting = maxWaiting;
    this.overflowed = overflowed;
  }

  put(item: Item): void {
    const receive = this.receivers.shift();
    if (receive) {
      receive(item);
      return;
    }
    this.items.push(item);
    if (this.items.length > this.maxWaiting) this.overflowed();
  }

  get(signal?: AbortSignal): Promise<Item> {
    if (signal?.aborted) return Promise.reject(abortError(signal));
    if (this.items.length === 0) return waitInLine(this.receivers, { signal });
    const [first] = this.items.splice(0, 1);
    return Promise.resolve(first);
  }

  get size(): number {
    return this.items.length;
  }

  remove(matches: (item: Item) => boolean): Item | undefined {
    const index = this.items.findIndex(matches);
    return index < 0 ? undefined : this.items.splice(index, 1)[0];
  }

  empty(): boolean {
    return this.items.length === 0;
  }
}

export class Latch {
  private isSet: boolean = false;
  private readonly waiters: Waiter<void>[] = [];

  set(): void {
    this.isSet = true;
    for (const wake of this.waiters.splice(0)) wake();
  }

  wait(signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return Promise.reject(abortError(signal));
    if (this.isSet) return Promise.resolve();
    return waitInLine(this.waiters, { signal });
  }
}

export interface TaskHandle<Value> {
  readonly promise: Promise<Value>;
  readonly signal: AbortSignal;
  readonly done: boolean;
  abort(): void;
}

export function startTask<Value>(task: (signal: AbortSignal) => Promise<Value>): TaskHandle<Value> {
  const controller = new AbortController();
  const promise = (async (): Promise<Value> => task(controller.signal))();
  let isDone = false;
  const markDone = (): void => {
    isDone = true;
  };
  promise.then(markDone, markDone);
  return {
    promise,
    signal: controller.signal,
    get done(): boolean {
      return isDone;
    },
    abort: (): void => controller.abort(),
  };
}
