/**
 * Tracked fire-and-forget tasks, shared by everything that runs agents, so tests and
 * shutdown can wait for all of them.
 */
import { type Handle, spawn } from "./aio.ts";

export class Background {
  private tasks = new Set<Handle<unknown>>();

  spawn<T>(fn: (signal: AbortSignal) => Promise<T>): Handle<T> {
    // Dropped inside the task, not in a settle callback: callbacks run one tick later and
    // leave a finished task visible to `waitIdle`.
    const handle: Handle<T> = spawn(async (signal) => {
      try {
        return await fn(signal);
      } finally {
        this.tasks.delete(handle);
      }
    });
    this.tasks.add(handle);
    return handle;
  }

  get idle(): boolean {
    return this.tasks.size === 0;
  }

  async waitIdle(): Promise<void> {
    while (this.tasks.size > 0) {
      await Promise.allSettled([...this.tasks].map((h) => h.promise));
    }
  }

  /**
   * Abort every task and wait until none is left, those they start while ending included: what
   * the owner's shutdown calls, so that no agent run goes on after it. A task that does not
   * watch its signal is only waited for.
   */
  async stop(): Promise<void> {
    while (this.tasks.size > 0) {
      const all = [...this.tasks];
      for (const h of all) h.abort();
      await Promise.allSettled(all.map((h) => h.promise));
    }
  }
}
