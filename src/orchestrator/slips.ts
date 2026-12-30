import {
  type Criterion,
  describeForHumans,
  type FeatureSpec,
  type Finding,
  Role,
} from "../core/domain.ts";
import { checksText, checkVerdict } from "../core/flow.ts";
import type { Shots } from "../core/wire.ts";
import { decimals, splitLines } from "../std/compat.ts";
import { redactTokens } from "../std/redact.ts";
import type { Feature, Limits, Review, TaskChange } from "./state.ts";

const mapsAsObjects = (_key: string, value: unknown): unknown =>
  value instanceof Map ? Object.fromEntries(value) : value;

export const promptJson = (value: unknown): string => JSON.stringify(value, mapsAsObjects, 2);

const ONE_LINE_MAX_CHARACTERS = 200;
const TITLE_MAX_CHARACTERS = 80;

export function oneLine(text: string, limit: number = ONE_LINE_MAX_CHARACTERS): string {
  const line = text.split(/\s+/).filter(Boolean).join(" ");
  return line.length <= limit ? line : `${line.slice(0, limit - 1)}…`;
}

export function featureTitle(feature: Feature, limit: number = TITLE_MAX_CHARACTERS): string {
  return oneLine(feature.spec?.title ?? "", limit) || oneLine(feature.request, limit) || feature.id;
}

export function undoneText(
  undone: { put: readonly string[]; left: readonly string[] },
  putBackAs: string,
): string {
  const said: string[] = [];
  if (undone.put.length > 0) said.push(`${undone.put.join(", ")} put back as ${putBackAs}`);
  if (undone.left.length > 0) {
    said.push(`${undone.left.join(", ")} left as is (changed after the coder's run)`);
  }
  return said.join("; ");
}

export function criterionLine(criterion: Criterion, bullet: string = "-"): string {
  return `${bullet} [${criterion.verify}] ${criterion.text}`;
}

export function criterionLines(spec: FeatureSpec): string[] {
  return spec.acceptanceCriteria.map((criterion) => criterionLine(criterion));
}

export function specText(spec: FeatureSpec): string {
  const lines: string[] = [
    spec.title,
    ...spec.userStories.map((story) => `- ${story}`),
    "",
    "Acceptance criteria:",
    ...criterionLines(spec),
  ];
  if (spec.questions.length > 0) {
    lines.push("", "Questions (approving keeps the answers marked *):");
    spec.questions.forEach((question, i) => {
      lines.push(`${i + 1}. ${question.question}`);
      question.options.forEach((option, j) => {
        lines.push(`   ${j === question.recommended ? "*" : "-"} ${option}`);
      });
    });
  }
  return lines.join("\n");
}

export function isBlocking(finding: Finding, limits: Limits): boolean {
  return finding.priority <= limits.blockPriority && finding.confidence >= limits.blockConfidence;
}

export function findingsText(found: readonly Finding[]): string {
  return found
    .map(
      (finding) =>
        `- [P${finding.priority} · ${decimals(finding.confidence * 100, 0)}%] ${finding.title}` +
        ` (${finding.owner} · ${finding.location})` +
        splitLines(finding.body)
          .map((line) => `\n  ${line}`)
          .join(""),
    )
    .join("\n");
}

function lastQaReport(feature: Feature): Review | null {
  return feature.reports.findLast(([who]) => who === Role.QUALITY_ASSURANCE)?.[1] ?? null;
}

export function seenRunning(feature: Feature): Map<string, string> {
  const criteria = feature.spec?.acceptanceCriteria ?? [];
  const seen = new Map<string, string>();
  for (const verified of lastQaReport(feature)?.verified ?? []) {
    if (0 < verified.criterion && verified.criterion <= criteria.length) {
      seen.set(criteria[verified.criterion - 1].text, verified.shot);
    }
  }
  return seen;
}

export function shotsOf(feature: Feature): Shots | null {
  const proves = new Map([...seenRunning(feature)].map(([text, shot]) => [shot, text]));
  const shots = (lastQaReport(feature)?.shots ?? []).map((name) => ({
    name,
    note: proves.get(name) ?? "",
  }));
  return shots.length > 0 ? { feature: feature.id, shots } : null;
}

const latestReports = (feature: Feature): Map<Role, Review> => new Map(feature.reports);

interface LeftOpen {
  parts: string[];
  open: readonly Finding[];
}

