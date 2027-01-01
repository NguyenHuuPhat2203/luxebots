import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Brain, BrainError } from "../src/brains/brain.ts";
import { InMemorySessionStore } from "../src/brains/sessions.ts";
import { Approvals } from "../src/chat/approvals.ts";
import {
  AutoResearch,
  AutoResearchError,
  type AutoresearchGoal,
  DEFAULT_BASELINE_RUNS,
  DEFAULT_BUDGET_USD,
  DEFAULT_MAX,
  parseGoal,
  type Started,
  verdictOf,
} from "../src/chat/autoresearch.ts";
import { FakeChatHumans } from "../src/chat/humans.ts";
import { type BrainRequest, type BrainResult, newBrainResult } from "../src/core/domain.ts";
import { Settings } from "../src/core/settings.ts";
import { Trust } from "../src/repo/trust.ts";
import { autoresearchCommands } from "../src/server/commands/autoresearch.ts";
import type { CommandCall } from "../src/server/commands/part.ts";
import { abortError, Slots } from "../src/std/aio.ts";
import { Background } from "../src/std/background.ts";
import { readMetric } from "../src/std/metric_line.ts";
import { approveWithoutAsking, temporaryFolder } from "./support/helpers.ts";

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf-8" }).trim();

const METRIC_JS = `const fs = require("node:fs");
if (fs.existsSync("crash.txt")) process.exit(3);
if (fs.existsSync("silent.txt")) { console.log("nothing to see"); process.exit(0); }
console.log("noise");
console.log("METRIC score=" + fs.readFileSync("value.txt", "utf8").trim());
console.log("done");
`;

const driftingMetric = (counterFile: string, drifts: readonly number[]): string =>
  `const fs = require("node:fs");
const counterFile = ${JSON.stringify(counterFile)};
const runs = fs.existsSync(counterFile) ? Number(fs.readFileSync(counterFile, "utf8")) : 0;
fs.writeFileSync(counterFile, String(runs + 1));
const drift = ${JSON.stringify(drifts)}[runs] ?? 0;
console.log("METRIC score=" + (Number(fs.readFileSync("value.txt", "utf8")) + drift));
`;

function makeRepo(metricScript: string = METRIC_JS): string {
  const repo = path.join(temporaryFolder(), "repo");
  mkdirSync(repo);
  git(repo, "init", "-b", "main");
  git(repo, "config", "user.name", "Tester");
  git(repo, "config", "user.email", "tester@local");
  writeFileSync(path.join(repo, "metric.js"), metricScript);
  writeFileSync(path.join(repo, "value.txt"), "10\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-m", "init");
  return repo;
}

interface Step {
  edit: (cwd: string) => void;
  cost?: number;
}

class Developer extends Brain {
  readonly requests: BrainRequest[] = [];
  readonly steps: Step[];

  constructor(...steps: Step[]) {
    super();
    this.steps = steps;
  }

  queue(...steps: Step[]): void {
    this.steps.push(...steps);
  }

  override async run(request: BrainRequest): Promise<BrainResult> {
    this.requests.push(request);
    const step = this.steps.shift();
    if (step === undefined) throw new BrainError("no step left");
    step.edit(request.cwd);
    return newBrainResult({
      sessionId: "s1",
      text: `change ${this.requests.length}`,
      costUsd: step.cost ?? 0,
    });
  }
}

class Stuck extends Brain {
  readonly started = Promise.withResolvers<void>();

  override async run(
    request: BrainRequest,
    _trace?: unknown,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    writeFileSync(path.join(request.cwd, "half.txt"), "half done");
    writeFileSync(path.join(request.cwd, "value.txt"), "1\n");
    this.started.resolve();
    const stopped = Promise.withResolvers<BrainResult>();
    signal?.addEventListener("abort", () => stopped.reject(abortError(signal)));
    return stopped.promise;
  }
}

