/**
 * The words a feature shows its humans and its reviewers, built from its state: the gate
 * slips (spec, change, bugs, done), what the reviews left open, and the prompt of a review.
 * Pure: no I/O, and nothing here changes a feature.
 */

import { type Criterion, describe, type FeatureSpec, type Finding, Role } from "../core/domain.ts";
import { text as checksText, checkVerdict, redactTokens } from "../core/flow.ts";
import type { Shots } from "../core/wire.ts";
import { decimals, pyDumps, splitLines } from "../std/compat.ts";
import { type Feature, type Limits, oneLine, type Review, type TaskChange } from "./state.ts";

/** `json.dumps(obj, indent=2)`: how an object is put in a prompt. */
export const dump = (obj: unknown): string => pyDumps(obj, 2);

/** `- [read] text`; `bullet` is `1.` where the criteria are numbered. */
export function criterionLine(c: Criterion, bullet = "-"): string {
  return `${bullet} [${c.verify}] ${c.text}`;
}

/** A spec's criteria as lines. */
export function criterionLines(spec: FeatureSpec): string[] {
  return spec.acceptanceCriteria.map((c) => criterionLine(c));
}

/**
 * The spec gate slip: stories, criteria with who can check each, and the open
 * questions with the answer the spec assumes (*).
 */
