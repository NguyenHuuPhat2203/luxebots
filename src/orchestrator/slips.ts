import {
  type Criterion,
  describeForHumans,
  type FeatureSpec,
  type Finding,
  Role,
} from "../core/domain.ts";
import { checksText, checkVerdict } from "../core/flow.ts";
import type { MethodReviewData, Shots, SquadKind } from "../core/wire.ts";
import { redactTokens } from "../std/redact.ts";
import { decimals, splitLines } from "../std/text.ts";
import type { Json } from "../std/values.ts";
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

export function featureTitle(
  feature: Feature,
  limit: number = TITLE_MAX_CHARACTERS,
  clean: (text: string) => string = (text: string): string => text,
): string {
  return (
    oneLine(clean(feature.spec?.title ?? ""), limit) ||
    oneLine(clean(feature.request), limit) ||
    feature.id
  );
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

export function specText(spec: FeatureSpec, squad: SquadKind = "software"): string {
  const lines: string[] = [
    spec.title,
    ...spec.userStories.map((story) => `- ${story}`),
    "",
    SQUAD_SLIPS[squad].criteriaHead,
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

const BLOCKS_THE_CLAIM_AT_PRIORITY = 1;

const blocksTheClaim = (finding: Finding): boolean =>
  finding.priority <= BLOCKS_THE_CLAIM_AT_PRIORITY;

const objectionText = (finding: Finding): string =>
  `${finding.title}: ${finding.body} (${finding.location})`;

function objectionsText(found: readonly Finding[]): string {
  return found
    .map((finding) =>
      splitLines(
        `- ${blocksTheClaim(finding) ? "Blocks the claim." : "Weakens it."} ${objectionText(finding)}`,
      ).join("\n  "),
    )
    .join("\n");
}

interface FoundByReview {
  readonly role: Role;
  readonly blocking: readonly Finding[];
  readonly report: Review;
}

interface BugsSlip {
  readonly text: string;
  readonly data: Json | null;
}

function softwareBugs(feature: Feature, found: FoundByReview): BugsSlip {
  const head = found.report.summary ? `${found.report.summary}\n\n` : "";
  const shots = found.role === Role.QUALITY_ASSURANCE ? shotsOf(feature) : null;
  return { text: head + findingsText(found.blocking), data: shots && { ...shots } };
}

function methodReview(_feature: Feature, found: FoundByReview): BugsSlip {
  const [claim = "", ...rest] = found.report.summary.split(/\n\s*\n/);
  const checked = rest.join("\n\n");
  const findings = found.report.findings.toSorted((left, right) => left.priority - right.priority);
  const count = `${findings.length} objection${findings.length === 1 ? "" : "s"}`;
  const data: MethodReviewData = {
    squad: "research",
    claim,
    checked,
    objections: findings.map((finding) => ({
      blocks: blocksTheClaim(finding),
      text: objectionText(finding),
    })),
  };
  const parts = [`Method review: ${count}`, claim, objectionsText(findings), checked];
  return { text: parts.filter(Boolean).join("\n\n"), data: { ...data } };
}

interface SquadSlips {
  readonly criteriaHead: string;
  readonly reviewSteps: readonly { readonly step: string; readonly name: string }[];
  readonly notFixed: string;
  readonly finishQuestion: string;
  readonly changesHead: string;
  readonly listsUnseenCriteria: boolean;
  readonly specHead: string;
  readonly answerHead: string;
  readonly notesHead: string;
  readonly findings: (found: readonly Finding[]) => string;
  readonly sentBack: (report: Review, blocking: Finding[]) => Finding[];
  readonly bugs: (feature: Feature, found: FoundByReview) => BugsSlip;
  readonly gateData: (data: Json | null) => Json | null;
  readonly doneData: (feature: Feature) => Json | null;
  readonly fixInstruction: (findings: string) => string;
  readonly firstReview: (criteria: string, shipped: string) => string;
}

const researchData = (data: Json | null): Json => ({ ...data, squad: "research" });

export const SQUAD_SLIPS: Record<SquadKind, SquadSlips> = {
  software: {
    criteriaHead: "Acceptance criteria:",
    reviewSteps: [
      { step: "qa", name: "QA" },
      { step: "security", name: "security" },
    ],
    notFixed: "Findings below were not fixed.",
    finishQuestion: "Approve to finish? (the deploy is yours to do)",
    changesHead: "Changes:",
    listsUnseenCriteria: true,
    specHead: "## Spec",
    answerHead: "### Acceptance Criteria",
    notesHead: "## QA & Security Notes",
    findings: findingsText,
    sentBack: (_report: Review, blocking: Finding[]): Finding[] => blocking,
    bugs: softwareBugs,
    gateData: (data: Json | null): Json | null => data,
    doneData: (feature: Feature): Json | null => {
      const shots = shotsOf(feature);
      return shots && { ...shots };
    },
    fixInstruction: (findings: string): string => `Fix these review findings:\n${findings}`,
    firstReview: (criteria: string, shipped: string): string =>
      `Review the change against the acceptance criteria:\n${criteria}\n` +
      `The change, by task:\n${shipped}`,
  },
  research: {
    criteriaHead: "What would count as an answer:",
    reviewSteps: [{ step: "qa", name: "Method review" }],
    notFixed: "Objections below were not fixed.",
    finishQuestion: "Approve the report to finish?",
    changesHead: "Experiments:",
    listsUnseenCriteria: false,
    specHead: "## Question",
    answerHead: "### What would count as an answer",
    notesHead: "## Method review",
    findings: objectionsText,
    sentBack: (report: Review): Finding[] => [...report.findings],
    bugs: methodReview,
    gateData: researchData,
    doneData: (): Json => researchData(null),
    fixInstruction: (findings: string): string =>
      "Answer these objections of the method review, then bring research/<topic>/report.md up to" +
      ` date:\n${findings}`,
    firstReview: (criteria: string, shipped: string): string =>
      "Try to break the claims of the report in research/<topic>/report.md. What would count as" +
      ` an answer:\n${criteria}\nThe experiments, by task:\n${shipped}`,
  },
};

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
  const words = SQUAD_SLIPS[feature.squad];
  const parts: string[] = [];
  if (open.length > 0) parts.push(`Not fixed:\n${words.findings(open)}`);
  if (notes.size > 0) {
    parts.push(`Notes (below the bar, they do not block):\n${words.findings([...notes.values()])}`);
  }
  if (toCheck.size > 0) {
    parts.push(`Check these yourself, reading cannot settle them:\n${bullets([...toCheck])}`);
  }
  return { parts, open };
}

function leftToCheck(feature: Feature, latest: readonly Review[]): Set<string> {
  const seen = seenRunning(feature);
  const listed = SQUAD_SLIPS[feature.squad].listsUnseenCriteria;
  const unseen = ((listed && feature.spec?.acceptanceCriteria) || [])
    .filter((criterion) => criterion.verify !== "read" && !seen.has(criterion.text))
    .map((criterion) => criterion.text);
  return new Set([...unseen, ...latest.flatMap((report) => report.unverified)]);
}

function doneQuestion(feature: Feature): string {
  if (feature.git === null) return SQUAD_SLIPS[feature.squad].finishQuestion;
  if (feature.mergeRequest?.state === "open")
    return `Approve to push the fix to ${feature.mergeRequest.ref}?`;
  return `Approve to push it and open its request to merge into ${feature.git.base}?`;
}

function doneHeadline(feature: Feature, open: readonly Finding[]): string {
  const words = SQUAD_SLIPS[feature.squad];
  if (open.length > 0) return words.notFixed;
  const ran = words.reviewSteps
    .filter(({ step }) => feature.steps.has(step))
    .map(({ name }) => name);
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
  return [`${SQUAD_SLIPS[feature.squad].changesHead}\n${bullets(rows)}`];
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
  return SQUAD_SLIPS[feature.squad].firstReview(criteria, promptJson(feature.shipped));
}

function specSection(spec: FeatureSpec, squad: SquadKind): string[] {
  const words = SQUAD_SLIPS[squad];
  const lines = spec.userStories.map((story) => `- ${story}`);
  if (spec.acceptanceCriteria.length > 0) {
    if (lines.length > 0) lines.push("");
    lines.push(words.answerHead, ...criterionLines(spec));
  }
  return lines.length > 0 ? [`${words.specHead}\n\n${lines.join("\n")}`] : [];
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
  const head = SQUAD_SLIPS[feature.squad].notesHead;
  return lines.length > 0 ? [`${head}\n\n${lines.join("\n\n")}`] : [];
}

export function prBody(
  feature: Feature,
  limits: Limits,
  secrets: Readonly<Record<string, string>> = {},
): string {
  const sections: string[] = feature.issue ? [`Closes #${feature.issue.number}`] : [];
  sections.push(`## Request\n\n${feature.request || feature.id}`);
  if (feature.spec) sections.push(...specSection(feature.spec, feature.squad));
  const changes = feature.shipped.size > 0 ? feature.shipped : feature.changes;
  if (changes.size > 0) {
    const rows = [...changes].map(([taskId, change]) => changeRow(taskId, change));
    sections.push(`## Changes\n\n${rows.join("\n\n")}`);
  }
  sections.push(...qaSection(feature, limits));
  sections.push(`---\nFeature \`${feature.id}\` · Record: \`docs/features/${feature.id}.md\``);
  return redactTokens(sections.join("\n\n"), secrets);
}
