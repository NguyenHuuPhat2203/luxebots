/**
 * The record of a finished feature, written into the repo it changed (`PATH`): what was
 * asked, the spec, the plan, what changed, and every answer at a gate with its reason.
 * The harness's own log never reaches an agent; a file in the repo does, so the next
 * feature's business-analyst and tech-lead can read what was decided before and why.
 */
import { pyRound } from "../compat.ts";
import {
  DEFAULT_LIMITS,
  type Feature,
  type Json,
  type Limits,
  leftOpen,
  seenRunning,
} from "./state.ts";

export const PATH = "docs/features/{id}.md";

function said(ok: boolean | null): string {
  return ok === true ? "passed" : ok === false ? "FAILED" : "not run";
}

function oneLine(text: string, limit = 200): string {
  const line = text.split(/\s+/).filter(Boolean).join(" ");
  return line.length <= limit ? line : `${line.slice(0, limit - 1)}…`;
}

export function record(f: Feature, limits: Limits = DEFAULT_LIMITS): string {
  const spec: Json = f.spec ?? {};
  const has = (x: unknown) => Array.isArray(x) && x.length > 0;
  const out: string[] = [
    `# ${spec.title || oneLine(f.request, 80)}`,
    `Feature \`${f.id}\` · cost $${pyRound(f.cost_usd, 2).toFixed(2)} · fix rounds: ${f.fix_round}`,
    `## Request\n${f.request.trim()}`,
  ];
  if (Object.keys(spec).length > 0) {
    const lines = spec.user_stories.map((s: string) => `- ${s}`);
    lines.push("", "Acceptance criteria:");
    lines.push(...spec.acceptance_criteria.map((c: Json) => `- [${c.verify}] ${c.text}`));
    if (has(spec.questions)) {
      lines.push("", "Open questions and the answer the spec went with:");
      for (const q of spec.questions) lines.push(`- ${q.question} ${q.options[q.recommended]}`);
    }
    out.push(`## Spec\n${lines.join("\n")}`);
  }
  if (f.planned) {
    out.push(
      `## Plan\n${f.planned.tasks
        .map(
          (t) =>
            `- \`${t.id}\` · ${t.role} · ${t.files.length > 0 ? t.files.join(", ") : "files not named"}:` +
            ` ${oneLine(t.instruction)}`,
        )
        .join("\n")}`,
    );
  }
  if (f.shipped.size > 0) {
    const lines: string[] = [];
    for (const [task, change] of f.shipped) {
      lines.push(`- \`${task}\`: ${oneLine(change.summary, 400)}`);
      if (has(change.files)) lines.push(`  files: ${change.files.join(", ")}`);
      if (has(change.checks)) {
        const text = change.checks.map((c: Json) => `${c.name} ${said(c.ok)}`).join(", ");
        lines.push(`  checks: ${text}`);
      }
    }
    out.push(`## Changes\n${lines.join("\n")}`);
  }
  if (f.decisions.length > 0) {
    const lines = f.decisions.map((d) => {
      const where = d.gate + (d.task_id ? ` (task ${d.task_id})` : "");
      const verdict = d.approved ? "approved" : "rejected";
      const by = d.by === "human" ? "" : ` by ${d.by}`;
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
  const parts = leftOpen(f, limits);
  if (parts.length > 0) out.push(`## Left open\n${parts.join("\n\n")}`);
  return `${out.join("\n\n")}\n`;
}
