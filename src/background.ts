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

  async waitIdle(): Promise<void> {
    while (this.tasks.size > 0) {
      await Promise.allSettled([...this.tasks].map((h) => h.promise));
    }
  }
}
