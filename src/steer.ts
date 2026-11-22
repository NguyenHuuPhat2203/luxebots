/**
 * The steering loop: what keeps going wrong across a project's features, and the rule or
 * check that would stop it. It reads what humans rejected at the gates and why, what
 * reviewers found, which checks failed and what halted; a model groups the repeats and
 * proposes, for each, one line for the repo's CLAUDE.md or one check for its checks file.
 * Nothing is applied until the human picks a proposal: then the chat's developer makes
 * that one edit.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { COMMON, loadPersona, PERSONAS } from "./agents.ts";
import type { Brain } from "./brain.ts";
import * as checks from "./checks.ts";
import { pyRound, ValueError } from "./compat.ts";
import { type Finding, newBrainRequest } from "./domain.ts";
import type { Orchestrator } from "./orchestrator/service.ts";
import type { Feature } from "./orchestrator/state.ts";
import { ALIASES } from "./settings.ts";

export const USAGE = "usage: /steer (what keeps repeating, with a fix for each) | /steer apply <n>";
const RULES = 6000; // characters of the repo's CLAUDE.md shown to the model
const SCHEMA = {
  type: "object",
  properties: {
    patterns: {
      type: "array",
      maxItems: 5,
      items: {
        type: "object",
        properties: {
          problem: { type: "string" },
          seen: { type: "integer" },
          kind: { type: "string", enum: ["rule", "check"] },
          proposal: { type: "string" },
        },
        required: ["problem", "seen", "kind", "proposal"],
        additionalProperties: false,
      },
    },
  },
  required: ["patterns"],
  additionalProperties: false,
};
const APPLY: Record<string, string> = {
  rule:
    "Add it to the repo's CLAUDE.md (create the file if there is none) as one or two" +
    " lines, in the section where it belongs. Change nothing else.",
  check:
    `Add it to ${checks.FILE} as a check (\`[checks.<name>]\`, \`run = "<command>"\`,` +
    " `timeout = <seconds>`; create the file if there is none), after confirming the command" +
    " exists and passes in this repo as it is now. Change nothing else.",
};

/** One thing that keeps going wrong, with the rule or check that would stop it. */
export interface Proposal {
  problem: string;
  seen: number;
  kind: "rule" | "check";
  proposal: string;
}

/** One line per thing that went wrong, the feature's id first. */
export function evidence(features: Feature[]): string[] {
  const out: string[] = [];
  for (const f of features) {
    for (const d of f.decisions) {
      if (!d.approved && d.reason) {
        out.push(`${f.id} · a human rejected the ${d.gate} gate: ${d.reason}`);
      }
    }
    const found = new Map<string, [string, Finding]>();
    for (const [who, r] of f.reports) for (const x of r.findings) found.set(x.title, [who, x]);
    for (const [who, x] of found.values()) {
      out.push(`${f.id} · ${who} found (P${x.priority}): ${x.title}`);
    }
    const failed = new Map<string, number>();
    for (const name of f.check_failed) failed.set(name, (failed.get(name) ?? 0) + 1);
    for (const [name, n] of failed) {
      out.push(`${f.id} · check \`${name}\` failed ${n}x on a coder's change`);
    }
    if (f.halted) out.push(`${f.id} · halted: ${f.halted}`);
  }
  return out;
}

export class Steer {
  private readonly orch: Orchestrator;
  private readonly brain: Brain;
  private readonly repo: string;
  /** of the last report, in this process only */
  proposals: Proposal[] = [];

  constructor(orch: Orchestrator, brain: Brain, repo: string) {
    this.orch = orch;
    this.brain = brain;
    this.repo = repo;
  }

  /**
   * Ask the model what repeats -> the report for the chat; its proposals are kept
   * for `/steer apply <n>`.
   */
  async report(): Promise<string> {
    const features = this.orch.features();
    const lines = evidence(features);
    if (lines.length < 2) {
      return (
        `steer: nothing to compare yet (${lines.length} event in ${features.length} features).` +
        " It reads reject reasons, review findings, failed checks and halts."
      );
    }
    const rules = path.join(this.repo, "CLAUDE.md");
    const known =
      existsSync(rules) && statSync(rules).isFile()
        ? readFileSync(rules, "utf-8").slice(0, RULES)
        : "(none)";
    const result = await this.brain.run(
      newBrainRequest({
        system_prompt: `${loadPersona(path.join(PERSONAS, "steer"))}\n\n${COMMON}`,
        instruction: `Evidence:\n${lines.join("\n")}\n\nCLAUDE.md:\n${known}`,
        cwd: this.repo,
        model: ALIASES.haiku,
        effort: "low",
        output_schema: SCHEMA,
        max_turns: 2,
        max_budget_usd: 0.2,
        claude_code: false,
      }),
    );
    if (result.is_error) throw new Error(result.error || result.text);
    this.proposals = (result.structured as { patterns: Proposal[] } | null)?.patterns ?? [];
    const head = `steer: ${lines.length} events in ${features.length} features ($${pyRound(result.cost_usd, 3).toFixed(3)})`;
    if (this.proposals.length === 0) return `${head}: nothing repeats`;
    const out = [`${head}, ${this.proposals.length} repeat:`];
    this.proposals.forEach((p, i) => {
      out.push(`${i + 1}. [${p.kind} · seen ${p.seen}x] ${p.problem}`);
      out.push(`   → ${p.proposal}`);
    });
    out.push("/steer apply <n>: the developer of this chat makes that one edit.");
    return out.join("\n");
  }

  /** The last report's proposals, numbered as `/steer apply <n>`. */
  status(): (Proposal & { n: number })[] {
    return this.proposals.map((p, i) => ({
      n: i + 1,
      kind: p.kind,
      problem: p.problem,
      seen: p.seen,
      proposal: p.proposal,
    }));
  }

  /** Proposal #n of the last report. */
  proposal(n: string): Proposal {
    // ponytail: ASCII digits only; Python's str.isdigit also takes other Unicode digits
    if (!(/^[0-9]+$/.test(n) && Number(n) > 0 && Number(n) <= this.proposals.length)) {
      throw new ValueError(`no proposal #${n}: run /steer first, then pick one of its numbers`);
    }
    return this.proposals[Number(n) - 1];
  }

  /** Proposal #n of the last report, as what the developer is asked to do. */
  request(n: string): string {
    const p = this.proposal(n);
    return (
      "The human picked this proposal from the steering report (problems that kept" +
      ` repeating in review and at the gates): ${p.problem}\n\n${APPLY[p.kind]}\n\n` +
      `Proposal: ${p.proposal}`
    );
  }
}
