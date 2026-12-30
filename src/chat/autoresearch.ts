/**
 * The optimise loop of a project (`/autoresearch`): the developer tries one change at a time in a
 * git worktree of its own, the harness measures a command's `METRIC <name>=<number>` line after
 * each, commits a change that improved it on the private branch `autoresearch/<id>` and puts the
 * files back when it did not, until the tries, the money or the failures run out. The branch is
 * never pushed or merged: a human does that. One run per project, kept in memory.
 */
import { randomBytes } from "node:crypto";
import path from "node:path";
import type { AgentOutcome } from "../agents/agents.ts";
import { DeveloperAgent } from "../agents/lobby_agents.ts";
import type { Brain } from "../brains/brain.ts";
import type { SessionStore } from "../brains/sessions.ts";
import {
  DEFAULT_EFFORT,
  DEFAULT_MODEL,
  newAgentTask,
  Role,
  type TraceEvent,
} from "../core/domain.ts";
import { redactTokens } from "../core/flow.ts";
import { projectDir } from "../core/home.ts";
import type { Settings } from "../core/settings.ts";
import { oneLine } from "../orchestrator/state.ts";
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
import { decimals, errorText } from "../std/compat.ts";
import { runToEnd } from "../std/proc.ts";
import type { Approvals } from "./approvals.ts";

export const DEFAULT_MAX = 10;
export const DEFAULT_BUDGET_USD = 5;
/** Tries in a row that crashed or printed no `METRIC` line before the run gives up. */
const MAX_FAILURES = 3;
/** How long one run of the metric command may take. */
const METRIC_LIMIT_S = 600;

export const USAGE =
  'usage: /autoresearch <goal> --metric "<command>" [--lower|--higher] [--max N] [--budget <usd>] | status | stop | discard';

export type Direction = "lower" | "higher";

/** What `/autoresearch <goal> ...` asks for. */
export interface AutoresearchGoal {
  readonly goal: string;
  /** the command that prints the metric, run in the worktree */
  readonly metric: string;
  readonly direction: Direction;
  /** most tries */
  readonly max: number;
  /** most money the developer's turns may cost, USD */
  readonly budget: number;
}

/** The words of a flag with a value: `--name value` or `--name=value`, the value bare or quoted. */
const valueFlag = (name: string, value: string): RegExp =>
  new RegExp(`\\s--${name}(?:=|\\s+)${value}(?=\\s)`);

/**
 * The arguments of a run as typed: the flags are taken out wherever they stand and what is left
 * is the goal. A string is what is wrong with them, for the human.
 */
export function parseSpec(arg: string): AutoresearchGoal | string {
  let rest = ` ${arg} `;
  const take = (re: RegExp): RegExpExecArray | null => {
    const m = re.exec(rest);
    if (m) rest = rest.replace(re, " ");
    return m;
  };
  const metric = take(valueFlag("metric", `(?:"([^"]*)"|'([^']*)'|(\\S+))`));
  const higher = take(/\s--higher(?=\s)/);
  const lower = take(/\s--lower(?=\s)/);
  const max = take(valueFlag("max", "(\\S+)"));
  const budget = take(valueFlag("budget", "\\$?(\\S+)"));
  const goal = oneLine(rest, 1000);
  const command = metric === null ? "" : (metric[1] ?? metric[2] ?? metric[3]).trim();
  if (goal === "") return `no goal given. ${USAGE}`;
  if (command === "") return `--metric needs the command that prints the metric. ${USAGE}`;
  if (higher && lower) return "--lower and --higher exclude each other";
  if (max !== null && !/^\d+$/.test(max[1])) return "--max is a whole number of tries, 1 or more";
  if (budget !== null && !/^\d+(\.\d+)?$/.test(budget[1])) return "--budget is an amount in USD";
  const spec = {
    goal,
    metric: command,
    direction: higher ? "higher" : "lower",
    max: max === null ? DEFAULT_MAX : Number(max[1]),
    budget: budget === null ? DEFAULT_BUDGET_USD : Number(budget[1]),
  } as const;
  if (spec.max < 1) return "--max is a whole number of tries, 1 or more";
  if (spec.budget <= 0) return "--budget is an amount in USD above 0";
  return spec;
}

/** A line a metric command prints: `METRIC <name>=<number>`. */
const METRIC_LINE = /^METRIC[ \t]+([A-Za-z_][\w.-]*)=([+-]?(?:\d+\.?\d*|\.\d+)(?:[eE][+-]?\d+)?)$/;

/** The last `METRIC <name>=<number>` line of `output` (of that `name` when given); null when it has none. */
export function readMetric(
  output: string,
  name: string | null = null,
): { name: string; value: number } | null {
  let found: { name: string; value: number } | null = null;
  for (const line of output.split("\n")) {
    const m = METRIC_LINE.exec(line.trim());
    if (m && (name === null || m[1] === name)) found = { name: m[1], value: Number(m[2]) };
  }
  return found;
}

