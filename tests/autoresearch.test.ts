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
  DEFAULT_BUDGET_USD,
  DEFAULT_MAX,
  parseSpec,
  readMetric,
  type Started,
} from "../src/chat/autoresearch.ts";
import { FakeChatHumans } from "../src/chat/humans.ts";
import { type BrainRequest, type BrainResult, newBrainResult } from "../src/core/domain.ts";
import { Settings } from "../src/core/settings.ts";
import { Trust } from "../src/repo/trust.ts";
import { autoresearchCommands } from "../src/server/commands/autoresearch.ts";
import type { CommandCall } from "../src/server/commands/part.ts";
import { abortError, Slots } from "../src/std/aio.ts";
import { Background } from "../src/std/background.ts";
import { approveWithoutAsking, tmpDir } from "./support/helpers.ts";

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-C", cwd, ...args], { encoding: "utf-8" }).trim();

const METRIC_JS = `const fs = require("node:fs");
if (fs.existsSync("crash.txt")) process.exit(3);
if (fs.existsSync("silent.txt")) { console.log("nothing to see"); process.exit(0); }
console.log("noise");
console.log("METRIC score=" + fs.readFileSync("value.txt", "utf8").trim());
console.log("done");
`;

/** A git repo whose metric prints `score` from `value.txt` (10), crashes when `crash.txt` exists and prints nothing when `silent.txt` does. */
function makeRepo(): string {
  const repo = path.join(tmpDir(), "repo");
  mkdirSync(repo);
  git(repo, "init", "-b", "main");
  git(repo, "config", "user.name", "Tester");
  git(repo, "config", "user.email", "tester@local");
  writeFileSync(path.join(repo, "metric.js"), METRIC_JS);
  writeFileSync(path.join(repo, "value.txt"), "10\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-m", "init");
  return repo;
}

/** What a scripted developer turn does to the worktree it runs in, and what it costs. */
interface Step {
  edit: (cwd: string) => void;
  cost?: number;
}

/** A brain whose turns edit the worktree as scripted, as a developer would. */
class Developer extends Brain {
  readonly requests: BrainRequest[] = [];
  readonly steps: Step[];

  constructor(...steps: Step[]) {
    super();
    this.steps = steps;
  }

