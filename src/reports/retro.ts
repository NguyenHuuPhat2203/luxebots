/**
 * The retro: what keeps going wrong across a project's work, and the rule or check that
 * would stop it. It reads what humans rejected (at a feature's gates, or a chat's change) and
 * why, what reviewers found, which checks failed and what halted; a model groups the repeats
 * and proposes, for each, one line for the repo's CLAUDE.md or one check for its checks file.
 * Nothing is applied until the human picks a proposal: then the chat's developer makes
 * that one edit.
 */
import { existsSync, readFileSync, statSync } from "node:fs";
import path from "node:path";
import { personaPrompt } from "../agents/agents.ts";
import type { Brain } from "../brains/brain.ts";
import type { Changes, ChatChange } from "../chat/changes.ts";
import { type Finding, newBrainRequest } from "../core/domain.ts";
import { CHECKS_FILE } from "../core/flow.ts";
import type { Proposal, ProposalRow } from "../core/wire.ts";
import type { Orchestrator } from "../orchestrator/orchestrator.ts";
import { type Feature, State } from "../orchestrator/state.ts";
import { decimals, InvalidValueError } from "../std/compat.ts";

export const USAGE = "usage: /retro (what keeps repeating, with a fix for each) | /retro apply <n>";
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
          evidence: { type: "array", items: { type: "integer" } },
        },
        required: ["problem", "seen", "kind", "proposal", "evidence"],
        additionalProperties: false,
      },
    },
  },
  required: ["patterns"],
  additionalProperties: false,
};
const APPLY: Record<Proposal["kind"], string> = {
  rule:
    "Add it to the repo's CLAUDE.md (create the file if there is none) as one or two" +
    " lines, in the section where it belongs. Change nothing else.",
  check:
    `Add it to ${CHECKS_FILE} as a check (\`[checks.<name>]\`, \`run = "<command>"\`,` +
    " `timeout = <seconds>`; create the file if there is none), after confirming the command" +
    " exists and passes in this repo as it is now. Change nothing else.",
};

/** What each failed check of the rounds a change ran is called, once per round it failed in. */
export function failedChecks(rec: ChatChange): Map<string, number> {
  const out = new Map<string, number>();
  for (const round of rec.rounds) {
    for (const r of round.results) if (r.ok === false) out.set(r.name, (out.get(r.name) ?? 0) + 1);
  }
  return out;
}

/** One thing that went wrong: its line, and the key of the memory fact of the human's decision it came from (null: no decision). */
interface EvidenceLine {
  line: string;
  key: string | null;
}

/** What went wrong, in order: each line the feature's id (or `change #n`) first. */
function trail(features: Feature[], changes: readonly ChatChange[]): EvidenceLine[] {
  const out: EvidenceLine[] = [];
  for (const f of features) {
    f.decisions.forEach((d, n) => {
      if (!d.approved && d.reason) {
        out.push({
          line: `${f.id} · a human rejected the ${d.gate} gate: ${d.reason}`,
          key: `decision:${f.id}:${n}`,
        });
      }
    });
    const found = new Map<string, [string, Finding]>();
    for (const [who, r] of f.reports) for (const x of r.findings) found.set(x.title, [who, x]);
    for (const [who, x] of found.values()) {
      out.push({ line: `${f.id} · ${who} found (P${x.priority}): ${x.title}`, key: null });
    }
    const failed = new Map<string, number>();
    for (const name of f.checkFailed) failed.set(name, (failed.get(name) ?? 0) + 1);
    for (const [name, n] of failed) {
      out.push({ line: `${f.id} · check \`${name}\` failed ${n}x on a coder's change`, key: null });
    }
    // a declined feature's reason is the done gate's rejection, listed above
    if (f.state === State.HALTED) out.push({ line: `${f.id} · halted: ${f.halted}`, key: null });
  }
  for (const c of changes) {
    const id = `change #${c.id}`;
    if (c.state === "rejected" && c.reason) {
      out.push({ line: `${id} · a human sent it back: ${c.reason}`, key: `chat-decision:${c.id}` });
    }
    for (const [name, n] of failedChecks(c)) {
      out.push({
        line: `${id} · check \`${name}\` failed ${n}x on the developer's change`,
        key: null,
      });
    }
  }
  return out;
}

