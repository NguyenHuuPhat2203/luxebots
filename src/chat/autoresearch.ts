import { randomBytes } from "node:crypto";
import path from "node:path";
import type { AgentOutcome } from "../agents/agents.ts";
import { DeveloperAgent } from "../agents/lobby_agents.ts";
import type { Brain } from "../brains/brain.ts";
import type { SessionStore } from "../brains/sessions.ts";
import {
  type AgentAssignment,
  DEFAULT_EFFORT,
  DEFAULT_MODEL,
  newAgentTask,
  Role,
  type TraceEvent,
} from "../core/domain.ts";
import { projectDir } from "../core/home.ts";
import type { Settings } from "../core/settings.ts";
import { oneLine } from "../orchestrator/slips.ts";
import * as checks from "../repo/checks.ts";
import type { Trust } from "../repo/trust.ts";
import {
  commitAll,
  createLocalWorktree,
  isRepoRoot,
  removeWorktree,
  restoreWorktree,
} from "../repo/worktree.ts";
import { isAbort, type Slots } from "../std/aio.ts";
import type { Background } from "../std/background.ts";
import { errorText } from "../std/errors.ts";
import { runToEnd } from "../std/proc.ts";
import { redactTokens } from "../std/redact.ts";
import { decimals } from "../std/text.ts";
import type { Approvals } from "./approvals.ts";

export const DEFAULT_MAX = 10;
export const DEFAULT_BUDGET_USD = 5;
const MAX_FAILURES_IN_A_ROW = 3;
const METRIC_LIMIT_S = 600;
const MAX_GOAL_CHARS = 1000;
const MAX_STATUS_GOAL_CHARS = 120;
const MAX_SUMMARY_CHARS = 160;
const MAX_COMMIT_SUMMARY_CHARS = 72;
const MAX_LINE_SUMMARY_CHARS = 100;
const SHORT_SHA_LENGTH = 7;
const RUN_ID_BYTES = 3;
const UNWATCHED_DENIED = ["WebSearch", "WebFetch"];

export const USAGE =
  'usage: /autoresearch <goal> --metric "<command>" [--lower|--higher] [--max N] [--budget <usd>] | status | stop | discard';

export type Direction = "lower" | "higher";

export interface AutoresearchGoal {
  readonly goal: string;
  readonly metric: string;
  readonly direction: Direction;
  readonly maxTries: number;
  readonly budgetUsd: number;
}

interface Flags {
  goal: string;
  metric: RegExpExecArray | null;
  higher: boolean;
  lower: boolean;
  max: string | null;
  budget: string | null;
}

const valueFlag = (name: string, value: string): RegExp =>
  new RegExp(`\\s--${name}(?:=|\\s+)${value}(?=\\s)`);

function flagsOf(typed: string): Flags {
  let rest = ` ${typed} `;
  const take = (pattern: RegExp): RegExpExecArray | null => {
    const match = pattern.exec(rest);
    if (match) rest = rest.replace(pattern, " ");
    return match;
  };
  const metric = take(valueFlag("metric", `(?:"([^"]*)"|'([^']*)'|(\\S+))`));
  const higher = take(/\s--higher(?=\s)/) !== null;
  const lower = take(/\s--lower(?=\s)/) !== null;
  const max = take(valueFlag("max", "(\\S+)"))?.[1] ?? null;
  const budget = take(valueFlag("budget", "\\$?(\\S+)"))?.[1] ?? null;
  return { goal: oneLine(rest, MAX_GOAL_CHARS), metric, higher, lower, max, budget };
}

function flagProblem({ goal, higher, lower, max, budget }: Flags, command: string): string | null {
  if (goal === "") return `no goal given. ${USAGE}`;
  if (command === "") return `--metric needs the command that prints the metric. ${USAGE}`;
  if (higher && lower) return "--lower and --higher exclude each other";
  if (max !== null && !/^\d+$/.test(max)) return "--max is a whole number of tries, 1 or more";
  if (budget !== null && !/^\d+(\.\d+)?$/.test(budget)) return "--budget is an amount in USD";
  return null;
}