  /** More turns after the ones it was built with. */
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

/** A brain that edits a file, then waits for its turn to be stopped. */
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
  (cwd) =>
    writeFileSync(path.join(cwd, "value.txt"), `${n}\n`);
const touch =
  (name: string): Step["edit"] =>
  (cwd) =>
    writeFileSync(path.join(cwd, name), "x");

const spec = (over: Partial<AutoresearchGoal> = {}): AutoresearchGoal => ({
  goal: "make the score smaller",
  metric: "node metric.js",
  direction: "lower",
  max: 5,
  budget: 5,
  ...over,
});

function rig(brain: Brain, opts: { repo?: string; trusted?: boolean } = {}) {
  const repo = opts.repo ?? makeRepo();
  const notices: string[] = [];
  const sessions = new InMemorySessionStore();
  const trust =
    opts.trusted === false
      ? new Trust(path.join(tmpDir(), "trust.json"), repo)
      : new Trust(null, repo);
  const research = new AutoResearch({
    repo,
    slots: new Slots(() => 1),
    brain,
    sessions,
    settings: approveWithoutAsking(new Settings(path.join(tmpDir(), "settings.json"))),
    approvals: new Approvals(new FakeChatHumans()),
    trust,
    background: new Background(),
    notify: async (_chat, text) => {
      notices.push(text);
    },
    trace: () => {},
  });
  return { repo, research, notices, sessions };
}

/** Run to the end and give the run's names, the chat's lines of this run and the summary. */
async function finish(
  r: ReturnType<typeof rig>,
  s: AutoresearchGoal,
): Promise<Started & { summary: string; notes: string[] }> {
  const from = r.notices.length;
  const run = await r.research.start("web:t", s);
  await run.done;
  return { ...run, summary: r.notices.at(-1) ?? "", notes: r.notices.slice(from) };
}

test("test_a_run_keeps_the_tries_that_improve_the_metric_puts_back_the_others_and_ends_by_its_limits", async () => {
  const brain = new Developer();
  const r = rig(brain);
  const turns = () => brain.requests.length;
  const discard = async (run: Started) => {
    assert.equal(await r.research.discard(), `removed ${run.branch} and its worktree`);
    assert.equal(existsSync(run.dir), false);
  };

  // a try that improves the metric is committed on the private branch
  brain.queue({ edit: value(7), cost: 0.25 });
  let run = await finish(r, spec({ max: 1 }));
  assert.equal(
    git(r.repo, "log", "-1", "--format=%s", run.branch),
    `autoresearch(${run.id}): change 1 (score=7)`,
  );
  assert.equal(readFileSync(path.join(run.dir, "value.txt"), "utf-8"), "7\n");
  assert.equal(git(run.dir, "status", "--porcelain"), "");
  // the human's checkout and its branch are not touched
  assert.equal(readFileSync(path.join(r.repo, "value.txt"), "utf-8"), "10\n");
  assert.equal(git(r.repo, "rev-list", "--count", "main"), "1");
  assert.ok(run.notes.includes("#1 score=7 kept: change 1"), run.notes.join("\n"));
  assert.match(run.summary, /score 10 -> 7 \(lower is better\); 1 of 1 tries kept, \$0\.25 spent/);
  assert.match(run.summary, new RegExp(`git log autoresearch/${run.id}`));
  assert.match(run.summary, /Nothing is merged or pushed/);
  // the developer works in the worktree, in its own session
  assert.equal(brain.requests[0].cwd, run.dir);
  assert.equal(brain.requests[0].sessionId, null);
  assert.match(brain.requests[0].instruction, /Goal: make the score smaller/);
  assert.match(brain.requests[0].instruction, /node metric\.js/);
  assert.match(brain.requests[0].instruction, /Baseline score=10\. Best so far score=10\./);
  assert.match(brain.requests[0].instruction, /Tries so far:\nnone yet/);
  assert.equal(r.sessions.get(`autoresearch:${run.id}`, "software-engineer"), "s1");
  await discard(run);

  // a try that does not improve is put back with its new files
  let from = turns();
  brain.queue({
    edit: (cwd) => {
      value(15)(cwd);
      touch("junk.txt")(cwd);
    },
  });
  run = await finish(r, spec({ max: 1 }));
  assert.equal(readFileSync(path.join(run.dir, "value.txt"), "utf-8"), "10\n");
  assert.equal(existsSync(path.join(run.dir, "junk.txt")), false);
  assert.equal(git(r.repo, "rev-list", "--count", run.branch), "1");
  assert.ok(run.notes.includes(`#1 score=15 reverted: change ${from + 1}`), run.notes.join("\n"));
  assert.match(run.summary, /score 10 -> 10 \(lower is better\); 0 of 1 tries kept/);
  await discard(run);

  // a try with no metric line is a failure and is put back
  brain.queue({ edit: touch("silent.txt") });
  run = await finish(r, spec({ max: 1 }));
  assert.equal(existsSync(path.join(run.dir, "silent.txt")), false);
  assert.ok(
    run.notes.some((n) =>
      n.startsWith("#1 failed: no METRIC score=<number> line in its output, reverted"),
    ),
    run.notes.join("\n"),
  );
  await discard(run);

  // three failed tries in a row end the run
  const crash = { edit: touch("crash.txt") };
  from = turns();
  brain.queue(crash, crash, crash, crash);
  run = await finish(r, spec({ max: 10 }));
  assert.equal(turns() - from, 3);
  assert.match(run.summary, /ended: 3 failed tries in a row/);
  assert.ok(run.notes.some((n) => n.startsWith("#3 failed: the metric command crashed (exit 3)")));
  assert.equal(existsSync(path.join(run.dir, "crash.txt")), false);
  brain.steps.length = 0; // the fourth crash was never asked for
  await discard(run);

  // a try that measured resets the count of failures
  from = turns();
  brain.queue(crash, crash, { edit: value(12) }, crash, crash, { edit: value(3) });
  run = await finish(r, spec({ max: 6 }));
  assert.equal(turns() - from, 6);
  assert.match(run.summary, /ended: all 6 tries done/);
  assert.match(run.summary, /score 10 -> 3 \(lower is better\); 1 of 6 tries kept/);
  await discard(run);

  // the run ends after max tries
  from = turns();
  brain.queue({ edit: value(9) }, { edit: value(8) }, { edit: value(7) });
  run = await finish(r, spec({ max: 2 }));
  assert.equal(turns() - from, 2);
  assert.match(run.summary, /ended: all 2 tries done/);
  assert.match(run.summary, /score 10 -> 8 \(lower is better\); 2 of 2 tries kept/);
  assert.equal(git(r.repo, "rev-list", "--count", run.branch), "3");
  brain.steps.length = 0;
  await discard(run);

  // the run ends when the turns have cost the budget, each turn capped at what is left
  from = turns();
  brain.queue(
    { edit: value(9), cost: 0.6 },
    { edit: value(8), cost: 0.6 },
    { edit: value(7), cost: 0.6 },
  );
  run = await finish(r, spec({ max: 10, budget: 1 }));
  assert.equal(turns() - from, 2);
  assert.match(run.summary, /ended: the \$1\.00 budget is spent/);
  assert.match(run.summary, /\$1\.20 spent/);
  assert.deepEqual(
    brain.requests.slice(from).map((q) => q.maxBudgetUsd),
    [1, 0.4],
  );
  brain.steps.length = 0;
  await discard(run);

  // higher keeps a larger value and puts a smaller one back; later tries see the earlier ones
  from = turns();
  brain.queue({ edit: value(7) }, { edit: value(12) });
  run = await finish(r, spec({ direction: "higher", max: 2 }));
  assert.ok(run.notes.includes(`#1 score=7 reverted: change ${from + 1}`), run.notes.join("\n"));
  assert.ok(run.notes.includes(`#2 score=12 kept: change ${from + 2}`), run.notes.join("\n"));
  assert.match(run.summary, /score 10 -> 12 \(higher is better\); 1 of 2 tries kept/);
  const second = brain.requests[from + 1];
  assert.equal(second.sessionId, "s1");
  assert.match(
    second.instruction,
    new RegExp(`\\| 1 \\| change ${from + 1} \\| 7 \\| reverted \\|`),
  );
  await discard(run);

  // a baseline that prints no metric ends the run before the developer is asked
  writeFileSync(path.join(r.repo, "silent.txt"), "x");
  git(r.repo, "add", "-A");
  git(r.repo, "commit", "-m", "silent");
  from = turns();
  run = await finish(r, spec());
  assert.equal(turns(), from);
  assert.match(run.summary, /ended: the baseline did not measure: no METRIC/);
});

test("test_stop_ends_a_running_try_and_puts_its_files_back_and_a_second_run_is_refused_while_one_runs_and_until_the_last_is_discarded", async () => {
  const brain = new Stuck();
  const r = rig(brain);
  assert.equal(r.research.stop(), false); // no run yet
  const first = await r.research.start("web:t", spec());
  await assert.rejects(r.research.start("web:t", spec()), /a run is going/);
  await assert.rejects(r.research.discard(), /stop first/);
  await brain.started.promise;
  assert.equal(r.research.stop(), true);
  await first.done;
  assert.equal(existsSync(path.join(first.dir, "half.txt")), false);
  assert.equal(readFileSync(path.join(first.dir, "value.txt"), "utf-8"), "10\n");
  assert.match(r.notices.at(-1) ?? "", /ended: stopped\n.*0 of 0 tries kept/);
  assert.equal(r.research.stop(), false);

  await assert.rejects(r.research.start("web:t", spec()), /still here/);
  assert.equal(await r.research.discard(), `removed ${first.branch} and its worktree`);
  assert.equal(git(r.repo, "branch", "--list", "autoresearch/*"), "");
  assert.equal(existsSync(first.dir), false);
  assert.equal(r.research.stop(), false); // discarded: no run any more
  const second = await r.research.start("web:t", spec({ max: 1 }));
  assert.notEqual(second.id, first.id);
  r.research.stop();
  await second.done;
});

test("test_a_repo_its_human_does_not_trust_and_a_folder_that_is_not_a_git_repo_are_refused_and_the_command_starts_nothing_on_a_bad_line", async () => {
  const brain = new Developer();
  const r = rig(brain, { trusted: false });
  await assert.rejects(r.research.start("web:t", spec()), (e: unknown) => {
    assert.ok(e instanceof AutoResearchError);
    assert.match(e.message, /not trusted/);
    return true;
  });
  assert.equal(git(r.repo, "branch", "--list", "autoresearch/*"), "");
  assert.equal(brain.requests.length, 0);
  assert.match(r.research.status(), /no run here/);

  const plain = rig(new Developer(), { repo: tmpDir() });
  await assert.rejects(plain.research.start("web:t", spec()), /not the top of a git repository/);
  assert.match(plain.research.status(), /no run here/);

  const said: string[] = [];
  const part = autoresearchCommands(r.research)["/autoresearch"];
  const call = (readonly = false): CommandCall =>
    ({
      chat: "web:t",
      kit: readonly ? ({ readonly: true } as CommandCall["kit"]) : null,
      admin: true,
      via: "web",
      say: async (t: string) => {
        said.push(t);
      },
    }) satisfies CommandCall;
  await part("stop", call());
  await part("--metric x", call());
  await part('speed up --metric "node metric.js"', call(true));
  assert.match(said[0], /no run is going/);
  assert.match(said[1], /no goal given/);
  assert.match(said[2], /Ask mode is read-only/);
  assert.match(r.research.status(), /no run here/);
});

test("test_flags_are_taken_from_anywhere_in_what_was_typed_and_the_last_metric_line_of_the_output_is_the_value", () => {
  assert.deepEqual(
    parseSpec(`make it fast --metric "node bench.js --quick" --higher --max 4 --budget $2.5`),
    {
      goal: "make it fast",
      metric: "node bench.js --quick",
      direction: "higher",
      max: 4,
      budget: 2.5,
    },
  );
  assert.deepEqual(parseSpec("--metric=npm\u0020 shorten the loop"), {
    goal: "shorten the loop",
    metric: "npm",
    direction: "lower",
    max: DEFAULT_MAX,
    budget: DEFAULT_BUDGET_USD,
  });
  assert.deepEqual(parseSpec("tăng tốc --metric 'node a.js'"), {
    goal: "tăng tốc",
    metric: "node a.js",
    direction: "lower",
    max: DEFAULT_MAX,
    budget: DEFAULT_BUDGET_USD,
  });
  assert.deepEqual(parseSpec("  go   --metric   x  "), {
    goal: "go",
    metric: "x",
    direction: "lower",
    max: DEFAULT_MAX,
    budget: DEFAULT_BUDGET_USD,
  });
  assert.equal((parseSpec("go --metric x --budget 0.01") as AutoresearchGoal).budget, 0.01);

  // what is missing or wrong in the flags is said
  assert.match(String(parseSpec("")), /no goal given/);
  assert.match(String(parseSpec("faster")), /--metric needs the command/);
  assert.match(String(parseSpec('--metric "x"')), /no goal given/);
  assert.match(String(parseSpec("go --metric x --lower --higher")), /exclude each other/);
  assert.match(String(parseSpec("go --metric x --max 0")), /--max is a whole number/);
  assert.match(String(parseSpec("go --metric x --max 1.5")), /--max is a whole number/);
  assert.match(String(parseSpec("go --metric x --max two")), /--max is a whole number/);
  assert.match(String(parseSpec("go --metric x --budget 0")), /above 0/);
  assert.match(String(parseSpec("go --metric x --budget -1")), /--budget is an amount/);
  assert.match(String(parseSpec("go --metric x --budget lots")), /--budget is an amount/);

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
  // BUG?: a value too large for a number reads as Infinity and counts as a measurement
  assert.equal(readMetric("METRIC a=1e999")?.value, Number.POSITIVE_INFINITY);
});
