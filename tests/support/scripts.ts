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

export const SPEC: FeatureSpec = {
  title: "T",
  userStories: ["s"],
  acceptanceCriteria: [{ text: "ac1", verify: "read" }],
  questions: [],
};

export const PLAN: ScriptedPlan = {
  tasks: [{ id: "api", role: "software-engineer", instruction: "i", dependsOn: [] }],
};

export function result(sessionId: string, text: string, structured?: unknown): BrainResult {
  return newBrainResult({ sessionId, text, structured: structured ?? null });
}
