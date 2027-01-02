import { startTask, type TaskHandle } from "./aio.ts";

export class Background {
  private readonly tasks: Set<TaskHandle<unknown>> = new Set<TaskHandle<unknown>>();

  spawn<Value>(task: (signal: AbortSignal) => Promise<Value>): TaskHandle<Value> {
    const handle: TaskHandle<Value> = startTask(async (signal: AbortSignal): Promise<Value> => {
      try {
        return await task(signal);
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
    while (this.tasks.size > 0) await this.settle([...this.tasks]);
  }

  async stop(): Promise<void> {
    while (this.tasks.size > 0) {
      const running = [...this.tasks];
      for (const handle of running) handle.abort();
      await this.settle(running);
    }
  }

  private async settle(handles: readonly TaskHandle<unknown>[]): Promise<void> {
    await Promise.allSettled(handles.map((handle) => handle.promise));
  }
}
