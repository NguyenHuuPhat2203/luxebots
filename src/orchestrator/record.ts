/**
 * The record of a finished feature, written into the repo it changed (`PATH`): what was
 * asked, the spec, the plan, what changed, and every answer at a gate with its reason.
 * The harness's own log never reaches an agent; a file in the repo does, so the next
 * feature's business-analyst and tech-lead can read what was decided before and why.
 */
import type { Plan } from "../core/domain.ts";
import { checkVerdict, redactTokens } from "../core/flow.ts";
import { decimals } from "../std/compat.ts";
import { criterionLines, leftOpen, seenRunning } from "./slips.ts";
import { By, DEFAULT_LIMITS, type Feature, type Limits, oneLine, title } from "./state.ts";

export const PATH = "docs/features/{id}.md";

export function record(f: Feature, limits: Limits = DEFAULT_LIMITS): string {
  const spec = f.spec;
  const out: string[] = [
    `# ${title(f)}`,
    `Feature \`${f.id}\` · cost $${decimals(f.costUsd, 2)} · fix rounds: ${f.fixRound}`,
    `## Request\n${f.request.trim()}`,
  ];
  if (spec) {
    const lines = spec.userStories.map((s) => `- ${s}`);
    lines.push("", "Acceptance criteria:");
    lines.push(...criterionLines(spec));
    if (spec.questions.length > 0) {
      lines.push("", "Open questions and the answer the spec went with:");
      for (const q of spec.questions) lines.push(`- ${q.question} ${q.options[q.recommended]}`);
    }
    out.push(`## Spec\n${lines.join("\n")}`);
  }
  const tasks = (plan: Plan): string =>
    plan.tasks
      .map(
        (t) =>
          `- \`${t.id}\` · ${t.role}${t.model ? ` (${t.model})` : ""} · ${t.files.length > 0 ? t.files.join(", ") : "files not named"}:` +
          ` ${oneLine(t.instruction)}`,
      )
      .join("\n");
  if (f.planned) out.push(`## Plan\n${tasks(f.planned)}`);
  for (const [i, plan] of f.fixPlans.entries()) {
    out.push(`### Fix round ${i + 1}\n${tasks(plan)}`);
  }
  if (f.shipped.size > 0) {
    const lines: string[] = [];
    for (const [task, change] of f.shipped) {
      lines.push(`- \`${task}\`: ${oneLine(change.summary, 400)}`);
      if (change.files.length > 0) lines.push(`  files: ${change.files.join(", ")}`);
      if (change.checks && change.checks.length > 0) {
        const text = change.checks.map((c) => `${c.name} ${checkVerdict(c.ok)}`).join(", ");
        lines.push(`  checks: ${text}`);
      }
    }
    out.push(`## Changes\n${lines.join("\n")}`);
  }
  if (f.decisions.length > 0) {
    const lines = f.decisions.map((d) => {
      const where = d.gate + (d.taskId ? ` (task ${d.taskId})` : "");
      const verdict = d.approved ? "approved" : "rejected";
      const by = d.by === By.HUMAN ? "" : ` by ${d.by}`;
      const why = d.reason ? `: ${oneLine(d.reason, 400)}` : "";
      return `- ${where}: ${verdict}${by}${why}`;
    });
    out.push(`## Decisions at the gates\n${lines.join("\n")}`);
  }
  const seen = seenRunning(f);
  if (seen.size > 0) {
    const lines = [...seen].map(([text, shot]) => `- ${text} (screenshot \`${shot}\`)`);
    out.push(`## Seen holding in the running app\n${lines.join("\n")}`);
  }
  const { parts } = leftOpen(f, limits);
  if (parts.length > 0) out.push(`## Left open\n${parts.join("\n\n")}`);
  return redactTokens(`${out.join("\n\n")}\n`);
}
