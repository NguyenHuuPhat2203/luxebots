// Where a feature stands, as people say it: pure, so node checks it (tests/ui/feature_stage.test.ts).
import type { FeatureSummary } from "../../src/core/wire.ts";

/** The way of a feature, as the bar over its chat draws it. */
export const WAY = ["Requirements", "Plan", "Code", "Test", "Ship"] as const;

type Stage = {
  /** the step of `WAY` it is at; `WAY.length`: past the last; null: its state does not say */
  at: number | null;
  say: string;
  who: string;
  /** agents are at work (else it waits, or is over) */
  works?: true;
};

const STAGE: Record<string, Stage> = {
  new: { at: 0, say: "Starting", who: "business-analyst", works: true },
  spec_drafting: { at: 0, say: "Writing the requirements", who: "business-analyst", works: true },
  spec_gate: { at: 0, say: "Requirements are ready", who: "business-analyst" },
  planning: { at: 1, say: "Making the plan", who: "tech-lead", works: true },
  plan_gate: { at: 1, say: "Plan is ready", who: "tech-lead" },
  executing: { at: 2, say: "Writing code", who: "software-engineer", works: true },
  staging: { at: 3, say: "Starting the app", who: "quality-assurance", works: true },
  qa: { at: 3, say: "Testing", who: "quality-assurance", works: true },
  security: { at: 3, say: "Checking security", who: "devops-engineer", works: true },
  bugs_gate: { at: 3, say: "Bugs were found", who: "quality-assurance" },
  done_gate: { at: 4, say: "Work is ready", who: "tech-lead" },
  shipping: { at: 4, say: "Opening the pull request", who: "devops-engineer", works: true },
  ship_failed: { at: 4, say: "Could not ship", who: "devops-engineer" },
  waiting_merge: { at: 4, say: "Waiting for the merge", who: "devops-engineer" },
  deploying: { at: 4, say: "Finishing", who: "devops-engineer", works: true },
  deployed: { at: WAY.length, say: "Done", who: "tech-lead" },
  halted: { at: null, say: "Stopped", who: "tech-lead" },
  declined: { at: null, say: "Ended by you", who: "tech-lead" },
};

/** Where `f` stands. The one at work in the code step is a role with a running task; a merged request says its number. */
export function stageOf(f: Pick<FeatureSummary, "state" | "tasks" | "pr" | "waiting">): Stage {
  const s = STAGE[f.state] ?? { at: null, say: f.state.replaceAll("_", " "), who: "tech-lead" };
  if (f.state === "deployed" && f.pr?.state === "merged")
    return { ...s, say: `Merged, ${f.pr.ref}` };
  if (f.state !== "executing") return s;
  const at = f.tasks.find((t) => t.status === (f.waiting ? "gate" : "running"));
  const { works: _, ...waits } = s;
  return { ...(f.waiting ? waits : s), who: at?.role ?? s.who };
}