const value =
  (n: number): Step["edit"] =>
  (cwd: string): void =>
    writeFileSync(path.join(cwd, "value.txt"), `${n}\n`);
const touch =
  (name: string): Step["edit"] =>
  (cwd: string): void =>
    writeFileSync(path.join(cwd, name), "x");

const spec = (over: Partial<AutoresearchGoal> = {}): AutoresearchGoal => ({
  goal: "make the score smaller",
  metric: "node metric.js",
  direction: "lower",
  maxTries: 5,
  budgetUsd: 5,
  baselineRuns: DEFAULT_BASELINE_RUNS,
  ...over,
});

interface Rig {
  readonly repo: string;
  readonly research: AutoResearch;
  readonly notices: string[];
  readonly sessions: InMemorySessionStore;
}

function rig(brain: Brain, options: { repo?: string; trusted?: boolean } = {}): Rig {
  const repo = options.repo ?? makeRepo();
  const notices: string[] = [];
  const sessions = new InMemorySessionStore();
  const trust =
    options.trusted === false
      ? new Trust(path.join(temporaryFolder(), "trust.json"), repo)
      : new Trust(null, repo);
  const research = new AutoResearch({
    repo,
    slots: new Slots(() => 1),
    brain,
    sessions,
    settings: approveWithoutAsking(new Settings(path.join(temporaryFolder(), "settings.json"))),
    approvals: new Approvals(new FakeChatHumans()),
    trust,
    background: new Background(),
    notify: async (_chat: string, text: string): Promise<void> => {
      notices.push(text);
    },
    trace: (): void => {},
  });
  return { repo, research, notices, sessions };
}

async function finish(
  harness: Rig,
  goal: AutoresearchGoal,
): Promise<Started & { summary: string; notes: string[] }> {
  const from = harness.notices.length;
  const run = await harness.research.start("web:t", goal);
  await run.done;
  return { ...run, summary: harness.notices.at(-1) ?? "", notes: harness.notices.slice(from) };
}

