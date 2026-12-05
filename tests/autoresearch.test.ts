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
  DEFAULT_BUDGET_USD,
  DEFAULT_MAX,
  parseSpec,
  readMetric,
  type Spec,
  type Started,
} from "../src/chat/autoresearch.ts";
import { FakeChatHumans } from "../src/chat/humans.ts";
import { type BrainRequest, type BrainResult, newBrainResult } from "../src/core/domain.ts";
import { Settings } from "../src/core/settings.ts";
import { Trust } from "../src/repo/trust.ts";
import { abortError } from "../src/std/aio.ts";
import { Background } from "../src/std/background.ts";
import { autoresearchCommands } from "../src/ui/commands/autoresearch.ts";
import type { Asked } from "../src/ui/commands/part.ts";
import { tmpDir } from "./support/helpers.ts";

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
  private readonly steps: Step[];

  constructor(...steps: Step[]) {
    super();
    this.steps = steps;
  }

  override async run(request: BrainRequest): Promise<BrainResult> {
    this.requests.push(request);
    const step = this.steps.shift();
    if (step === undefined) throw new BrainError("no step left");
    step.edit(request.cwd);
    return newBrainResult({
      session_id: "s1",
      text: `change ${this.requests.length}`,
      cost_usd: step.cost ?? 0,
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

const spec = (over: Partial<Spec> = {}): Spec => ({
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
    brain,
    sessions,
    settings: new Settings(path.join(tmpDir(), "settings.json")),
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

/** Run to the end and give the run's names, the chat's lines and the summary. */
async function finish(r: ReturnType<typeof rig>, s: Spec): Promise<Started & { summary: string }> {
  const run = await r.research.start("web:t", s);
  await run.done;
  return { ...run, summary: r.notices.at(-1) ?? "" };
}

test("test_a_try_that_improves_the_metric_is_committed_on_the_private_branch", async () => {
  const r = rig(new Developer({ edit: value(7), cost: 0.25 }));
  const run = await finish(r, spec({ max: 1 }));
  assert.equal(
    git(r.repo, "log", "-1", "--format=%s", run.branch),
    `autoresearch(${run.id}): change 1 (score=7)`,
  );
  assert.equal(readFileSync(path.join(run.dir, "value.txt"), "utf-8"), "7\n");
  assert.equal(git(run.dir, "status", "--porcelain"), "");
  // the human's checkout and its branch are not touched
  assert.equal(readFileSync(path.join(r.repo, "value.txt"), "utf-8"), "10\n");
  assert.equal(git(r.repo, "rev-list", "--count", "main"), "1");
  assert.ok(r.notices.includes("#1 score=7 kept: change 1"), r.notices.join("\n"));
  assert.match(run.summary, /score 10 -> 7 \(lower is better\); 1 of 1 tries kept, \$0\.25 spent/);
  assert.match(run.summary, new RegExp(`git log autoresearch/${run.id}`));
  assert.match(run.summary, /Nothing is merged or pushed/);
});

test("test_a_try_that_does_not_improve_is_put_back_with_its_new_files", async () => {
  const r = rig(
    new Developer({
      edit: (cwd) => {
        value(15)(cwd);
        touch("junk.txt")(cwd);
      },
    }),
  );
  const run = await finish(r, spec({ max: 1 }));
  assert.equal(readFileSync(path.join(run.dir, "value.txt"), "utf-8"), "10\n");
  assert.equal(existsSync(path.join(run.dir, "junk.txt")), false);
  assert.equal(git(r.repo, "rev-list", "--count", run.branch), "1");
  assert.ok(r.notices.includes("#1 score=15 reverted: change 1"), r.notices.join("\n"));
  assert.match(run.summary, /score 10 -> 10 \(lower is better\); 0 of 1 tries kept/);
});

test("test_a_try_with_no_metric_line_is_a_failure_and_is_put_back", async () => {
  const r = rig(new Developer({ edit: touch("silent.txt") }));
  const run = await finish(r, spec({ max: 1 }));
  assert.equal(existsSync(path.join(run.dir, "silent.txt")), false);
  assert.ok(
    r.notices.some((n) =>
      n.startsWith("#1 failed: no METRIC score=<number> line in its output, reverted"),
    ),
    r.notices.join("\n"),
  );
});

test("test_three_failed_tries_in_a_row_end_the_run", async () => {
  const crash = { edit: touch("crash.txt") };
  const brain = new Developer(crash, crash, crash, crash);
  const r = rig(brain);
  const run = await finish(r, spec({ max: 10 }));
  assert.equal(brain.requests.length, 3);
  assert.match(run.summary, /ended: 3 failed tries in a row/);
  assert.ok(r.notices.some((n) => n.startsWith("#3 failed: the metric command crashed (exit 3)")));
  assert.equal(existsSync(path.join(run.dir, "crash.txt")), false);
});

test("test_a_try_that_measured_resets_the_count_of_failures", async () => {
  const crash = { edit: touch("crash.txt") };
  const worse = { edit: value(12) };
  const brain = new Developer(crash, crash, worse, crash, crash, { edit: value(3) });
  const r = rig(brain);
  const run = await finish(r, spec({ max: 6 }));
  assert.equal(brain.requests.length, 6);
  assert.match(run.summary, /ended: all 6 tries done/);
  assert.match(run.summary, /score 10 -> 3 \(lower is better\); 1 of 6 tries kept/);
});

test("test_the_run_ends_after_max_tries", async () => {
  const brain = new Developer({ edit: value(9) }, { edit: value(8) }, { edit: value(7) });
  const r = rig(brain);
  const run = await finish(r, spec({ max: 2 }));
  assert.equal(brain.requests.length, 2);
  assert.match(run.summary, /ended: all 2 tries done/);
  assert.match(run.summary, /score 10 -> 8 \(lower is better\); 2 of 2 tries kept/);
  assert.equal(git(r.repo, "rev-list", "--count", run.branch), "3");
});

test("test_the_run_ends_when_the_turns_have_cost_the_budget", async () => {
  const brain = new Developer(
    { edit: value(9), cost: 0.6 },
    { edit: value(8), cost: 0.6 },
    { edit: value(7), cost: 0.6 },
  );
  const r = rig(brain);
  const run = await finish(r, spec({ max: 10, budget: 1 }));
  assert.equal(brain.requests.length, 2);
  assert.match(run.summary, /ended: the \$1\.00 budget is spent/);
  assert.match(run.summary, /\$1\.20 spent/);
  // each turn is capped at what is left
  assert.deepEqual(
    brain.requests.map((q) => q.max_budget_usd),
    [1, 0.4],
  );
});

test("test_stop_ends_a_running_try_and_puts_its_files_back", async () => {
  const brain = new Stuck();
  const r = rig(brain);
  const run = await r.research.start("web:t", spec());
  await brain.started.promise;
  assert.equal(r.research.stop(), true);
  await run.done;
  assert.equal(existsSync(path.join(run.dir, "half.txt")), false);
  assert.equal(readFileSync(path.join(run.dir, "value.txt"), "utf-8"), "10\n");
  assert.match(r.notices.at(-1) ?? "", /ended: stopped\n.*0 of 0 tries kept/);
  assert.equal(r.research.stop(), false);
});

test("test_a_repo_its_human_does_not_trust_is_refused_before_anything_is_made", async () => {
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
});

test("test_a_folder_that_is_not_a_git_repo_is_refused_and_leaves_no_run", async () => {
  const r = rig(new Developer(), { repo: tmpDir() });
  await assert.rejects(r.research.start("web:t", spec()), /not the top of a git repository/);
  assert.match(r.research.status(), /no run here/);
});

test("test_a_second_run_is_refused_while_one_runs_and_until_the_last_is_discarded", async () => {
  const brain = new Stuck();
  const r = rig(brain);
  const first = await r.research.start("web:t", spec());
  await assert.rejects(r.research.start("web:t", spec()), /a run is going/);
  await assert.rejects(r.research.discard(), /stop first/);
  await brain.started.promise;
  r.research.stop();
  await first.done;
  await assert.rejects(r.research.start("web:t", spec()), /still here/);
  assert.equal(await r.research.discard(), `removed ${first.branch} and its worktree`);
  assert.equal(git(r.repo, "branch", "--list", "autoresearch/*"), "");
  assert.equal(existsSync(first.dir), false);
  const second = await r.research.start("web:t", spec({ max: 1 }));
  assert.notEqual(second.id, first.id);
  r.research.stop();
  await second.done;
});

test("test_higher_keeps_a_larger_value_and_puts_a_smaller_one_back", async () => {
  const brain = new Developer({ edit: value(7) }, { edit: value(12) });
  const r = rig(brain);
  const run = await finish(r, spec({ direction: "higher", max: 2 }));
  assert.ok(r.notices.includes("#1 score=7 reverted: change 1"), r.notices.join("\n"));
  assert.ok(r.notices.includes("#2 score=12 kept: change 2"), r.notices.join("\n"));
  assert.match(run.summary, /score 10 -> 12 \(higher is better\); 1 of 2 tries kept/);
});

test("test_a_baseline_that_prints_no_metric_ends_the_run_before_the_developer_is_asked", async () => {
  const repo = makeRepo();
  writeFileSync(path.join(repo, "silent.txt"), "x");
  git(repo, "add", "-A");
  git(repo, "commit", "-m", "silent");
  const brain = new Developer();
  const r = rig(brain, { repo });
  const run = await finish(r, spec());
  assert.equal(brain.requests.length, 0);
  assert.match(run.summary, /ended: the baseline did not measure: no METRIC/);
});

test("test_the_developer_works_in_the_worktree_in_its_own_session_and_sees_the_earlier_tries", async () => {
  const brain = new Developer({ edit: value(15) }, { edit: value(8) });
  const r = rig(brain);
  const run = await finish(r, spec({ max: 2 }));
  const [first, second] = brain.requests;
  assert.equal(first.cwd, run.dir);
  assert.equal(first.session_id, null);
  assert.equal(second.session_id, "s1");
  assert.equal(r.sessions.get(`autoresearch:${run.id}`, "software-engineer"), "s1");
  assert.match(first.instruction, /Goal: make the score smaller/);
  assert.match(first.instruction, /node metric\.js/);
  assert.match(first.instruction, /Baseline score=10\. Best so far score=10\./);
  assert.match(first.instruction, /Tries so far:\nnone yet/);
  assert.match(second.instruction, /\| 1 \| change 1 \| 15 \| reverted \|/);
});

test("test_flags_are_taken_from_anywhere_in_what_was_typed", () => {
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
});

test("test_what_is_missing_or_wrong_in_the_flags_is_said", () => {
  assert.match(String(parseSpec("faster")), /--metric needs the command/);
  assert.match(String(parseSpec('--metric "x"')), /no goal given/);
  assert.match(String(parseSpec("go --metric x --lower --higher")), /exclude each other/);
  assert.match(String(parseSpec("go --metric x --max 0")), /--max is a whole number/);
  assert.match(String(parseSpec("go --metric x --max two")), /--max is a whole number/);
  assert.match(String(parseSpec("go --metric x --budget 0")), /above 0/);
  assert.match(String(parseSpec("go --metric x --budget lots")), /--budget is an amount/);
});

test("test_the_last_metric_line_of_the_output_is_the_value", () => {
  assert.deepEqual(readMetric("METRIC a=1\nnoise\n  METRIC a=2.5e1\r\nMETRIC a=oops\ndone"), {
    name: "a",
    value: 25,
  });
  assert.deepEqual(readMetric("METRIC a=1\nMETRIC b=2\n", "a"), { name: "a", value: 1 });
  assert.equal(readMetric("metric a=1\nMETRIC a=\nMETRIC=3"), null);
});

test("test_the_command_answers_in_the_chat_and_starts_nothing_on_a_bad_line", async () => {
  const r = rig(new Developer());
  const said: string[] = [];
  const part = autoresearchCommands(r.research)["/autoresearch"];
  const call = (readonly = false): Asked =>
    ({
      chat: "web:t",
      kit: readonly ? ({ readonly: true } as Asked["kit"]) : null,
      admin: true,
      via: "web",
      say: async (t: string) => {
        said.push(t);
      },
    }) satisfies Asked;
  await part("stop", call());
  await part("--metric x", call());
  await part('speed up --metric "node metric.js"', call(true));
  assert.match(said[0], /no run is going/);
  assert.match(said[1], /no goal given/);
  assert.match(said[2], /Ask mode is read-only/);
  assert.match(r.research.status(), /no run here/);
});
