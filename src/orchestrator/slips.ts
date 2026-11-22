/**
 * The words a feature shows its humans and its reviewers, built from its state: the gate
 * slips (spec, change, bugs, done), what the reviews left open, and the prompt of a review.
 * Pure: no I/O, and nothing here changes a feature.
 */
import { pyDumps, pyRound, splitLines } from "../compat.ts";
import { type Criterion, describe, type Finding, Role, type Spec } from "../domain.ts";
import { text as checksText } from "../flow.ts";
import type { Change, Feature, Limits, Review } from "./state.ts";

/** `json.dumps(obj, indent=2)`: how an object is put in a prompt. */
export const dump = (obj: unknown): string => pyDumps(obj, 2);

/** `- [read] text`; `bullet` is `1.` where the criteria are numbered. */
export function criterionLine(c: Criterion, bullet = "-"): string {
  return `${bullet} [${c.verify}] ${c.text}`;
}

/** A spec's criteria as lines; an older log's plain-string criterion has no verifier and is skipped. */
export function criterionLines(spec: Spec): string[] {
  return spec.acceptance_criteria
    .filter((c) => typeof c === "object" && c !== null)
    .map((c) => criterionLine(c));
}

/**
 * The spec gate slip: stories, criteria with who can check each, and the open
 * questions with the answer the spec assumes (*).
 */
export function specText(spec: Spec): string {
  const lines: string[] = [
    spec.title,
    ...spec.user_stories.map((s) => `- ${s}`),
    "",
    "Acceptance criteria:",
    ...criterionLines(spec),
  ];
  const questions = spec.questions ?? []; // a spec an older log or a person made may have none
  if (questions.length > 0) {
    lines.push("", "Questions (approving keeps the answers marked *):");
    questions.forEach((q, i) => {
      lines.push(`${i + 1}. ${q.question}`);
      q.options.forEach((o, j) => {
        lines.push(`   ${j === q.recommended ? "*" : "-"} ${o}`);
      });
    });
  }
  return lines.join("\n");
}

/** A finding blocks (a fix round) at this priority and confidence or better. */
export function blocks(x: Finding, limits: Limits): boolean {
  return x.priority <= limits.block_priority && x.confidence >= limits.block_confidence;
}

/** `- [P1 · 90%] title (owner · path:line)`, then the body indented. */
export function findingsText(found: readonly Finding[]): string {
  return found
    .map(
      (x) =>
        `- [P${x.priority} · ${pyRound(x.confidence * 100)}%] ${x.title}` +
        ` (${x.owner} · ${x.location})` +
        splitLines(x.body)
          .map((ln) => `\n  ${ln}`)
          .join(""),
    )
    .join("\n");
}

/** QA's last report (null before its first): what it saw in the app is as old as that. */
function qa(f: Feature): Review | null {
  return f.reports.findLast(([who]) => who === Role.QUALITY_ASSURANCE)?.[1] ?? null;
}

/**
 * The acceptance criteria QA saw hold in the running app in its last review -> the
 * screenshot showing each (the service keeps only screenshots that exist).
 */
export function seenRunning(f: Feature): Map<string, string> {
  const criteria = f.spec?.acceptance_criteria ?? [];
  const out = new Map<string, string>();
  for (const v of (qa(f)?.verified ?? []) as { criterion: number; shot: string }[]) {
    if (0 < v.criterion && v.criterion <= criteria.length) {
      out.set(criteria[v.criterion - 1].text, v.shot);
    }
  }
  return out;
}

/** The screenshots a gate slip shows: `{feature, shots: [{name, note}]}`. */
export type Shots = { feature: string; shots: { name: string; note: string }[] };

/**
 * The done gate's pictures: every screenshot of QA's last review, with the criterion
 * it shows when it is the proof of one.
 */
export function shotsOf(f: Feature): Shots | null {
  const proves = new Map([...seenRunning(f)].map(([text, shot]) => [shot, text]));
  const shots = (qa(f)?.shots ?? []).map((name) => ({ name, note: proves.get(name) ?? "" }));
  return shots.length > 0 ? { feature: f.id, shots } : null;
}

/**
 * What the reviews left, a paragraph each: findings still open (no progress, or rounds
 * used up), notes below the blocking bar, and what only a run or a person can check
 * (less what QA saw hold in the running app).
 */