export function leftOpen(feature: Feature, limits: Limits): LeftOpen {
  const latest = [...latestReports(feature).values()];
  const found = latest.flatMap((report) => report.findings);
  const open = found.filter((finding) => isBlocking(finding, limits));
  const notes = new Map(
    found
      .filter((finding) => !isBlocking(finding, limits))
      .map((finding) => [finding.title, finding]),
  );
  const toCheck = leftToCheck(feature, latest);
  const parts: string[] = [];
  if (open.length > 0) parts.push(`Not fixed:\n${findingsText(open)}`);
  if (notes.size > 0) {
    parts.push(`Notes (below the bar, they do not block):\n${findingsText([...notes.values()])}`);
  }
  if (toCheck.size > 0) {
    parts.push(`Check these yourself, reading cannot settle them:\n${bullets([...toCheck])}`);
  }
  return { parts, open };
}

function leftToCheck(feature: Feature, latest: readonly Review[]): Set<string> {
  const seen = seenRunning(feature);
  const unseen = (feature.spec?.acceptanceCriteria ?? [])
    .filter((criterion) => criterion.verify !== "read" && !seen.has(criterion.text))
    .map((criterion) => criterion.text);
  return new Set([...unseen, ...latest.flatMap((report) => report.unverified)]);
}

function doneQuestion(feature: Feature): string {
  if (feature.git === null) return "Approve to finish? (the deploy is yours to do)";
  if (feature.mergeRequest?.state === "open")
    return `Approve to push the fix to ${feature.mergeRequest.ref}?`;
  return `Approve to push it and open its request to merge into ${feature.git.base}?`;
}

const REVIEW_STEPS: readonly { step: string; name: string }[] = [
  { step: "qa", name: "QA" },
  { step: "security", name: "security" },
];

function doneHeadline(feature: Feature, open: readonly Finding[]): string {
  if (open.length > 0) return "Findings below were not fixed.";
  const ran = REVIEW_STEPS.filter(({ step }) => feature.steps.has(step)).map(({ name }) => name);
  if (ran.length === 0) return `The ${feature.flow} flow has no review.`;
  return `${ran.join(" and ")} passed.`;
}

const SUMMARY_MAX_CHARACTERS = 400;

function seenSection(feature: Feature): string[] {
  const seen = seenRunning(feature);
  if (seen.size === 0) return [];
  const lines = bullets([...seen].map(([text, shot]) => `${text} (${shot})`));
  return [`Seen holding in the running app (screenshot):\n${lines}`];
}

function reviewsSection(feature: Feature): string[] {
  const reviews = [...latestReports(feature)].filter(([, report]) => report.summary);
  if (reviews.length === 0) return [];
  const lines = bullets(
    reviews.map(([who, report]) => `${who}: ${oneLine(report.summary, SUMMARY_MAX_CHARACTERS)}`),
  );
  return [`Reviews:\n${lines}`];
}

function changesSection(feature: Feature): string[] {
  if (feature.shipped.size === 0) return [];
  const rows = [...feature.shipped].map(([task, change]) => {
    const checks = (change.checks ?? []).map((check) => `${check.name} ${checkVerdict(check.ok)}`);
    const facts = [change.files.join(", "), ...checks].filter(Boolean).join("; ");
    const summary = oneLine(change.summary, SUMMARY_MAX_CHARACTERS);
    return `${task}: ${summary}${facts ? ` (${facts})` : ""}`;
  });
  return [`Changes:\n${bullets(rows)}`];
}

export function doneText(feature: Feature, limits: Limits): string {
  const { parts, open } = leftOpen(feature, limits);
  return [
    `${doneHeadline(feature, open)} ${doneQuestion(feature)}`,
    ...changesSection(feature),
    ...reviewsSection(feature),
    ...seenSection(feature),
    ...parts,
    `Cost $${decimals(feature.costUsd, 2)}, fix rounds: ${feature.fixRound}`,
  ].join("\n\n");
}

const bullets = (items: readonly string[]): string => items.map((item) => `- ${item}`).join("\n");

export function changeText(change: TaskChange, would: string = ""): string {
  const { checks, held, hints, ...reported } = change;
  let body = describeForHumans(reported);
  if (checks && checks.length > 0) body += `\n\nChecks:\n${checksText(checks)}`;
  if (held && held.length > 0) {
    const passed = would ? ` (it would have passed on its own: ${would})` : "";
    body += `\n\nLook at these first${passed}:\n${bullets(held)}`;
  }
  if (hints && hints.length > 0) body += `\n\nAlso:\n${bullets(hints)}`;
  return body;
}