/** `value` is better than `best` in `direction`; strictly. */
export function improves(direction: Direction, value: number, best: number): boolean {
  return direction === "lower" ? value < best : value > best;
}

/** A start, discard or stop that cannot go on: its message is what the human reads. */
export class AutoResearchError extends Error {
  override name = "AutoResearchError";
}

/** What one try came to: kept (committed), reverted (no better), failed (crash or no metric). */
interface Try {
  readonly n: number;
  readonly summary: string;
  readonly value: number | null;
  readonly kind: "kept" | "reverted" | "failed";
  /** what the human reads after the number */
  readonly result: string;
  /** the commit of a kept change */
  readonly sha: string | null;
}

type Measured = { ok: true; name: string; value: number } | { ok: false; why: string };

/** One run, as it is kept in memory. */
interface Active {
  readonly id: string;
  readonly chat: string;
  readonly spec: AutoresearchGoal;
  readonly branch: string;
  readonly dir: string;
  readonly stopper: AbortController;
  readonly tries: Try[];
  /** the metric's name, from the baseline's line */
  name: string | null;
  baseline: number | null;
  best: number | null;
  /** what the developer's turns cost so far, USD */
  spent: number;
  /** the worktree was asked for: discard removes it */
  made: boolean;
  /** why the run ended; null: it goes on */
  why: string | null;
}

/** What `start` hands back: the run's names, and `done` once its summary is posted. */
export interface Started {
  readonly id: string;
  readonly branch: string;
  readonly dir: string;
  readonly done: Promise<void>;
}

/** What the loop works with. */
export interface AutoResearchDeps {
  /** the project's repo: the run branches from its HEAD */
  repo: string;
  /** the places of the agents at work: its developer takes one at once */
  slots: Pick<Slots, "hold">;
  brain: Brain;
  sessions: SessionStore;
  settings: Settings;
  /** the tool calls that wait for a human, as in the chat the run answers to */
  approvals: Approvals;
  /** whether its human trusts the repo: the metric command runs its code */
  trust: Trust;
  /** the loop is one of its tasks: stopping the app stops the run */
  background: Background;
  notify: (chat: string, text: string) => Promise<void>;
  trace: (chat: string, role: string, ev: TraceEvent) => void;
}

const money = (usd: number): string => `$${decimals(usd, 2)}`;

/** The table of earlier tries the developer is shown. */
function table(name: string, tries: readonly Try[]): string {
  if (tries.length === 0) return "none yet";
  const rows = tries.map(
    (t) => `| ${t.n} | ${t.summary.replaceAll("|", "/")} | ${t.value ?? "-"} | ${t.result} |`,
  );
  return [`| # | what was tried | ${name} | result |`, "| --- | --- | --- | --- |", ...rows].join(
    "\n",
  );
}

export class AutoResearch {
  private readonly deps: AutoResearchDeps;
  // ponytail: in memory, so a restart ends a run and forgets its worktree; keep it in the project's state to find it again
  /** the last run, until `discard`: its branch and worktree are still there */
  private run: Active | null = null;

  constructor(deps: AutoResearchDeps) {
    this.deps = deps;
  }

  private root(): string {
    return path.join(projectDir(this.deps.repo), "worktrees");
  }

  /**
   * Start a run in `chat`: the refusals are thrown (`AutoResearchError`), the rest happens in the
   * background and is told in the chat: the baseline, one line per try, the summary.
   */
  async start(chat: string, spec: AutoresearchGoal): Promise<Started> {
    const last = this.run;
    if (last !== null) {
      throw new AutoResearchError(
        last.why === null
          ? `a run is going (${last.branch}): /autoresearch status shows it, /autoresearch stop ends it`
          : `the last run is still here (${last.branch}): merge its branch if you want it, then /autoresearch discard`,
      );
    }
    if (!this.deps.trust.on) {
      throw new AutoResearchError(
        "this folder is not trusted yet: the metric command runs its code. /trust shows what it holds; /trust on uses it",
      );
    }
    if (checks.shlexSplit(spec.metric).length === 0) {
      throw new AutoResearchError("the metric command is empty");
    }
    const id = randomBytes(3).toString("hex");
    const run: Active = {
      id,
      chat,
      spec,
      branch: `autoresearch/${id}`,
      dir: path.join(this.root(), `autoresearch-${id}`),
      stopper: new AbortController(),
      tries: [],
      name: null,
      baseline: null,
      best: null,
      spent: 0,
      made: false,
      why: null,
    };
    this.run = run; // taken before anything is awaited: a second start finds it
    if (!(await isRepoRoot(this.deps.repo))) {
      this.run = null;
      throw new AutoResearchError("this folder is not the top of a git repository");
    }
    const done = this.deps.background.spawn((signal) =>
      this.go(run, AbortSignal.any([signal, run.stopper.signal])),
    ).promise;
    return { id, branch: run.branch, dir: run.dir, done };
  }