export function parseGoal(typed: string): AutoresearchGoal | string {
  const flags: Flags = flagsOf(typed);
  const { metric } = flags;
  const command: string = metric === null ? "" : (metric[1] ?? metric[2] ?? metric[3]).trim();
  const problem: string | null = flagProblem(flags, command);
  if (problem !== null) return problem;
  const spec: AutoresearchGoal = {
    goal: flags.goal,
    metric: command,
    direction: flags.higher ? "higher" : "lower",
    maxTries: flags.max === null ? DEFAULT_MAX : Number(flags.max),
    budgetUsd: flags.budget === null ? DEFAULT_BUDGET_USD : Number(flags.budget),
  };
  if (spec.maxTries < 1) return "--max is a whole number of tries, 1 or more";
  if (spec.budgetUsd <= 0) return "--budget is an amount in USD above 0";
  return spec;
}

const METRIC_LINE = /^METRIC[ \t]+([A-Za-z_][\w.-]*)=([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)$/;

export interface Metric {
  name: string;
  value: number;
}

export function readMetric(output: string, name: string | null = null): Metric | null {
  let found: Metric | null = null;
  for (const line of output.split("\n")) {
    const match = METRIC_LINE.exec(line.trim());
    if (match && (name === null || match[1] === name)) {
      found = { name: match[1], value: Number(match[2]) };
    }
  }
  return found;
}

export function improves(direction: Direction, value: number, best: number): boolean {
  return direction === "lower" ? value < best : value > best;
}

export class AutoResearchError extends Error {
  override name = "AutoResearchError";
}

interface Attempt {
  readonly number: number;
  readonly summary: string;
  readonly value: number | null;
  readonly kind: "kept" | "reverted" | "failed";
  readonly result: string;
  readonly sha: string | null;
}

type Measured = ({ ok: true } & Metric) | { ok: false; why: string };

interface Run {
  readonly id: string;
  readonly chat: string;
  readonly spec: AutoresearchGoal;
  readonly branch: string;
  readonly dir: string;
  readonly stopper: AbortController;
  readonly tries: Attempt[];
  name: string | null;
  baseline: number | null;
  best: number | null;
  spentUsd: number;
  hasWorktree: boolean;
  why: string | null;
}

export interface Started {
  readonly id: string;
  readonly branch: string;
  readonly dir: string;
  readonly done: Promise<void>;
}

export interface AutoResearchDependencies {
  repo: string;
  slots: Pick<Slots, "hold">;
  brain: Brain;
  sessions: SessionStore;
  settings: Pick<Settings, "role" | "approval" | "cacheTtl">;
  approvals: Pick<Approvals, "gate" | "denyAll">;
  trust: Pick<Trust, "isTrusted" | "refusal">;
  background: Background;
  notify: (chat: string, text: string) => Promise<void>;
  trace: (chat: string, role: string, event: TraceEvent) => void;
}

const money = (usd: number): string => `$${decimals(usd, 2)}`;

const channelOf = (run: Run): string => `autoresearch:${run.id}`;

function triesTable(name: string, tries: readonly Attempt[]): string {
  if (tries.length === 0) return "none yet";
  const rows: string[] = tries.map(
    (attempt) =>
      `| ${attempt.number} | ${attempt.summary.replaceAll("|", "/")} | ${attempt.value ?? "-"} | ${attempt.result} |`,
  );
  return [`| # | what was tried | ${name} | result |`, "| --- | --- | --- | --- |", ...rows].join(
    "\n",
  );
}

function developerBrief(run: Run): string {
  const { spec } = run;
  const name: string = run.name ?? "metric";
  return [
    `Goal: ${spec.goal}`,
    "",
    `You are making a series of tries to move one metric, ${spec.direction} is better. The harness measures it, not you, with` +
      ` \`${spec.metric}\` in this folder; the last line of its output that reads \`METRIC ${name}=<number>\` is the value.` +
      " You may run it yourself to see how a change does.",
    "Make ONE focused change that you expect to move the metric, then say in one or two sentences what you tried and why.",
    "When you stop, the harness measures: a better value keeps your change (it commits it), anything else puts every file back as it was.",
    "So never commit, reset or clean, and do not edit what the metric measures with (its script, its benchmark, its tests): change the code under test. The web is closed here.",
    "",
    `Baseline ${name}=${run.baseline}. Best so far ${name}=${run.best}.`,
    "Tries so far:",
    triesTable(name, run.tries),
  ].join("\n");
}

function attemptLine(run: Run, attempt: Attempt): string {
  const what: string = attempt.value === null ? "" : `${run.name}=${attempt.value} `;
  const head: string =
    attempt.kind === "failed"
      ? `#${attempt.number} ${attempt.result}, reverted`
      : `#${attempt.number} ${what}${attempt.result}`;
  return attempt.summary === "-"
    ? head
    : `${head}: ${oneLine(attempt.summary, MAX_LINE_SUMMARY_CHARS)}`;
}

function runSummary(run: Run): string {
  const kept: Attempt[] = run.tries.filter((attempt) => attempt.kind === "kept");
  const numbers: string =
    run.name === null
      ? "nothing was measured"
      : `${run.name} ${run.baseline} -> ${run.best} (${run.spec.direction} is better)`;
  return [
    `${run.branch} ended: ${run.why}`,
    `${numbers}; ${kept.length} of ${run.tries.length} tries kept, ${money(run.spentUsd)} spent`,
    ...kept.map(
      (attempt) =>
        `- ${attempt.sha?.slice(0, SHORT_SHA_LENGTH)} ${oneLine(attempt.summary, MAX_LINE_SUMMARY_CHARS)} (${run.name}=${attempt.value})`,
    ),
    `Look: git log ${run.branch}, worktree ${run.dir}. Nothing is merged or pushed: merge the branch yourself, or /autoresearch discard removes it.`,
  ].join("\n");
}

export class AutoResearch {
  private readonly dependencies: AutoResearchDependencies;
  private currentRun: Run | null = null;

  constructor(dependencies: AutoResearchDependencies) {
    this.dependencies = dependencies;
  }

  async start(chat: string, spec: AutoresearchGoal): Promise<Started> {
    this.refuseIfUnable(spec);
    const run: Run = this.claimRun(chat, spec);
    if (!(await isRepoRoot(this.dependencies.repo))) {
      this.currentRun = null;
      throw new AutoResearchError("this folder is not the top of a git repository");
    }
    const done = this.dependencies.background.spawn((signal) =>
      this.runToSummary(run, AbortSignal.any([signal, run.stopper.signal])),
    ).promise;
    return { id: run.id, branch: run.branch, dir: run.dir, done };
  }

  runsIn(chat: string): boolean {
    return this.currentRun?.chat === chat && this.currentRun.why === null;
  }

  stop(): boolean {
    const run = this.currentRun;
    if (run === null || run.why !== null) return false;
    this.dependencies.approvals.denyAll(run.chat, "the run was stopped");
    run.stopper.abort();
    return true;
  }

  async discard(): Promise<string> {
    const run = this.currentRun;
    if (run === null) throw new AutoResearchError("no run here to discard");
    if (run.why === null) throw new AutoResearchError("a run is going: /autoresearch stop first");
    const { leftBranch } = await removeWorktree({
      repo: this.dependencies.repo,
      worktreesRoot: this.worktreesRoot(),
      dir: run.dir,
      branch: run.branch,
    });
    this.dependencies.sessions.clearAll(channelOf(run));
    this.currentRun = null;
    return leftBranch
      ? `removed the worktree of ${run.branch}; git could not delete the branch, it is still in your repository`
      : `removed ${run.branch} and its worktree`;
  }

  status(): string {
    const run = this.currentRun;
    if (run === null) return 'no run here: /autoresearch <goal> --metric "<command>" starts one';
    const { spec } = run;
    const metric: string =
      run.name === null
        ? "baseline not measured yet"
        : `${run.name}: baseline ${run.baseline}, best ${run.best} (${spec.direction} is better)`;
    const kept: number = run.tries.filter((attempt) => attempt.kind === "kept").length;
    const state: string = run.why === null ? "is running" : `ended: ${run.why}`;
    return [
      `${run.branch} ${state}: ${oneLine(spec.goal, MAX_STATUS_GOAL_CHARS)}`,
      `${metric}; ${run.tries.length} of ${spec.maxTries} tries, ${kept} kept, ${money(run.spentUsd)} of ${money(spec.budgetUsd)}`,
      `worktree ${run.dir}`,
    ].join("\n");
  }

  private worktreesRoot(): string {
    return path.join(projectDir(this.dependencies.repo), "worktrees");
  }

  private refuseIfUnable(spec: AutoresearchGoal): void {
    const last = this.currentRun;
    if (last !== null) {
      throw new AutoResearchError(
        last.why === null
          ? `a run is going (${last.branch}): /autoresearch status shows it, /autoresearch stop ends it`
          : `the last run is still here (${last.branch}): merge its branch if you want it, then /autoresearch discard`,
      );
    }
    if (!this.dependencies.trust.isTrusted) {
      throw new AutoResearchError(
        "this folder is not trusted yet: the metric command runs its code. /trust shows what it holds; /trust on uses it",
      );
    }
    if (checks.shlexSplit(spec.metric).length === 0) {
      throw new AutoResearchError("the metric command is empty");
    }
  }

  private claimRun(chat: string, spec: AutoresearchGoal): Run {
    const id: string = randomBytes(RUN_ID_BYTES).toString("hex");
    const run: Run = {
      id,
      chat,
      spec,
      branch: `autoresearch/${id}`,
      dir: path.join(this.worktreesRoot(), `autoresearch-${id}`),
      stopper: new AbortController(),
      tries: [],
      name: null,
      baseline: null,
      best: null,
      spentUsd: 0,
      hasWorktree: false,
      why: null,
    };
    this.currentRun = run;
    return run;
  }

  private async runToSummary(run: Run, signal: AbortSignal): Promise<void> {
    try {
      run.why = await this.tryRepeatedly(run, signal);
    } catch (error) {
      run.why = isAbort(error) ? "stopped" : `stopped by an error: ${errorText(error)}`;
    }
    if (run.hasWorktree) {
      try {
        await restoreWorktree({ worktreesRoot: this.worktreesRoot(), dir: run.dir });
      } catch (error) {
        run.why += ` (its worktree could not be cleaned: ${errorText(error)})`;
      }
    }
    await this.dependencies.notify(run.chat, runSummary(run));
  }

  private async createWorktree(run: Run, signal: AbortSignal): Promise<void> {
    const { repo, trust } = this.dependencies;
    const declared = checks.loadOrNone(repo, { refusal: trust.refusal })?.git ?? null;
    run.hasWorktree = true;
    await createLocalWorktree({
      repo: this.dependencies.repo,
      worktreesRoot: this.worktreesRoot(),
      dir: run.dir,
      branch: run.branch,
      setup: declared?.setup,
      setupTimeoutS: declared?.setupTimeoutS,
      signal,
    });
  }

  private async tryRepeatedly(run: Run, signal: AbortSignal): Promise<string> {
    const { spec } = run;
    await this.createWorktree(run, signal);
    const base: Measured = await this.measure(run, signal);
    if (!base.ok) return `the baseline did not measure: ${base.why}`;
    run.name = base.name;
    run.baseline = base.value;
    run.best = base.value;
    await this.dependencies.notify(
      run.chat,
      `${run.branch}: baseline ${base.name}=${base.value} (${spec.direction} is better), up to ${spec.maxTries} tries, ${money(spec.budgetUsd)}`,
    );
    let failures = 0;
    for (let number = 1; number <= spec.maxTries; number++) {
      if (run.spentUsd >= spec.budgetUsd) return `the ${money(spec.budgetUsd)} budget is spent`;
      const attempt: Attempt = await this.attempt(run, number, signal);
      run.tries.push(attempt);
      await this.dependencies.notify(run.chat, attemptLine(run, attempt));
      failures = attempt.kind === "failed" ? failures + 1 : 0;
      if (failures >= MAX_FAILURES_IN_A_ROW)
        return `${MAX_FAILURES_IN_A_ROW} failed tries in a row`;
    }
    return `all ${spec.maxTries} tries done`;
  }

  private async attempt(run: Run, number: number, signal: AbortSignal): Promise<Attempt> {
    let summary: string;
    try {
      const done = await this.develop(run, signal);
      run.spentUsd += done.costUsd;
      summary = oneLine(redactTokens(done.output), MAX_SUMMARY_CHARS) || "no description";
    } catch (error) {
      if (isAbort(error)) throw error;
      await restoreWorktree({ worktreesRoot: this.worktreesRoot(), dir: run.dir });
      const result = `failed: developer: ${errorText(error)}`;
      return { number, summary: "-", value: null, kind: "failed", result, sha: null };
    }
    const measured: Measured = await this.measure(run, signal);
    if (!measured.ok) {
      await restoreWorktree({ worktreesRoot: this.worktreesRoot(), dir: run.dir });
      const result = `failed: ${measured.why}`;
      return { number, summary, value: null, kind: "failed", result, sha: null };
    }
    return this.judge(run, { number, summary, measured }, signal);
  }

  private async judge(
    run: Run,
    tried: { number: number; summary: string; measured: Metric },
    signal: AbortSignal,
  ): Promise<Attempt> {
    const { number, summary, measured } = tried;
    const unkept = { number, summary, value: measured.value, kind: "reverted", sha: null } as const;
    if (run.best === null || !improves(run.spec.direction, measured.value, run.best)) {
      await restoreWorktree({ worktreesRoot: this.worktreesRoot(), dir: run.dir });
      return { ...unkept, result: "reverted" };
    }
    const message: string = redactTokens(
      `autoresearch(${run.id}): ${oneLine(summary, MAX_COMMIT_SUMMARY_CHARS)} (${measured.name}=${measured.value})`,
    );
    const sha = await commitAll({
      worktreesRoot: this.worktreesRoot(),
      dir: run.dir,
      message,
      signal,
    });
    if (sha === null) return { ...unkept, result: "no change" };
    run.best = measured.value;
    return { ...unkept, kind: "kept", result: "kept", sha };
  }

  private async measure(run: Run, signal: AbortSignal): Promise<Measured> {
    const argv: string[] = checks.shlexSplit(run.spec.metric);
    const program: string | null = checks.executableOf(run.dir, argv[0]);
    if (program === null) return { ok: false, why: `${argv[0]} not found` };
    let done: { exitCode: number | null; output: string };
    try {
      done = await runToEnd(program, argv.slice(1), {
        cwd: run.dir,
        timeoutMs: METRIC_LIMIT_S * 1000,
        signal,
      });
    } catch (error) {
      if (isAbort(error)) throw error;
      const isLate: boolean = error instanceof Error && error.name === "TimeoutError";
      const why: string = isLate ? `the metric ran over ${METRIC_LIMIT_S} s` : errorText(error);
      return { ok: false, why };
    }
    if (done.exitCode !== 0) {
      return { ok: false, why: `the metric command crashed (exit ${done.exitCode})` };
    }
    const read: Metric | null = readMetric(done.output, run.name);
    if (read === null) {
      return { ok: false, why: `no METRIC ${run.name ?? "<name>"}=<number> line in its output` };
    }
    return { ok: true, ...read };
  }

  private develop(run: Run, signal: AbortSignal): Promise<AgentOutcome<string>> {
    const { settings, approvals, brain, sessions, slots, trace } = this.dependencies;
    const roleOverride = settings.role(String(Role.SOFTWARE_ENGINEER));
    const mode = settings.approval();
    const developer = new DeveloperAgent(brain, sessions, {
      confined: true,
      subagents: [],
      denied: UNWATCHED_DENIED,
      maxBudgetUsd: run.spec.budgetUsd - run.spentUsd,
      cacheTtl: settings.cacheTtl(),
      hooks: { approval: mode, canUseTool: approvals.gate(run.chat, mode) },
    });
    const task: AgentAssignment = newAgentTask({
      channel: channelOf(run),
      instruction: developerBrief(run),
      cwd: run.dir,
      model: roleOverride.model || DEFAULT_MODEL,
      effort: roleOverride.effort || DEFAULT_EFFORT,
    });
    return slots.hold(() =>
      developer.run(task, (event) => trace(run.chat, Role.SOFTWARE_ENGINEER, event), signal),
    );
  }
}