test("test_a_run_keeps_the_tries_that_improve_the_metric_puts_back_the_others_and_ends_by_its_limits", async () => {
  const brain = new Developer();
  const harness = rig(brain);
  const turns = (): number => brain.requests.length;
  const discard = async (run: Started): Promise<void> => {
    assert.equal(await harness.research.discard(), `removed ${run.branch} and its worktree`);
    assert.equal(existsSync(run.dir), false);
  };

  brain.queue({ edit: value(7), cost: 0.25 });
  let run = await finish(harness, spec({ maxTries: 1 }));
  assert.equal(
    git(harness.repo, "log", "-1", "--format=%s", run.branch),
    `autoresearch(${run.id}): change 1 (score=7)`,
  );
  assert.equal(readFileSync(path.join(run.dir, "value.txt"), "utf-8"), "7\n");
  assert.equal(git(run.dir, "status", "--porcelain"), "");
  assert.equal(readFileSync(path.join(harness.repo, "value.txt"), "utf-8"), "10\n");
  assert.equal(git(harness.repo, "rev-list", "--count", "main"), "1");
  assert.ok(run.notes.includes("#1 score=7 kept: change 1"), run.notes.join("\n"));
  assert.match(
    run.summary,
    /score 10 -> 7 \(lower is better\); 1 of 1 tries kept, \$0\.25 of \$5\.00 spent/,
  );
  assert.match(run.summary, /Measured: each try once with `node metric\.js`, baseline measured 3/);
  assert.equal(
    run.notes[0],
    `${run.branch}: baseline score=10 (lower is better; baseline measured 3 times, spread 0), up to 1 tries, $5.00`,
  );
  assert.match(run.summary, new RegExp(`git log autoresearch/${run.id}`));
  assert.match(run.summary, /Nothing is merged or pushed/);
  assert.equal(brain.requests[0].cwd, run.dir);
  assert.equal(brain.requests[0].session.sessionId, null);
  assert.match(brain.requests[0].instruction, /Goal: make the score smaller/);
  assert.match(brain.requests[0].instruction, /node metric\.js/);
  assert.match(brain.requests[0].instruction, /Baseline score=10\. Best so far score=10\./);
  assert.match(brain.requests[0].instruction, /a better value keeps your change/);
  assert.match(brain.requests[0].instruction, /Tries so far:\nnone yet/);
  assert.equal(harness.sessions.get(`autoresearch:${run.id}`, "software-engineer"), "s1");
  await discard(run);

  let from = turns();
  brain.queue({
    edit: (cwd: string): void => {
      value(15)(cwd);
      touch("junk.txt")(cwd);
    },
  });
  run = await finish(harness, spec({ maxTries: 1 }));
  assert.equal(readFileSync(path.join(run.dir, "value.txt"), "utf-8"), "10\n");
  assert.equal(existsSync(path.join(run.dir, "junk.txt")), false);
  assert.equal(git(harness.repo, "rev-list", "--count", run.branch), "1");
  assert.ok(
    run.notes.includes(`#1 score=15 no gain seen, put back: change ${from + 1}`),
    run.notes.join("\n"),
  );
  assert.match(run.summary, /score 10 -> 10 \(lower is better\); 0 of 1 tries kept/);
  assert.match(run.summary, /not proof that the idea cannot work/);
  await discard(run);

  brain.queue({ edit: touch("silent.txt") });
  run = await finish(harness, spec({ maxTries: 1 }));
  assert.equal(existsSync(path.join(run.dir, "silent.txt")), false);
  assert.ok(
    run.notes.some((n) =>
      n.startsWith("#1 failed: no METRIC score=<number> line in its output, reverted"),
    ),
    run.notes.join("\n"),
  );
  await discard(run);

  const crash = { edit: touch("crash.txt") };
  from = turns();
  brain.queue(crash, crash, crash, crash);
  run = await finish(harness, spec({ maxTries: 10 }));
  assert.equal(turns() - from, 3);
  assert.match(run.summary, /ended: 3 failed tries in a row/);
  assert.ok(run.notes.some((n) => n.startsWith("#3 failed: the metric command crashed (exit 3)")));
  assert.equal(existsSync(path.join(run.dir, "crash.txt")), false);
  brain.steps.length = 0;
  await discard(run);

  from = turns();
  brain.queue(crash, crash, { edit: value(12) }, crash, crash, { edit: value(3) });
  run = await finish(harness, spec({ maxTries: 6 }));
  assert.equal(turns() - from, 6);
  assert.match(run.summary, /ended: all 6 tries done/);
  assert.match(run.summary, /score 10 -> 3 \(lower is better\); 1 of 6 tries kept/);
  await discard(run);

  from = turns();
  brain.queue({ edit: value(9) }, { edit: value(8) }, { edit: value(7) });
  run = await finish(harness, spec({ maxTries: 2 }));
  assert.equal(turns() - from, 2);
  assert.match(run.summary, /ended: all 2 tries done/);
  assert.match(run.summary, /score 10 -> 8 \(lower is better\); 2 of 2 tries kept/);
  assert.equal(git(harness.repo, "rev-list", "--count", run.branch), "3");
  brain.steps.length = 0;
  await discard(run);

  from = turns();
  brain.queue(
    { edit: value(9), cost: 0.6 },
    { edit: value(8), cost: 0.6 },
    { edit: value(7), cost: 0.6 },
  );
  run = await finish(harness, spec({ maxTries: 10, budgetUsd: 1 }));
  assert.equal(turns() - from, 2);
  assert.match(run.summary, /ended: the \$1\.00 budget is spent/);
  assert.match(run.summary, /\$1\.20 of \$1\.00 spent/);
  assert.deepEqual(
    brain.requests.slice(from).map((q) => q.limits.maxBudgetUsd),
    [1, 0.4],
  );
  brain.steps.length = 0;
  await discard(run);

  from = turns();
  brain.queue({ edit: value(7) }, { edit: value(12) });
  run = await finish(harness, spec({ direction: "higher", maxTries: 2 }));
  assert.ok(
    run.notes.includes(`#1 score=7 no gain seen, put back: change ${from + 1}`),
    run.notes.join("\n"),
  );
  assert.ok(run.notes.includes(`#2 score=12 kept: change ${from + 2}`), run.notes.join("\n"));
  assert.match(run.summary, /score 10 -> 12 \(higher is better\); 1 of 2 tries kept/);
  const second = brain.requests[from + 1];
  assert.equal(second.session.sessionId, "s1");
  assert.match(
    second.instruction,
    new RegExp(`\\| 1 \\| change ${from + 1} \\| 7 \\| no gain seen, put back \\|`),
  );
  await discard(run);

  writeFileSync(path.join(harness.repo, "silent.txt"), "x");
  git(harness.repo, "add", "-A");
  git(harness.repo, "commit", "-m", "silent");
  from = turns();
  run = await finish(harness, spec());
  assert.equal(turns(), from);
  assert.match(run.summary, /ended: the baseline did not measure: no METRIC/);
});