  /** Whether a run that was started in `chat` goes on. */
  runsIn(chat: string): boolean {
    return this.run?.chat === chat && this.run.why === null;
  }

  /** Stop the running run: false when none runs. Its summary follows in the chat. */
  stop(): boolean {
    const run = this.run;
    if (run === null || run.why !== null) return false;
    this.deps.approvals.denyAll(run.chat, "the run was stopped");
    run.stopper.abort();
    return true;
  }

  /** Remove the last run's branch and worktree. */
  async discard(): Promise<string> {
    const run = this.run;
    if (run === null) throw new AutoResearchError("no run here to discard");
    if (run.why === null) throw new AutoResearchError("a run is going: /autoresearch stop first");
    await removeWorktree(this.deps.repo, this.root(), run.dir, run.branch);
    this.deps.sessions.clearAll(this.channel(run));
    this.run = null;
    return `removed ${run.branch} and its worktree`;
  }

  /** Where the run stands, in words. */
  status(): string {
    const run = this.run;
    if (run === null) return 'no run here: /autoresearch <goal> --metric "<command>" starts one';
    const { spec } = run;
    const metric =
      run.name === null
        ? "baseline not measured yet"
        : `${run.name}: baseline ${run.baseline}, best ${run.best} (${spec.direction} is better)`;
    const kept = run.tries.filter((t) => t.kind === "kept").length;
    return [
      `${run.branch} ${run.why === null ? "is running" : `ended: ${run.why}`}: ${oneLine(spec.goal, 120)}`,
      `${metric}; ${run.tries.length} of ${spec.max} tries, ${kept} kept, ${money(run.spent)} of ${money(spec.budget)}`,
      `worktree ${run.dir}`,
    ].join("\n");
  }

  private channel(run: Active): string {
    return `autoresearch:${run.id}`;
  }

  /** The run from its worktree to its summary; never rejects. */
  private async go(run: Active, signal: AbortSignal): Promise<void> {
    try {
      run.why = await this.loop(run, signal);
    } catch (e) {
      run.why = isAbort(e) ? "stopped" : `stopped by an error: ${errorText(e)}`;
    }
    if (run.made) {
      try {
        await restoreWorktree(this.root(), run.dir); // a change the stop cut off
      } catch (e) {
        run.why += ` (its worktree could not be cleaned: ${errorText(e)})`;
      }
    }
    await this.deps.notify(run.chat, this.summary(run));
  }

  private async loop(run: Active, signal: AbortSignal): Promise<string> {
    const { spec } = run;
    const declared = checks.loadOrNone(this.deps.repo)?.git ?? null;
    run.made = true;
    await createLocalWorktree({
      repo: this.deps.repo,
      worktreesRoot: this.root(),
      dir: run.dir,
      branch: run.branch,
      setup: declared?.setup,
      setupTimeoutS: declared?.setupTimeout,
      signal,
    });
    const base = await this.measure(run, signal);
    if (!base.ok) return `the baseline did not measure: ${base.why}`;
    run.name = base.name;
    run.baseline = run.best = base.value;
    await this.deps.notify(
      run.chat,
      `${run.branch}: baseline ${base.name}=${base.value} (${spec.direction} is better), up to ${spec.max} tries, ${money(spec.budget)}`,
    );
    let failures = 0;
    for (let n = 1; n <= spec.max; n++) {
      if (run.spent >= spec.budget) return `the ${money(spec.budget)} budget is spent`;
      const t = await this.attempt(run, n, signal);
      run.tries.push(t);
      await this.deps.notify(run.chat, this.line(run, t));
      failures = t.kind === "failed" ? failures + 1 : 0;
      if (failures >= MAX_FAILURES) return `${MAX_FAILURES} failed tries in a row`;
    }
    return `all ${spec.max} tries done`;
  }

