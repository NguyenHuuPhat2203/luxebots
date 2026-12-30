import path from "node:path";
import { personaPrompt } from "../agents/agents.ts";
import type { ModelRecord } from "../agents/model_output.ts";
import {
  integerAt,
  listAt,
  mismatch,
  recordListAt,
  recordOf,
  textAt,
} from "../agents/model_output.ts";
import type { Brain } from "../brains/brain.ts";
import type { Changes, ChatChange } from "../chat/changes.ts";
import { type Finding, newBrainRequest } from "../core/domain.ts";
import { CHECKS_FILE } from "../core/flow.ts";
import type { Proposal, ProposalRow } from "../core/wire.ts";
import type { Orchestrator } from "../orchestrator/orchestrator.ts";
import { type Feature, State } from "../orchestrator/state.ts";
import { InvalidValueError } from "../std/errors.ts";
import { isFile, readText } from "../std/files.ts";
import { decimals } from "../std/text.ts";
import type { Json } from "../std/values.ts";

export const USAGE: string =
  "usage: /retro (what keeps repeating, with a fix for each) | /retro apply <n>";
const RULES_SHOWN_CHARS = 6000;
const MAX_PATTERNS = 5;
const MIN_EVENTS_TO_COMPARE = 2;
const RETRO_MODEL = "haiku";
const RETRO_EFFORT = "low";
const RETRO_MAX_CALLS = 2;
const RETRO_MAX_BUDGET_USD = 0.2;
const COST_DECIMALS = 3;
const PROPOSAL_KINDS: readonly Proposal["kind"][] = ["rule", "check"];
const SCHEMA: Json = {
  type: "object",
  properties: {
    patterns: {
      type: "array",
      maxItems: MAX_PATTERNS,
      items: {
        type: "object",
        properties: {
          problem: { type: "string" },
          seen: { type: "integer" },
          kind: { type: "string", enum: PROPOSAL_KINDS },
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

export function failedChecks(change: ChatChange): Map<string, number> {
  const failed = new Map<string, number>();
  for (const round of change.rounds) {
    for (const check of round.results) {
      if (check.ok === false) failed.set(check.name, (failed.get(check.name) ?? 0) + 1);
    }
  }
  return failed;
}

interface EvidenceLine {
  line: string;
  key: string | null;
}

function rejectionLines(feature: Feature): EvidenceLine[] {
  return feature.decisions.flatMap((decision, index) => {
    if (decision.approved || !decision.reason) return [];
    const line = `${feature.id} · a human rejected the ${decision.gate} gate: ${decision.reason}`;
    return [{ line, key: `decision:${feature.id}:${index}` }];
  });
}

function findingLines(feature: Feature): EvidenceLine[] {
  const latestByTitle = new Map<string, { role: string; finding: Finding }>();
  for (const [role, report] of feature.reports) {
    for (const finding of report.findings) latestByTitle.set(finding.title, { role, finding });
  }
  return [...latestByTitle.values()].map(({ role, finding }) => ({
    line: `${feature.id} · ${role} found (P${finding.priority}): ${finding.title}`,
    key: null,
  }));
}

function checkLines(feature: Feature): EvidenceLine[] {
  const failed = new Map<string, number>();
  for (const name of feature.checkFailed) failed.set(name, (failed.get(name) ?? 0) + 1);
  return [...failed].map(([name, count]) => ({
    line: `${feature.id} · check \`${name}\` failed ${count}x on a coder's change`,
    key: null,
  }));
}

function haltLines(feature: Feature): EvidenceLine[] {
  if (feature.state !== State.HALTED) return [];
  return [{ line: `${feature.id} · halted: ${feature.stopReason}`, key: null }];
}

function changeEvidence(change: ChatChange): EvidenceLine[] {
  const label = `change #${change.id}`;
  const lines: EvidenceLine[] = [];
  if (change.state === "rejected" && change.reason) {
    lines.push({
      line: `${label} · a human sent it back: ${change.reason}`,
      key: `chat-decision:${change.id}`,
    });
  }
  for (const [name, count] of failedChecks(change)) {
    lines.push({
      line: `${label} · check \`${name}\` failed ${count}x on the developer's change`,
      key: null,
    });
  }
  return lines;
}

function trail(features: Feature[], changes: readonly ChatChange[]): EvidenceLine[] {
  const featureLines = features.flatMap((feature) => [
    ...rejectionLines(feature),
    ...findingLines(feature),
    ...checkLines(feature),
    ...haltLines(feature),
  ]);
  return [...featureLines, ...changes.flatMap(changeEvidence)];
}

export function evidence(features: Feature[], changes: readonly ChatChange[] = []): string[] {
  return trail(features, changes).map((entry) => entry.line);
}

interface Pattern {
  readonly proposal: Proposal;
  readonly evidence: readonly unknown[];
}

function patternOf(record: ModelRecord): Pattern {
  const kind = PROPOSAL_KINDS.find((known) => known === record.kind);
  if (kind === undefined) throw mismatch("kind is neither rule nor check");
  const proposal: Proposal = {
    problem: textAt(record, "problem"),
    seen: integerAt(record, "seen"),
    kind,
    proposal: textAt(record, "proposal"),
  };
  return { proposal, evidence: record.evidence === undefined ? [] : listAt(record, "evidence") };
}

function patternsOf(structured: unknown): Pattern[] {
  if (structured === null || structured === undefined) return [];
  return recordListAt(recordOf(structured, "the retro"), "patterns").map(patternOf);
}

function citedKeys(cited: readonly unknown[], seen: readonly EvidenceLine[]): string[] {
  const keys = cited.flatMap((lineNumber) => seen[Number(lineNumber) - 1]?.key || []);
  return [...new Set(keys)];
}

function reportText(head: string, proposals: readonly Proposal[]): string {
  if (proposals.length === 0) return `${head}: nothing repeats`;
  const lines = [`${head}, ${proposals.length} repeat:`];
  proposals.forEach((proposal, index) => {
    lines.push(`${index + 1}. [${proposal.kind} · seen ${proposal.seen}x] ${proposal.problem}`);
    lines.push(`   → ${proposal.proposal}`);
  });
  lines.push("/retro apply <n>: the developer of this chat makes that one edit.");
  return lines.join("\n");
}

type FeatureSource = Pick<Orchestrator, "features">;

interface CitedProposal {
  readonly proposal: Proposal;
  readonly decisionKeys: readonly string[];
}

export function noSuchProposal(typed: string): InvalidValueError {
  return new InvalidValueError(
    `no proposal #${typed}: run /retro first, then pick one of its numbers`,
  );
}

export class Retro {
  private readonly orchestrator: FeatureSource;
  private readonly brain: Brain;
  private readonly repo: string;
  private readonly changes: Changes;
  private lastProposals: CitedProposal[] = [];

  get proposals(): readonly Proposal[] {
    return this.lastProposals.map((cited) => cited.proposal);
  }

  constructor(orchestrator: FeatureSource, brain: Brain, repo: string, changes: Changes) {
    this.orchestrator = orchestrator;
    this.brain = brain;
    this.repo = repo;
    this.changes = changes;
  }

  async report(): Promise<string> {
    const features = this.orchestrator.features();
    const changes = this.changes.all();
    const seen = trail(features, changes);
    const scope = `${features.length} features and ${changes.length} changes`;
    if (seen.length < MIN_EVENTS_TO_COMPARE) {
      return (
        `retro: nothing to compare yet (${seen.length} event in ${scope}).` +
        " It reads reject reasons, review findings, failed checks and halts."
      );
    }
    const result = await this.askModel(seen);
    this.lastProposals = patternsOf(result.structured).map((pattern) => ({
      proposal: pattern.proposal,
      decisionKeys: citedKeys(pattern.evidence, seen),
    }));
    const cost = decimals(result.costUsd, COST_DECIMALS);
    return reportText(`retro: ${seen.length} events in ${scope} ($${cost})`, this.proposals);
  }

  private knownRules(): string {
    const file = path.join(this.repo, "CLAUDE.md");
    return isFile(file) ? readText(file).slice(0, RULES_SHOWN_CHARS) : "(none)";
  }

  private async askModel(
    seen: readonly EvidenceLine[],
  ): Promise<Awaited<ReturnType<Brain["run"]>>> {
    const numbered = seen.map((entry, index) => `${index + 1}. ${entry.line}`).join("\n");
    const result = await this.brain.run(
      newBrainRequest({
        systemPrompt: personaPrompt("retro"),
        instruction:
          `Evidence (cite the line numbers each proposal comes from, in "evidence"):\n` +
          `${numbered}\n\nCLAUDE.md:\n${this.knownRules()}`,
        cwd: this.repo,
        model: RETRO_MODEL,
        effort: RETRO_EFFORT,
        outputSchema: SCHEMA,
        maxCalls: RETRO_MAX_CALLS,
        maxBudgetUsd: RETRO_MAX_BUDGET_USD,
        claudeCode: false,
        stateless: true,
      }),
    );
    if (result.isError) throw new Error(result.error || result.text);
    return result;
  }

  status(): ProposalRow[] {
    return this.proposals.map((proposal, index) => ({
      number: index + 1,
      kind: proposal.kind,
      problem: proposal.problem,
      seen: proposal.seen,
      proposal: proposal.proposal,
    }));
  }

  decisions(number: number): readonly string[] {
    return this.picked(number).decisionKeys;
  }

  proposal(number: number): Proposal {
    return this.picked(number).proposal;
  }

  private picked(number: number): CitedProposal {
    const picked = this.lastProposals[number - 1];
    if (picked === undefined) throw noSuchProposal(String(number));
    return picked;
  }

  request(number: number): string {
    const proposal = this.proposal(number);
    return (
      "The human picked this proposal from the retro (problems that kept" +
      ` repeating in review, at the gates and in changes): ${proposal.problem}\n\n${APPLY[proposal.kind]}\n\n` +
      `Proposal: ${proposal.proposal}`
    );
  }
}