test("test_a_try_inside_the_spread_of_the_baseline_is_not_decided_and_put_back_and_the_summary_says_what_was_measured", async () => {
  const counterFile = path.join(temporaryFolder(), "metric-runs.txt");
  const brain = new Developer(
    { edit: value(9.8) },
    { edit: value(9) },
    { edit: value(9.3) },
    { edit: value(12) },
  );
  const harness = rig(brain, { repo: makeRepo(driftingMetric(counterFile, [0, 0.4, -0.1])) });
  const run = await finish(harness, spec({ maxTries: 4 }));
  const notes = run.notes.join("\n");

  assert.match(
    run.notes[0],
    /baseline score=10 \(lower is better; baseline measured 3 times, spread 0\.5\)/,
  );
  assert.ok(run.notes.includes("#1 score=9.8 not decided, put back: change 1"), notes);
  assert.ok(run.notes.includes("#2 score=9 kept: change 2"), notes);
  assert.ok(run.notes.includes("#3 score=9.3 not decided, put back: change 3"), notes);
  assert.ok(run.notes.includes("#4 score=12 no gain seen, put back: change 4"), notes);
  assert.equal(readFileSync(path.join(run.dir, "value.txt"), "utf-8"), "9\n");
  assert.equal(git(harness.repo, "rev-list", "--count", run.branch), "2");
  assert.match(
    run.summary,
    /score 10 -> 9 \(lower is better\); 1 of 4 tries kept, 2 not decided, \$0\.00 of \$5\.00 spent/,
  );
  assert.match(
    run.summary,
    /Not decided: #1, #3 moved score by no more than the baseline's own spread \(0\.5\)/,
  );
  assert.match(run.summary, /baseline measured 3 times, spread 0\.5\. A try without gain is one/);
  assert.match(brain.requests[0].instruction, /better than the best by more than 0\.5/);
  assert.match(brain.requests[0].instruction, /recorded as not decided, not as a failure/);
  assert.match(harness.research.status(), /baseline 10, best 9 \(lower is better; baseline/);
  await harness.research.discard();

  const once = rig(new Developer({ edit: value(9.9) }));
  const single = await finish(once, spec({ maxTries: 1, baselineRuns: 1 }));
  assert.ok(single.notes.includes("#1 score=9.9 kept: change 1"), single.notes.join("\n"));
  assert.match(single.summary, /baseline measured once, so its own noise is not known/);

  const lower = { direction: "lower", best: 10 } as const;
  assert.equal(verdictOf({ ...lower, value: 9, spread: 0.5 }), "supported");
  assert.equal(verdictOf({ ...lower, value: 9.5, spread: 0.5 }), "not decided");
  assert.equal(verdictOf({ ...lower, value: 10.5, spread: 0.5 }), "not decided");
  assert.equal(verdictOf({ ...lower, value: 11, spread: 0.5 }), "no gain seen");
  assert.equal(verdictOf({ ...lower, value: 10, spread: 0 }), "no gain seen");
  assert.equal(verdictOf({ ...lower, value: 9.99, spread: 0 }), "supported");
  assert.equal(verdictOf({ direction: "higher", best: 10, value: 11, spread: 0.5 }), "supported");
  assert.equal(verdictOf({ direction: "higher", best: 10, value: 9, spread: 0.5 }), "no gain seen");
});

test("test_a_discarded_run_says_that_git_could_not_delete_its_branch", async () => {
  const brain = new Developer();
  const harness = rig(brain);
  brain.queue({ edit: value(7) });
  const run = await finish(harness, spec({ maxTries: 1 }));
  writeFileSync(path.join(harness.repo, ".git", "refs", "heads", `${run.branch}.lock`), "");
  assert.equal(
    await harness.research.discard(),
    `removed the worktree of ${run.branch}; git could not delete the branch, it is still in your repository`,
  );
});

test("test_stop_ends_a_running_try_and_puts_its_files_back_and_a_second_run_is_refused_while_one_runs_and_until_the_last_is_discarded", async () => {
  const brain = new Stuck();
  const harness = rig(brain);
  assert.equal(harness.research.stop(), false, "no run yet");
  const first = await harness.research.start("web:t", spec());
  await assert.rejects(harness.research.start("web:t", spec()), /a run is going/);
  await assert.rejects(harness.research.discard(), /stop first/);
  await brain.started.promise;
  assert.equal(harness.research.stop(), true);
  await first.done;
  assert.equal(existsSync(path.join(first.dir, "half.txt")), false);
  assert.equal(readFileSync(path.join(first.dir, "value.txt"), "utf-8"), "10\n");
  assert.match(harness.notices.at(-1) ?? "", /ended: stopped\n.*0 of 0 tries kept/);
  assert.equal(harness.research.stop(), false);

  await assert.rejects(harness.research.start("web:t", spec()), /still here/);
  assert.equal(await harness.research.discard(), `removed ${first.branch} and its worktree`);
  assert.equal(git(harness.repo, "branch", "--list", "autoresearch/*"), "");
  assert.equal(existsSync(first.dir), false);
  assert.equal(harness.research.stop(), false, "discarded: no run any more");
  const second = await harness.research.start("web:t", spec({ maxTries: 1 }));
  assert.notEqual(second.id, first.id);
  harness.research.stop();
  await second.done;
});

test("test_a_repo_its_human_does_not_trust_and_a_folder_that_is_not_a_git_repo_are_refused_and_the_command_starts_nothing_on_a_bad_line", async () => {
  const brain = new Developer();
  const harness = rig(brain, { trusted: false });
  await assert.rejects(harness.research.start("web:t", spec()), (error: unknown) => {
    assert.ok(error instanceof AutoResearchError);
    assert.match(error.message, /not trusted/);
    return true;
  });
  assert.equal(git(harness.repo, "branch", "--list", "autoresearch/*"), "");
  assert.equal(brain.requests.length, 0);
  assert.match(harness.research.status(), /no run here/);

  const plain = rig(new Developer(), { repo: temporaryFolder() });
  await assert.rejects(plain.research.start("web:t", spec()), /not the top of a git repository/);
  assert.match(plain.research.status(), /no run here/);

  const said: string[] = [];
  const part = autoresearchCommands(harness.research)["/autoresearch"];
  const call = (readonly = false): CommandCall =>
    ({
      chat: "web:t",
      kit: readonly ? ({ lendsNoWriters: true } as CommandCall["kit"]) : null,
      admin: true,
      via: "web",
      say: async (text: string) => {
        said.push(text);
      },
    }) satisfies CommandCall;
  await part("stop", call());
  await part("--metric x", call());
  await part('speed up --metric "node metric.js"', call(true));
  assert.match(said[0], /no run is going/);
  assert.match(said[1], /no goal given/);
  assert.match(said[2], /Ask mode is read-only/);
  assert.match(harness.research.status(), /no run here/);
});

test("test_flags_are_taken_from_anywhere_in_what_was_typed_and_the_last_metric_line_of_the_output_is_the_value", () => {
  assert.deepEqual(
    parseGoal(`make it fast --metric "node bench.js --quick" --higher --max 4 --budget $2.5`),
    {
      goal: "make it fast",
      metric: "node bench.js --quick",
      direction: "higher",
      maxTries: 4,
      budgetUsd: 2.5,
      baselineRuns: DEFAULT_BASELINE_RUNS,
    },
  );
  assert.deepEqual(parseGoal("--metric=npm\u0020 shorten the loop"), {
    goal: "shorten the loop",
    metric: "npm",
    direction: "lower",
    maxTries: DEFAULT_MAX,
    budgetUsd: DEFAULT_BUDGET_USD,
    baselineRuns: DEFAULT_BASELINE_RUNS,
  });
  assert.deepEqual(parseGoal("tăng tốc --metric 'node a.js'"), {
    goal: "tăng tốc",
    metric: "node a.js",
    direction: "lower",
    maxTries: DEFAULT_MAX,
    budgetUsd: DEFAULT_BUDGET_USD,
    baselineRuns: DEFAULT_BASELINE_RUNS,
  });
  assert.deepEqual(parseGoal("  go   --metric   x  --baseline 5 "), {
    goal: "go",
    metric: "x",
    direction: "lower",
    maxTries: DEFAULT_MAX,
    budgetUsd: DEFAULT_BUDGET_USD,
    baselineRuns: 5,
  });
  assert.equal((parseGoal("go --metric x --budget 0.01") as AutoresearchGoal).budgetUsd, 0.01);

  assert.match(String(parseGoal("")), /no goal given/);
  assert.match(String(parseGoal("faster")), /--metric needs the command/);
  assert.match(String(parseGoal('--metric "x"')), /no goal given/);
  assert.match(String(parseGoal("go --metric x --lower --higher")), /exclude each other/);
  assert.match(String(parseGoal("go --metric x --max 0")), /--max is a whole number/);
  assert.match(String(parseGoal("go --metric x --max 1.5")), /--max is a whole number/);
  assert.match(String(parseGoal("go --metric x --max two")), /--max is a whole number/);
  assert.match(String(parseGoal("go --metric x --budget 0")), /above 0/);
  assert.match(String(parseGoal("go --metric x --budget -1")), /--budget is an amount/);
  assert.match(String(parseGoal("go --metric x --budget lots")), /--budget is an amount/);
  assert.match(String(parseGoal("go --metric x --baseline 0")), /--baseline is a whole number/);
  assert.match(String(parseGoal("go --metric x --baseline 2.5")), /--baseline is a whole number/);

  assert.deepEqual(readMetric("METRIC a=1\nnoise\n  METRIC a=2.5e1\r\nMETRIC a=oops\ndone"), {
    name: "a",
    value: 25,
  });
  assert.deepEqual(readMetric("METRIC a=1\nMETRIC b=2\n", "a"), { name: "a", value: 1 });
  assert.equal(readMetric("metric a=1\nMETRIC a=\nMETRIC=3"), null);
  assert.equal(readMetric(""), null);
  assert.deepEqual(readMetric("METRIC a=-3"), { name: "a", value: -3 });
  assert.deepEqual(readMetric("METRIC a=5\r\nMETRIC a=6\r\n"), { name: "a", value: 6 });
  for (const text of ["METRIC a=NaN", "METRIC a=Infinity", "METRIC a=0x10", "METRIC a = 5"]) {
    assert.equal(readMetric(text), null, text);
  }
  assert.equal(readMetric("METRIC a=1e999")?.value, Number.POSITIVE_INFINITY);
});