  /** One try: the developer's change, then the metric decides whether it stays. */
  private async attempt(run: Active, n: number, signal: AbortSignal): Promise<Try> {
    const root = this.root();
    let summary: string;
    try {
      const done = await this.develop(run, signal);
      run.spent += done.cost;
      summary = oneLine(redactTokens(done.output), 160) || "no description";
    } catch (e) {
      if (isAbort(e)) throw e;
      await restoreWorktree(root, run.dir);
      return {
        n,
        summary: "-",
        value: null,
        kind: "failed",
        result: `failed: developer: ${errorText(e)}`,
        sha: null,
      };
    }
    const m = await this.measure(run, signal);
    if (!m.ok) {
      await restoreWorktree(root, run.dir);
      return { n, summary, value: null, kind: "failed", result: `failed: ${m.why}`, sha: null };
    }
    if (run.best !== null && improves(run.spec.direction, m.value, run.best)) {
      const message = redactTokens(
        `autoresearch(${run.id}): ${oneLine(summary, 72)} (${m.name}=${m.value})`,
      );
      const sha = await commitAll({ worktreesRoot: root, dir: run.dir, message, signal });
      if (sha !== null) {
        run.best = m.value;
        return { n, summary, value: m.value, kind: "kept", result: "kept", sha };
      }
      return { n, summary, value: m.value, kind: "reverted", result: "no change", sha: null };
    }
    await restoreWorktree(root, run.dir);
    return { n, summary, value: m.value, kind: "reverted", result: "reverted", sha: null };
  }

  /** The metric command in the worktree: its number, or why there is none. */
  private async measure(run: Active, signal: AbortSignal): Promise<Measured> {
    const argv = checks.shlexSplit(run.spec.metric);
    const prog = checks.program(run.dir, argv[0]);
    if (prog === null) return { ok: false, why: `${argv[0]} not found` };
    let done: { code: number | null; output: string };
    try {
      done = await runToEnd(prog, argv.slice(1), {
        cwd: run.dir,
        ms: METRIC_LIMIT_S * 1000,
        signal,
      });
    } catch (e) {
      if (isAbort(e)) throw e;
      const late = e instanceof Error && e.name === "TimeoutError";
      return { ok: false, why: late ? `the metric ran over ${METRIC_LIMIT_S} s` : errorText(e) };
    }
    if (done.code !== 0)
      return { ok: false, why: `the metric command crashed (exit ${done.code})` };
    const read = readMetric(done.output, run.name);
    if (read === null) {
      return { ok: false, why: `no METRIC ${run.name ?? "<name>"}=<number> line in its output` };
    }
    return { ok: true, ...read };
  }

  /** One developer turn in the run's worktree, in a session of the run's own. */
  private develop(run: Active, signal: AbortSignal): Promise<AgentOutcome<string>> {
    const { settings, approvals, brain, sessions, slots, trace } = this.deps;
    const o = settings.role(String(Role.SOFTWARE_ENGINEER));
    const mode = settings.approval();
    const dev = new DeveloperAgent(brain, sessions, {
      confined: true,
      subagents: [],
      denied: ["WebSearch", "WebFetch"], // nobody reads what a page tells it while no one watches
      maxBudgetUsd: run.spec.budget - run.spent,
      cacheTtl: settings.cacheTtl(),
      hooks: { approval: mode, canUseTool: approvals.gate(run.chat, mode) },
    });
    const task = newAgentTask({
      channel: this.channel(run),
      instruction: this.brief(run),
      cwd: run.dir,
      model: o.model || DEFAULT_MODEL,
      effort: o.effort || DEFAULT_EFFORT,
    });
    return slots.hold(() =>
      dev.run(task, (ev) => trace(run.chat, Role.SOFTWARE_ENGINEER, ev), signal),
    );
  }

  /** What the developer is told for a try: the goal, the contract, the numbers, the earlier tries. */
  private brief(run: Active): string {
    const { spec } = run;
    const name = run.name ?? "metric";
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
      table(name, run.tries),
    ].join("\n");
  }

  /** `#3 latency_ms=812 kept: what it tried`: the line one try posts. */
  private line(run: Active, t: Try): string {
    const what = t.value === null ? "" : `${run.name}=${t.value} `;
    const head =
      t.kind === "failed" ? `#${t.n} ${t.result}, reverted` : `#${t.n} ${what}${t.result}`;
    return t.summary === "-" ? head : `${head}: ${oneLine(t.summary, 100)}`;
  }

  /** What the end posts: the numbers, the commits, the branch, and who merges. */
  private summary(run: Active): string {
    const kept = run.tries.filter((t) => t.kind === "kept");
    const numbers =
      run.name === null
        ? "nothing was measured"
        : `${run.name} ${run.baseline} -> ${run.best} (${run.spec.direction} is better)`;
    return [
      `${run.branch} ended: ${run.why}`,
      `${numbers}; ${kept.length} of ${run.tries.length} tries kept, ${money(run.spent)} spent`,
      ...kept.map(
        (t) => `- ${t.sha?.slice(0, 7)} ${oneLine(t.summary, 100)} (${run.name}=${t.value})`,
      ),
      `Look: git log ${run.branch}, worktree ${run.dir}. Nothing is merged or pushed: merge the branch yourself, or /autoresearch discard removes it.`,
    ].join("\n");
  }
}
