import type { FeatureSummary } from "../../src/core/wire.ts";

export const WAY: readonly ["Requirements", "Plan", "Code", "Test", "Ship"] = [
  "Requirements",
  "Plan",
  "Code",
  "Test",
  "Ship",
] as const;

type Stage = {
  step: number | null;
  say: string;
  who: string;
  works?: true;
};

const STAGE: Record<string, Stage> = {
  new: { step: 0, say: "Starting", who: "business-analyst", works: true },
  spec_drafting: { step: 0, say: "Writing the requirements", who: "business-analyst", works: true },
  spec_gate: { step: 0, say: "Requirements are ready", who: "business-analyst" },
  planning: { step: 1, say: "Making the plan", who: "tech-lead", works: true },
  plan_gate: { step: 1, say: "Plan is ready", who: "tech-lead" },
  executing: { step: 2, say: "Writing code", who: "software-engineer", works: true },
  staging: { step: 3, say: "Starting the app", who: "quality-assurance", works: true },
  qa: { step: 3, say: "Testing", who: "quality-assurance", works: true },
  security: { step: 3, say: "Checking security", who: "devops-engineer", works: true },
  bugs_gate: { step: 3, say: "Bugs were found", who: "quality-assurance" },
  done_gate: { step: 4, say: "Work is ready", who: "tech-lead" },
  shipping: { step: 4, say: "Opening the pull request", who: "devops-engineer", works: true },
  ship_failed: { step: 4, say: "Could not ship", who: "devops-engineer" },
  waiting_merge: { step: 4, say: "Waiting for the merge", who: "devops-engineer" },
  deploying: { step: 4, say: "Finishing", who: "devops-engineer", works: true },
  deployed: { step: WAY.length, say: "Done", who: "tech-lead" },
  halted: { step: null, say: "Stopped", who: "tech-lead" },
  declined: { step: null, say: "Ended by you", who: "tech-lead" },
};

const ENDED_STATES: ReadonlySet<string> = new Set(["deployed", "declined", "halted"]);

export const isFeatureWorking = (state: string): boolean => STAGE[state]?.works === true;

export const isFeatureEnded = (state: string): boolean => ENDED_STATES.has(state);

const unknownStage = (state: string): Stage => ({
  step: null,
  say: state.replaceAll("_", " "),
  who: "tech-lead",
});

export function stageOf(
  feature: Pick<FeatureSummary, "state" | "tasks" | "mergeRequest" | "waiting">,
): Stage {
  const stage: Stage = STAGE[feature.state] ?? unknownStage(feature.state);
  if (feature.state === "deployed" && feature.mergeRequest?.state === "merged")
    return { ...stage, say: `Merged, ${feature.mergeRequest.ref}` };
  if (feature.state !== "executing") return stage;
  const wantedStatus: string = feature.waiting ? "gate" : "running";
  const role: string | undefined = feature.tasks.find((task) => task.status === wantedStatus)?.role;
  const { works, ...waits } = stage;
  return { ...(feature.waiting ? waits : stage), who: role ?? stage.who };
}