export function leftOpen(f: Feature, limits: Limits): string[] {
  const latest = new Map(f.reports); // reviewer -> its last report
  const still = [...latest.values()].flatMap((r) => r.findings.filter((x) => blocks(x, limits)));
  const notes = new Map<string, Finding>();
  for (const [, r] of f.reports) {
    for (const x of r.findings) if (!blocks(x, limits)) notes.set(x.title, x);
  }
  const seen = seenRunning(f);
  const check = new Set<string>([
    // an older log's criteria may be plain strings: nobody can verify those, so none is listed
    ...(f.spec?.acceptance_criteria ?? [])
      .filter(
        (c) => typeof c === "object" && c !== null && c.verify !== "read" && !seen.has(c.text),
      )
      .map((c) => c.text),
    ...f.reports.flatMap(([, r]) => r.unverified),
  ]);
  const parts: string[] = [];
  if (still.length > 0) parts.push(`Not fixed:\n${findingsText(still)}`);
  if (notes.size > 0) {
    parts.push(`Notes (below the bar, they do not block):\n${findingsText([...notes.values()])}`);
  }
  if (check.size > 0) {
    parts.push(
      `Check these yourself, reading cannot settle them:\n${[...check].map((c) => `- ${c}`).join("\n")}`,
    );
  }
  return parts;
}

/** Deploy? plus what QA saw in the running app and what the reviews left. */
export function doneText(f: Feature, limits: Limits): string {
  const parts = leftOpen(f, limits);
  const notFixed = parts.length > 0 && parts[0].startsWith("Not fixed:");
  const ran = (
    [
      ["qa", "QA"],
      ["security", "security"],
    ] as const
  )
    .filter(([s]) => f.steps.has(s))
    .map(([, name]) => name);
  const head = notFixed
    ? "Findings below were not fixed. Deploy anyway?"
    : ran.length > 0
      ? `${ran.join(" and ")} passed. Deploy to prod?`
      : `The ${f.flow} flow has no review. Deploy to prod?`;
  const seen = seenRunning(f);
  if (seen.size > 0) {
    const lines = [...seen].map(([text, shot]) => `- ${text} (${shot})`).join("\n");
    parts.unshift(`Seen holding in the running app (screenshot):\n${lines}`);
  }
  return [head, ...parts].join("\n\n");
}

/**
 * The change gate slip: what the coder reports, what the repo's checks said, then what
 * to look at first (`would`: why the gate would have passed on its own) and what is worth
 * knowing.
 */
export function changeText(change: Change, would = ""): string {
  const { checks, held, hints, ...rest } = change;
  let body = describe(rest);
  if (checks && checks.length > 0) body += `\n\nChecks:\n${checksText(checks)}`;
  if (held && held.length > 0) {
    const head = would ? `Look at these first (it would have passed on its own: ${would})` : "";
    body += `\n\n${head || "Look at these first"}:\n${held.map((h) => `- ${h}`).join("\n")}`;
  }
  if (hints && hints.length > 0) body += `\n\nAlso:\n${hints.map((h) => `- ${h}`).join("\n")}`;
  return body;
}

/**
 * What a reviewer is asked. After a fix round the one that filed the findings checks only
 * those and the fix; a reviewer new to the feature sees every approved change.
 */
export function reviewText(f: Feature, role: Role): string {
  const criteria = dump(f.spec?.acceptance_criteria ?? []);
  if (f.fix_round && f.findings_by === role) {
    return (
      `Re-review after fix round ${f.fix_round}. Check only these findings from your last` +
      ` review:\n${dump(f.findings)}\nand the fix:\n${dump(f.changes)}\nReport a listed` +
      " finding again only if it is still there, a new one only if the fix introduced it."
    );
  }
  if (f.fix_round && role === Role.QUALITY_ASSURANCE) {
    return (
      "This fix answers security findings. Check it breaks none of the acceptance" +
      ` criteria:\n${criteria}\nThe fix:\n${dump(f.changes)}`
    );
  }
  if (role === Role.QUALITY_ASSURANCE) {
    return (
      `Review the change against the acceptance criteria:\n${criteria}\n` +
      `The change, by task:\n${dump(f.shipped)}`
    );
  }
  return `Security-review the change, by task:\n${dump(f.shipped)}`;
}
