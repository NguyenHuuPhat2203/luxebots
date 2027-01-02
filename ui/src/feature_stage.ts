import type { FeatureSummary, SquadKind } from "../../src/core/wire.ts";

export const WAY: readonly ["Requirements", "Plan", "Code", "Test", "Ship"] = [
  "Requirements",
  "Plan",
  "Code",
  "Test",
  "Ship",
] as const;

const WAY_NAMES: Record<SquadKind, readonly string[]> = {
  software: WAY,
  research: ["Question", "Plan", "Experiments", "Method review", "Report"],
};

const SAYS: Record<SquadKind, Partial<Record<string, string>>> = {
  software: {},
  research: {
    spec_drafting: "Framing the question",
    spec_gate: "Question is ready",
    planning: "Planning the experiments",
    executing: "Running experiments",
    staging: "Starting the method review",
    qa: "Reviewing the method",
    bugs_gate: "The method review has objections",
    done_gate: "Report is ready",
  },
};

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

type Staged = Pick<FeatureSummary, "state" | "tasks" | "mergeRequest" | "waiting" | "squad">;

export function stageOf(feature: Staged): Stage {
  const known: Stage = STAGE[feature.state] ?? unknownStage(feature.state);
  const say = SAYS[feature.squad ?? "software"][feature.state] ?? known.say;
  const stage: Stage = { ...known, say };
  if (feature.state === "deployed" && feature.mergeRequest?.state === "merged")
    return { ...stage, say: `Merged, ${feature.mergeRequest.ref}` };
  if (feature.state !== "executing") return stage;
  const wantedStatus: string = feature.waiting ? "gate" : "running";
  const role: string | undefined = feature.tasks.find((task) => task.status === wantedStatus)?.role;
  const { works, ...waits } = stage;
  return { ...(feature.waiting ? waits : stage), who: role ?? stage.who };
}

export const stepNames = (feature: Pick<FeatureSummary, "squad">): readonly string[] =>
  WAY_NAMES[feature.squad ?? "software"];

export type StepState = "past" | "works" | "waits" | "ahead";

export function stepState(index: number, stage: Pick<Stage, "step" | "works">): StepState {
  const current = stage.step ?? 0;
  if (index < current) return "past";
  if (index > current) return "ahead";
  return stage.works ? "works" : "waits";
}

export type ResearchStep = { name: string; who: string; about: string; state: StepState };

type ResearchFacts = {
  who: string;
  about: string;
  progress: (feature: Staged & Pick<FeatureSummary, "objections">) => string;
};

const noProgress = (): string => "";

function experimentsDone({ tasks }: Staged): string {
  if (tasks.length === 0) return "";
  const done = tasks.filter((task) => task.status === "done").length;
  return `${done} of ${tasks.length} done`;
}

function objectionCount(feature: Staged & Pick<FeatureSummary, "objections">): string {
  const count = feature.objections ?? 0;
  if (feature.state !== "bugs_gate" || count === 0) return "";
  return `${count} objection${count === 1 ? "" : "s"} · waiting for you`;
}

const RESEARCH_STEPS: readonly ResearchFacts[] = [
  {
    who: "business-analyst",
    about: "What we ask, the hypotheses, what would count as an answer · you sign",
    progress: noProgress,
  },
  {
    who: "tech-lead",
    about: "Experiments, data, baselines, seeds, the budget · you sign",
    progress: noProgress,
  },
  {
    who: "ai-engineer",
    about: "Each one a script and its results in research/<topic>/",
    progress: experimentsDone,
  },
  {
    who: "quality-assurance",
    about: "The reviewer tries to break the result",
    progress: objectionCount,
  },
  {
    who: "tech-lead",
    about: "report.md with every figure and how to make it again · you sign",
    progress: noProgress,
  },
];

export function researchSteps(
  feature: Staged & Pick<FeatureSummary, "objections">,
): ResearchStep[] {
  const stage = stageOf(feature);
  return RESEARCH_STEPS.map(({ who, about, progress }, index): ResearchStep => {
    const done = progress(feature);
    return {
      name: WAY_NAMES.research[index],
      who,
      about: done ? `${about} · ${done}` : about,
      state: stepState(index, stage),
    };
  });
}