/** One line per thing that went wrong, the feature's id (or `change #n`) first. */
export function evidence(features: Feature[], changes: readonly ChatChange[] = []): string[] {
  return trail(features, changes).map((t) => t.line);
}

export class Retro {
  private readonly orch: Orchestrator;
  private readonly brain: Brain;
  private readonly repo: string;
  private readonly changes: Changes;
  /** of the last report, in this process only */
  private kept: Proposal[] = [];
  /** proposal n - 1 -> the memory keys of the decisions it cites (`enforced` retires them when its check is applied) */
  private cites: string[][] = [];

  /** The last report's proposals. */
  get proposals(): readonly Proposal[] {
    return this.kept;
  }

  constructor(orch: Orchestrator, brain: Brain, repo: string, changes: Changes) {
    this.orch = orch;
    this.brain = brain;
    this.repo = repo;
    this.changes = changes;
  }

  /**
   * Ask the model what repeats -> the report for the chat; its proposals are kept
   * for `/retro apply <n>`.
   */
  async report(): Promise<string> {
    const features = this.orch.features();
    const changes = this.changes.all();
    const seen = trail(features, changes);
    const lines = seen.map((t) => t.line);
    const of = `${features.length} features and ${changes.length} changes`;
    if (lines.length < 2) {
      return (
        `retro: nothing to compare yet (${lines.length} event in ${of}).` +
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
        systemPrompt: personaPrompt("retro"),
        instruction:
          `Evidence (cite the line numbers each proposal comes from, in "evidence"):\n` +
          `${lines.map((l, i) => `${i + 1}. ${l}`).join("\n")}\n\nCLAUDE.md:\n${known}`,
        cwd: this.repo,
        model: "haiku",
        effort: "low",
        outputSchema: SCHEMA,
        maxCalls: 2,
        maxBudgetUsd: 0.2,
        claudeCode: false,
      }),
    );
    if (result.isError) throw new Error(result.error || result.text);
    const patterns =
      (result.structured as { patterns: (Proposal & { evidence: number[] })[] } | null)?.patterns ??
      [];
    this.kept = patterns;
    this.cites = patterns.map((p) => [
      ...new Set(
        (p.evidence ?? []).flatMap((n) => {
          const key = seen[n - 1]?.key;
          return key ? [key] : [];
        }),
      ),
    ]);
    const head = `retro: ${lines.length} events in ${of} ($${decimals(result.costUsd, 3)})`;
    if (this.proposals.length === 0) return `${head}: nothing repeats`;
    const out = [`${head}, ${this.proposals.length} repeat:`];
    this.proposals.forEach((p, i) => {
      out.push(`${i + 1}. [${p.kind} · seen ${p.seen}x] ${p.problem}`);
      out.push(`   → ${p.proposal}`);
    });
    out.push("/retro apply <n>: the developer of this chat makes that one edit.");
    return out.join("\n");
  }

  /** The last report's proposals, numbered as `/retro apply <n>`. */
  status(): ProposalRow[] {
    return this.proposals.map((p, i) => ({
      n: i + 1,
      kind: p.kind,
      problem: p.problem,
      seen: p.seen,
      proposal: p.proposal,
    }));
  }

  /** The memory keys of the decisions proposal #n cites. */
  decisions(n: string): readonly string[] {
    this.proposal(n);
    return this.cites[Number(n) - 1];
  }

  /** Proposal #n of the last report. */
  proposal(n: string): Proposal {
    // ponytail: ASCII digits only; Python's str.isdigit also takes other Unicode digits
    if (!(/^[0-9]+$/.test(n) && Number(n) > 0 && Number(n) <= this.proposals.length)) {
      throw new InvalidValueError(
        `no proposal #${n}: run /retro first, then pick one of its numbers`,
      );
    }
    return this.proposals[Number(n) - 1];
  }

  /** Proposal #n of the last report, as what the developer is asked to do. */
  request(n: string): string {
    const p = this.proposal(n);
    return (
      "The human picked this proposal from the retro (problems that kept" +
      ` repeating in review, at the gates and in changes): ${p.problem}\n\n${APPLY[p.kind]}\n\n` +
      `Proposal: ${p.proposal}`
    );
  }
}