export function earlierReviewNotes(feature: Feature, role: Role): string {
  const last = latestReports(feature).get(role);
  if (last === undefined) return "";
  const asked = new Set(
    feature.findingsBy === role ? feature.findings.map((finding) => finding.title) : [],
  );
  const notes = last.findings.filter((finding) => !asked.has(finding.title));
  let text = "";
  if (notes.length > 0) {
    text +=
      "\n\nYour last review also reported these findings. Report again each one that still holds," +
      ` even when the fix did not touch it; leave out what is settled now:\n${promptJson(notes)}`;
  }
  if (last.unverified.length > 0) {
    text +=
      "\n\nYour last review left these for a person to check. Repeat in unverified each one that" +
      ` still needs a person; leave out what is settled now:\n${bullets(last.unverified)}`;
  }
  return text;
}

export function reviewText(feature: Feature, role: Role): string {
  const criteria = promptJson(feature.spec?.acceptanceCriteria ?? []);
  if (feature.fixRound && feature.findingsBy === role) {
    return (
      `Re-review after fix round ${feature.fixRound}. Check only these findings from your last` +
      ` review:\n${promptJson(feature.findings)}\nand the fix:\n${promptJson(feature.changes)}` +
      "\nReport a listed finding again only if it is still there, a new one only if the fix" +
      " introduced it."
    );
  }
  if (role !== Role.QUALITY_ASSURANCE) {
    return `Security-review the change, by task:\n${promptJson(feature.shipped)}`;
  }
  if (feature.humanFixRequest) {
    return (
      `A human asked for this change to the finished work:\n${feature.humanFixRequest}\nCheck that the fix` +
      ` does it, and that it breaks none of the acceptance criteria:\n${criteria}\n` +
      `The fix:\n${promptJson(feature.changes)}`
    );
  }
  if (feature.fixRound) {
    return (
      "This fix answers security findings. Check it breaks none of the acceptance" +
      ` criteria:\n${criteria}\nThe fix:\n${promptJson(feature.changes)}`
    );
  }
  return (
    `Review the change against the acceptance criteria:\n${criteria}\n` +
    `The change, by task:\n${promptJson(feature.shipped)}`
  );
}

function specSection(spec: FeatureSpec): string[] {
  const lines = spec.userStories.map((story) => `- ${story}`);
  if (spec.acceptanceCriteria.length > 0) {
    if (lines.length > 0) lines.push("");
    lines.push("### Acceptance Criteria", ...criterionLines(spec));
  }
  return lines.length > 0 ? [`## Spec\n\n${lines.join("\n")}`] : [];
}

function changeRow(taskId: string, change: TaskChange): string {
  const lines: string[] = [`### ${taskId}`, change.summary || "(no summary)"];
  if (change.files.length > 0) {
    lines.push(`- Files: ${change.files.map((file) => `\`${file}\``).join(", ")}`);
  }
  if (change.checks && change.checks.length > 0) {
    const verdicts = change.checks.map((check) => `${check.name} ${checkVerdict(check.ok)}`);
    lines.push(`- Checks: ${verdicts.join(", ")}`);
  }
  return lines.join("\n");
}

function qaSection(feature: Feature, limits: Limits): string[] {
  const { parts } = leftOpen(feature, limits);
  const seen = seenRunning(feature);
  const lines: string[] = [];
  if (seen.size > 0) {
    lines.push(
      "Verified in running app:",
      ...[...seen].map(([text, shot]) => `- ${text} (${shot})`),
    );
  }
  if (parts.length > 0) {
    if (lines.length > 0) lines.push("");
    lines.push(...parts);
  }
  return lines.length > 0 ? [`## QA & Security Notes\n\n${lines.join("\n\n")}`] : [];
}

export function prBody(feature: Feature, limits: Limits): string {
  const sections: string[] = feature.issue ? [`Closes #${feature.issue.number}`] : [];
  sections.push(`## Request\n\n${feature.request || feature.id}`);
  if (feature.spec) sections.push(...specSection(feature.spec));
  const changes = feature.shipped.size > 0 ? feature.shipped : feature.changes;
  if (changes.size > 0) {
    const rows = [...changes].map(([taskId, change]) => changeRow(taskId, change));
    sections.push(`## Changes\n\n${rows.join("\n\n")}`);
  }
  sections.push(...qaSection(feature, limits));
  sections.push(`---\nFeature \`${feature.id}\` · Record: \`docs/features/${feature.id}.md\``);
  return redactTokens(sections.join("\n\n"));
}
