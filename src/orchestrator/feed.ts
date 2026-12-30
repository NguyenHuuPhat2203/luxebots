import type { HarnessMemory, Memory } from "../memory/index.ts";
import { featureTitle } from "./slips.ts";
import { type Decision, DecisionSource, type Feature, Gate } from "./state.ts";

export interface FedSoFar {
  decisionCount: number;
  isPlanFed?: boolean;
  isRenamed?: boolean;
  shouldSettle?: boolean;
}

function filesOfDecision(feature: Readonly<Feature>, taskId: string | null): string[] {
  if (taskId === null) return [];
  const touched = feature.touched.get(taskId) ?? [];
  if (touched.length > 0) return [...touched];
  return [...(feature.approvedPlan?.tasks.find((task) => task.id === taskId)?.files ?? [])];
}

export class MemoryFeed {
  private readonly memory: Pick<Memory, "harness" | "fresh">;
  private isRebuilt: boolean = false;

  constructor(memory: Pick<Memory, "harness" | "fresh">) {
    this.memory = memory;
  }

  rebuild(features: readonly Readonly<Feature>[]): void {
    if (this.isRebuilt) return;
    this.isRebuilt = true;
    if (!this.memory.fresh) return;
    for (const feature of features) {
      this.feed(feature, { decisionCount: 0, isRenamed: true, shouldSettle: false });
    }
  }

  feed(feature: Readonly<Feature>, fed: FedSoFar): void {
    const { decisionCount, isPlanFed = false, isRenamed = false, shouldSettle = true } = fed;
    const harness: HarnessMemory = this.memory.harness;
    const newPlan = isPlanFed ? null : feature.approvedPlan;
    if (!isRenamed && newPlan === null && feature.decisions.length === decisionCount) return;
    harness.recordFeature(feature.id, featureTitle(feature), feature.request);
    if (newPlan !== null) {
      harness.recordPlan(
        feature.id,
        newPlan.tasks.map((task) => ({
          id: task.id,
          role: String(task.role),
          files: task.files,
        })),
      );
    }
    for (const [offset, decision] of feature.decisions.slice(decisionCount).entries()) {
      this.feedDecision(feature, decisionCount + offset, decision, shouldSettle);
    }
  }

  private feedDecision(
    feature: Readonly<Feature>,
    index: number,
    decision: Decision,
    shouldSettle: boolean,
  ): void {
    const harness: HarnessMemory = this.memory.harness;
    const { gate, taskId, approved, passedBy: answeredBy, reason } = decision;
    const files = filesOfDecision(feature, taskId);
    harness.recordDecision(
      feature.id,
      index,
      { gate, task: taskId, approved, decidedBy: answeredBy, reason },
      files,
    );
    if (shouldSettle) {
      harness.settle(feature.id, taskId, { approved, human: answeredBy === DecisionSource.HUMAN });
    }
    if (!approved || gate !== Gate.CHANGE || !taskId) return;
    const shipped = (feature.changes.get(taskId) ?? feature.shipped.get(taskId))?.files;
    harness.recordChangedFiles(feature.id, taskId, shipped && shipped.length > 0 ? shipped : files);
  }
}
