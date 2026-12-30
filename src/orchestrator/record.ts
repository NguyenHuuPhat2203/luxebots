import type { FeatureSpec, Plan, PlanTask } from "../core/domain.ts";
import { checkVerdict } from "../core/flow.ts";
import { decimals } from "../std/compat.ts";
import { redactTokens } from "../std/redact.ts";
import { criterionLines, featureTitle, leftOpen, oneLine, seenRunning } from "./slips.ts";
import {
  DEFAULT_LIMITS,
  type Decision,
  DecisionSource,
  type Feature,
  type Limits,
  type TaskChange,
} from "./state.ts";

export const recordPath = (featureId: string): string => `docs/features/${featureId}.md`;

const SUMMARY_MAX_CHARACTERS = 400;

function specSection(spec: FeatureSpec): string {
  const lines = spec.userStories.map((story) => `- ${story}`);
  lines.push("", "Acceptance criteria:", ...criterionLines(spec));
  if (spec.questions.length > 0) {
    lines.push("", "Open questions and the answer the spec went with:");
    for (const question of spec.questions) {
      lines.push(`- ${question.question} ${question.options[question.recommended]}`);
    }
  }
  return `## Spec\n${lines.join("\n")}`;
}

function taskLine(task: PlanTask): string {
  const model = task.model ? ` (${task.model})` : "";
  const files = task.files.length > 0 ? task.files.join(", ") : "files not named";
  return `- \`${task.id}\` · ${task.role}${model} · ${files}: ${oneLine(task.instruction)}`;
}

const taskLines = (plan: Plan): string => plan.tasks.map(taskLine).join("\n");

function changeLines([task, change]: [string, TaskChange]): string[] {
  const lines = [`- \`${task}\`: ${oneLine(change.summary, SUMMARY_MAX_CHARACTERS)}`];
  if (change.files.length > 0) lines.push(`  files: ${change.files.join(", ")}`);
  if (change.checks && change.checks.length > 0) {
    const verdicts = change.checks.map((check) => `${check.name} ${checkVerdict(check.ok)}`);
    lines.push(`  checks: ${verdicts.join(", ")}`);
  }
  return lines;
}

function decisionLine(decision: Decision): string {
  const where = decision.gate + (decision.taskId ? ` (task ${decision.taskId})` : "");
  const answer = decision.approved ? "approved" : "rejected";
  const passedBy = decision.passedBy === DecisionSource.HUMAN ? "" : ` by ${decision.passedBy}`;
  const why = decision.reason ? `: ${oneLine(decision.reason, SUMMARY_MAX_CHARACTERS)}` : "";
  return `- ${where}: ${answer}${passedBy}${why}`;
}

function workSections(feature: Feature): string[] {
  const sections: string[] = [];
  if (feature.approvedPlan) sections.push(`## Plan\n${taskLines(feature.approvedPlan)}`);
  for (const [i, plan] of feature.fixPlans.entries()) {
    sections.push(`### Fix round ${i + 1}\n${taskLines(plan)}`);
  }
  if (feature.shipped.size > 0) {
    sections.push(`## Changes\n${[...feature.shipped].flatMap(changeLines).join("\n")}`);
  }
  if (feature.decisions.length > 0) {
    const lines = feature.decisions.map(decisionLine).join("\n");
    sections.push(`## Decisions at the gates\n${lines}`);
  }
  return sections;
}

export function record(feature: Feature, limits: Limits = DEFAULT_LIMITS): string {
  const cost = decimals(feature.costUsd, 2);
  const sections: string[] = [
    `# ${featureTitle(feature)}`,
    `Feature \`${feature.id}\` · cost $${cost} · fix rounds: ${feature.fixRound}`,
    `## Request\n${feature.request.trim()}`,
  ];
  if (feature.spec) sections.push(specSection(feature.spec));
  sections.push(...workSections(feature));
  const seen = seenRunning(feature);
  if (seen.size > 0) {
    const lines = [...seen].map(([text, shot]) => `- ${text} (screenshot \`${shot}\`)`);
    sections.push(`## Seen holding in the running app\n${lines.join("\n")}`);
  }
  const { parts } = leftOpen(feature, limits);
  if (parts.length > 0) sections.push(`## Left open\n${parts.join("\n\n")}`);
  return redactTokens(`${sections.join("\n\n")}\n`);
}