export function specText(spec: FeatureSpec): string {
  const lines: string[] = [
    spec.title,
    ...spec.userStories.map((s) => `- ${s}`),
    "",
    "Acceptance criteria:",
    ...criterionLines(spec),
  ];
  if (spec.questions.length > 0) {
    lines.push("", "Questions (approving keeps the answers marked *):");
    spec.questions.forEach((q, i) => {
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
  return x.priority <= limits.blockPriority && x.confidence >= limits.blockConfidence;
}

/** `- [P1 · 90%] title (owner · path:line)`, then the body indented. */
export function findingsText(found: readonly Finding[]): string {
  return found
    .map(
      (x) =>
        `- [P${x.priority} · ${decimals(x.confidence * 100, 0)}%] ${x.title}` +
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
  const criteria = f.spec?.acceptanceCriteria ?? [];
  const out = new Map<string, string>();
  for (const v of qa(f)?.verified ?? []) {
    if (0 < v.criterion && v.criterion <= criteria.length) {
      out.set(criteria[v.criterion - 1].text, v.shot);
    }
  }
  return out;
}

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
 * What the reviews left, a paragraph each (`parts`): findings still open (no progress, or
 * rounds used up: `open`), notes below the blocking bar, and what only a run or a person can
 * check (less what QA saw hold in the running app). Each reviewer's last report counts: it was
 * asked to repeat what still holds of the one before (`leftBy`).
 */
export function leftOpen(
  f: Feature,
  limits: Limits,
): { parts: string[]; open: readonly Finding[] } {
  const latest = [...new Map(f.reports).values()];
  const found = latest.flatMap((r) => r.findings);
  const open = found.filter((x) => blocks(x, limits));
  const notes = new Map(found.filter((x) => !blocks(x, limits)).map((x) => [x.title, x]));
  const seen = seenRunning(f);
  const check = new Set<string>([
    ...(f.spec?.acceptanceCriteria ?? [])
      .filter((c) => c.verify !== "read" && !seen.has(c.text))
      .map((c) => c.text),
    ...latest.flatMap((r) => r.unverified),
  ]);
  const parts: string[] = [];
  if (open.length > 0) parts.push(`Not fixed:\n${findingsText(open)}`);
  if (notes.size > 0) {
    parts.push(`Notes (below the bar, they do not block):\n${findingsText([...notes.values()])}`);
  }
  if (check.size > 0) {
    parts.push(
      `Check these yourself, reading cannot settle them:\n${[...check].map((c) => `- ${c}`).join("\n")}`,
    );
  }
  return { parts, open };
}

/** What a yes at the done gate does. The deploy is a human's act whatever they answer. */
function doneAsk(f: Feature): string {
  if (f.git === null) return "Approve to finish? (the deploy is yours to do)";
  if (f.pr?.state === "open") return `Approve to push the fix to ${f.pr.ref}?`;
  return `Approve to push it and open its request to merge into ${f.git.base}?`;
}

/** What a yes does, then what was built, what each reviewer said, what QA saw in the running app, what the reviews left and the cost. */
export function doneText(f: Feature, limits: Limits): string {
  const { parts, open } = leftOpen(f, limits);
  const ran = (
    [
      ["qa", "QA"],
      ["security", "security"],
    ] as const
  )
    .filter(([s]) => f.steps.has(s))
    .map(([, name]) => name);
  const head =
    open.length > 0
      ? "Findings below were not fixed."
      : ran.length > 0
        ? `${ran.join(" and ")} passed.`
        : `The ${f.flow} flow has no review.`;
  const seen = seenRunning(f);
  if (seen.size > 0) {
    const lines = [...seen].map(([text, shot]) => `- ${text} (${shot})`).join("\n");
    parts.unshift(`Seen holding in the running app (screenshot):\n${lines}`);
  }
  const said = new Map(f.reports); // reviewer -> its last report
  const reviews = [...said].filter(([, r]) => r.summary);
  if (reviews.length > 0) {
    const lines = reviews.map(([who, r]) => `- ${who}: ${oneLine(r.summary, 400)}`).join("\n");
    parts.unshift(`Reviews:\n${lines}`);
  }
  if (f.shipped.size > 0) {
    const lines = [...f.shipped].map(([task, c]) => {
      const checks = (c.checks ?? []).map((x) => `${x.name} ${checkVerdict(x.ok)}`);
      const facts = [c.files.join(", "), ...checks].filter(Boolean).join("; ");
      return `- ${task}: ${oneLine(c.summary, 400)}${facts ? ` (${facts})` : ""}`;
    });
    parts.unshift(`Changes:\n${lines.join("\n")}`);
  }
  parts.push(`Cost $${decimals(f.costUsd, 2)}, fix rounds: ${f.fixRound}`);
  return [`${head} ${doneAsk(f)}`, ...parts].join("\n\n");
}

/**
 * The change gate slip: what the coder reports, what the repo's checks said, then what
 * to look at first (`would`: why the gate would have passed on its own) and what is worth
 * knowing.
 */
export function changeText(change: TaskChange, would = ""): string {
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
 * For a reviewer that looks again: what else its last review said, since only its new report counts.
 * The findings this round is about are in the prompt already.
 */
export function leftBy(f: Feature, role: Role): string {
  const last = new Map(f.reports).get(role);
  if (last === undefined) return "";
  const asked = new Set(f.findingsBy === role ? f.findings.map((x) => x.title) : []);
  const notes = last.findings.filter((x) => !asked.has(x.title));
  let out = "";
  if (notes.length > 0) {
    out +=
      "\n\nYour last review also reported these findings. Report again each one that still holds," +
      ` even when the fix did not touch it; leave out what is settled now:\n${dump(notes)}`;
  }
  if (last.unverified.length > 0) {
    const left = last.unverified.map((x) => `- ${x}`).join("\n");
    out +=
      "\n\nYour last review left these for a person to check. Repeat in unverified each one that" +
      ` still needs a person; leave out what is settled now:\n${left}`;
  }
  return out;
}

/**
 * What a reviewer is asked. After a fix round the one that filed the findings checks only
 * those and the fix; a reviewer new to the feature sees every approved change.
 */
export function reviewText(f: Feature, role: Role): string {
  const criteria = dump(f.spec?.acceptanceCriteria ?? []);
  if (f.fixRound && f.findingsBy === role) {
    return (
      `Re-review after fix round ${f.fixRound}. Check only these findings from your last` +
      ` review:\n${dump(f.findings)}\nand the fix:\n${dump(f.changes)}\nReport a listed` +
      " finding again only if it is still there, a new one only if the fix introduced it."
    );
  }
  if (f.asked && role === Role.QUALITY_ASSURANCE) {
    return (
      `A human asked for this change to the finished work:\n${f.asked}\nCheck that the fix does` +
      ` it, and that it breaks none of the acceptance criteria:\n${criteria}\n` +
      `The fix:\n${dump(f.changes)}`
    );
  }
  if (f.fixRound && role === Role.QUALITY_ASSURANCE) {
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

/** What a feature's request to merge says of it, as markdown: the request, the spec, each change with its checks, what the reviews left. */
export function prBody(f: Feature, limits: Limits): string {
  // `Closes #n` works on both hosts, and closes the issue when the request is merged
  const sections: string[] = f.issue ? [`Closes #${f.issue.number}`] : [];
  sections.push(`## Request\n\n${f.request || f.id}`);

  if (f.spec) {
    const specLines: string[] = [];
    if (f.spec.userStories.length > 0) {
      specLines.push(...f.spec.userStories.map((s) => `- ${s}`));
    }
    if (f.spec.acceptanceCriteria.length > 0) {
      if (specLines.length > 0) specLines.push("");
      specLines.push("### Acceptance Criteria", ...criterionLines(f.spec));
    }
    if (specLines.length > 0) {
      sections.push(`## Spec\n\n${specLines.join("\n")}`);
    }
  }

  const changes = f.shipped.size > 0 ? f.shipped : f.changes;
  if (changes.size > 0) {
    const rows: string[] = [];
    for (const [taskId, change] of changes) {
      const lines: string[] = [`### ${taskId}`, change.summary || "(no summary)"];
      if (change.files.length > 0) {
        lines.push(`- Files: ${change.files.map((p) => `\`${p}\``).join(", ")}`);
      }
      if (change.checks && change.checks.length > 0) {
        lines.push(
          `- Checks: ${change.checks.map((c) => `${c.name} ${checkVerdict(c.ok)}`).join(", ")}`,
        );
      }
      rows.push(lines.join("\n"));
    }
    sections.push(`## Changes\n\n${rows.join("\n\n")}`);
  }

  const { parts } = leftOpen(f, limits);
  const seen = seenRunning(f);
  const qaLines: string[] = [];
  if (seen.size > 0) {
    qaLines.push(
      "Verified in running app:",
      ...[...seen].map(([text, shot]) => `- ${text} (${shot})`),
    );
  }
  if (parts.length > 0) {
    if (qaLines.length > 0) qaLines.push("");
    qaLines.push(...parts);
  }
  if (qaLines.length > 0) {
    sections.push(`## QA & Security Notes\n\n${qaLines.join("\n\n")}`);
  }

  sections.push(`---\nFeature \`${f.id}\` · Record: \`docs/features/${f.id}.md\``);
  return redactTokens(sections.join("\n\n"));
}
