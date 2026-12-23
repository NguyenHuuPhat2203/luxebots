/** What a feature's events teach the project's memory: its name, plan, approved changes and every human answer at a gate. */

import type { HarnessMemory, Memory } from "../memory/index.ts";
import { By, type Feature, Gate, title } from "./state.ts";

export class MemoryFeed {
  private readonly memory: Pick<Memory, "harness" | "fresh">;
  private rebuilt = false;

  constructor(memory: Pick<Memory, "harness" | "fresh">) {
    this.memory = memory;
  }

  /**
   * Rebuild the memory from the event log, once: when its file is new (the first open of the
   * graph; a company server never resumes). An older graph is not replayed, so what the human
   * deleted from it stays deleted; live events feed it as they come.
   */
  rebuild(features: readonly Readonly<Feature>[]): void {
    if (this.rebuilt) return; // once: a later call would bring back what the human deleted
    this.rebuilt = true;
    if (!this.memory.fresh) return;
    for (const f of features) this.feed(f, { before: 0, settle: false });
  }

  /**
   * What the feature's new events teach the memory: its name and request, the plan's tasks and
   * files (once it has one, approved by a human or not asked), the changes approved, every
   * human answer at a gate (`decided` keeps the rejections and the answers given with a
   * reason). `before`: how many decisions were already fed. `planned`: the plan was already
   * recorded. `settle` is off when rebuilding from the log: those gates were answered long
   * ago, and the facts written since belong to the gates still to come.
   */
  feed(
    f: Readonly<Feature>,
    {
      before,
      planned = false,
      settle = true,
    }: { before: number; planned?: boolean; settle?: boolean },
  ): void {
    const h: HarnessMemory = this.memory.harness;
    h.feature(f.id, title(f), f.request);
    if (f.planned && !planned) {
      h.planned(
        f.id,
        f.planned.tasks.map((t) => [t.id, String(t.role), t.files]),
      );
    }
    for (let n = before; n < f.decisions.length; n++) {
      const d = f.decisions[n];
      const task: string | null = d.task_id;
      let files = task ? [...(f.touched.get(task) ?? [])] : [];
      if (task && files.length === 0 && f.planned) {
        files = [...(f.planned.tasks.find((t) => t.id === task)?.files ?? [])];
      }
      h.decided(
        f.id,
        n,
        { gate: d.gate, task, approved: d.approved, by: d.by, reason: d.reason },
        files,
      );
      if (settle) h.settle(f.id, task, { approved: d.approved, human: d.by === By.HUMAN });
      if (d.approved && d.gate === Gate.CHANGE && task) {
        const shipped = (f.changes.get(task) ?? f.shipped.get(task))?.files;
        h.changed(f.id, task, shipped && shipped.length > 0 ? shipped : files);
      }
    }
  }
}
