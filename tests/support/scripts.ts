import { newRouterVerdict, type RoutingDecision } from "../../src/agents/lobby_agents.ts";
import { IT_DEPARTMENT } from "../../src/agents/roster.ts";
import {
  type BrainResult,
  type FeatureSpec,
  newBrainResult,
  type PlanTask,
} from "../../src/core/domain.ts";

export interface ScriptedPlan {
  readonly tasks: readonly Omit<PlanTask, "files">[];
}

export const ROUTE: RoutingDecision = newRouterVerdict({
  department: IT_DEPARTMENT,
  model: "sonnet",
  effort: "medium",
});

export const LOW_EFFORT_ROUTE: RoutingDecision = { ...ROUTE, effort: "low" };

export const SPEC: FeatureSpec = {
  title: "T",
  userStories: ["s"],
  acceptanceCriteria: [{ text: "ac1", verify: "read" }],
  questions: [],
};

export const PLAN: ScriptedPlan = {
  tasks: [{ id: "api", role: "software-engineer", instruction: "i", dependsOn: [] }],
};

export const THREE_TASK_PLAN = {
  tasks: [
    { id: "api", role: "software-engineer", instruction: "api", dependsOn: [], files: ["api.py"] },
    { id: "model", role: "ai-engineer", instruction: "model", dependsOn: [], files: ["model.py"] },
    {
      id: "screen",
      role: "ui-engineer",
      instruction: "ui",
      dependsOn: ["api"],
      files: ["ui.tsx"],
    },
  ],
};

export function result(sessionId: string, text: string, structured?: unknown): BrainResult {
  return newBrainResult({ sessionId, text, structured: structured ?? null });
}
