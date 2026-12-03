import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { FakeBrain } from "../src/brains/brain.ts";
import { InMemorySessionStore } from "../src/brains/sessions.ts";
import { Lobby } from "../src/chat/lobby.ts";
import { type BrainRequest, type BrainResult, newBrainResult, Role } from "../src/core/domain.ts";
import { FILE } from "../src/core/flow.ts";
import { UiLog } from "../src/core/uilog.ts";
import type { JobMsg, JobsBody } from "../src/core/wire.ts";
import { FakeHumans } from "../src/orchestrator/ports.ts";
import { Orchestrator } from "../src/orchestrator/service.ts";
import { EventKind, newEvent } from "../src/orchestrator/state.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import * as checks from "../src/repo/checks.ts";
import { unixNow } from "../src/std/compat.ts";
import { LIVE, Lines } from "../src/ui/lines.ts";
import { Channels } from "../src/ui/project.ts";
import { FakeAuth, lobbyDeps, personalApp, startServer, tmpDir } from "./support/helpers.ts";

const NODE = process.execPath.replaceAll("\\", "/");

type Update = Parameters<NonNullable<Parameters<typeof checks.run>[3]>>[0];

/** A channel that keeps the jobs it was told of. */
class Jobs extends FakeHumans {
  jobs: [string, Update][] = [];

  override job(channel: string, job: Update): void {
    this.jobs.push([channel, job]);
  }
}

const declare = (code: string, limit = 30) =>
  checks.newChecks({ commands: new Map([["tests", [[NODE, "-e", code], limit]]]) });

/** Prints a line every 250 ms, twelve of them: three seconds. */
const SLOW =
  "let i = 0; const t = setInterval(() => { console.log('step ' + ++i); if (i === 12) clearInterval(t); }, 250);";

test("test_a_slow_check_reports_running_then_updates_then_done", async () => {
  const seen: Update[] = [];
  const at: number[] = []; // when each report came
  const out = await checks.run(tmpDir(), declare(SLOW), undefined, (j) => {
    seen.push(j);
    at.push(performance.now());
  });
  assert.equal(out[0].ok, true);
  assert.equal(new Set(seen.map((j) => j.job)).size, 1); // one job
  assert.deepEqual(
    [seen[0].kind, seen[0].label, seen[0].status, seen[0].ended],
    ["check", "tests", "running", undefined],
  );
  const last = seen.at(-1);
  assert.ok(
    last?.status === "done" && typeof last.ended === "number" && last.ended >= last.started,
  );
  assert.equal(last?.view?.stage, "step 12");
  const midway = seen.filter((j) => j.status === "running" && j.view?.stage?.startsWith("step"));
  assert.ok(midway.length >= 1, "the view changed while it ran");
  // at most one a second between the running reports (a slow machine only spreads them further)
  const running = at.filter((_, i) => seen[i].status === "running");
  for (let i = 1; i < running.length; i++) assert.ok(running[i] - running[i - 1] >= 950);
});

test("test_a_view_held_back_by_the_throttle_goes_out_while_the_output_is_silent", async () => {
  // two lines 100 ms apart, then two silent seconds: the change must not wait for the end
  const code =
    "console.log('one'); setTimeout(() => console.log('two'), 100); setTimeout(() => {}, 2000);";
  const seen: Update[] = [];
  await checks.run(tmpDir(), declare(code), undefined, (j) => seen.push(j));
  const both = seen.findIndex((j) => j.status === "running" && j.view?.stage === "two");
  assert.ok(both >= 0, "a running message showed both lines");
  assert.equal(seen[both].view?.glance, "lines 2");
  assert.equal(seen.at(-1)?.status, "done");
});

test("test_the_last_line_of_a_check_with_no_newline_still_counts", async () => {
  // `npm test` in the command text makes it a test run; its summary has no newline at the end
  const code = "/* npm test */ process.stdout.write('✔ a (1ms)\\nℹ tests 1');";
  const seen: Update[] = [];
  await checks.run(tmpDir(), declare(code), undefined, (j) => seen.push(j));
  assert.deepEqual(seen.at(-1)?.view?.meter, { label: "tests passed", done: 1, total: 1 });
});

test("test_a_failed_check_a_check_that_cannot_run_and_a_stopped_one_say_so", async () => {
  const repo = tmpDir();
  const seen: Update[] = [];
  const report = (j: Update) => seen.push(j);
  await checks.run(repo, declare("process.exit(3)"), undefined, report);
  assert.equal(seen.at(-1)?.status, "failed");

  seen.length = 0;
  const gone = checks.newChecks({
    commands: new Map([["lint", [["no-such-program-luxebots"], 5]]]),
  });
  await checks.run(repo, gone, undefined, report);
  assert.equal(seen.at(-1)?.status, "failed");
  assert.match(seen.at(-1)?.view?.stage ?? "", /could not run: .*no-such-program-luxebots/);

  seen.length = 0;
  const stop = new AbortController();
  const stopped = checks.run(repo, declare("setInterval(() => {}, 1000)"), stop.signal, report);
  while (seen.length === 0) await sleep(10);
  stop.abort();
  await assert.rejects(stopped, { name: "AbortError" });
  assert.equal(seen.at(-1)?.status, "cancelled");
});

test("test_a_check_that_passed_on_the_same_files_reports_done_at_once", async () => {
  const repo = tmpDir();
  execFileSync("git", ["init", "-q"], { cwd: repo });
  const seen: Update[] = [];
  const report = (j: Update) => seen.push(j);
  await checks.run(repo, declare("console.log('ok')"), undefined, report);
  seen.length = 0;
  await checks.run(repo, declare("console.log('ok')"), undefined, report);
  assert.deepEqual(
    seen.map((j) => [j.status, j.view?.stage]),
    [["done", "not run again"]],
  );
});

test("test_a_job_is_live_so_no_log_keeps_it_and_a_chat_window_never_sees_it", () => {
  assert.ok(LIVE.includes("job"));
  const log = new UiLog();
  const channels = new Channels(log);
  const q = channels.subscribe();
  channels.job("web:1", {
    job: "j1",
    kind: "check",
    label: "tests",
    status: "running",
    started: 5,
  });
  assert.deepEqual(log.load("web:1"), []);
  return q.get().then((msg) => {
    assert.deepEqual(msg, {
      type: "job",
      channel: "web:1",
      job: "j1",
      kind: "check",
      label: "tests",
      status: "running",
      started: 5,
    });
    assert.equal(new Lines([], "web:1").call(msg), null);
  });
});

test("test_the_jobs_list_keeps_running_ones_and_those_done_within_a_minute", () => {
  const channels = new Channels();
  const at = unixNow();
  const job = (id: string, status: JobMsg["status"], ended?: number) =>
    channels.job("web:1", {
      job: id,
      kind: "check",
      label: id,
      status,
      started: at - 500,
      ...(ended === undefined ? {} : { ended }),
    });
  job("running", "running");
  job("fresh", "done", at - 10);
  job("old", "failed", at - 61);
  job("changed", "running");
  job("changed", "done", at); // one job, its latest word
  assert.deepEqual(
    channels
      .jobs()
      .map((j) => [j.job, j.status])
      .sort(),
    [
      ["changed", "done"],
      ["fresh", "done"],
      ["running", "running"],
    ],
  );
});

test("test_the_jobs_route_lists_a_check_while_it_runs_and_after_it_ended", async () => {
  const dir = tmpDir();
  const { app, project, repo } = personalApp(dir, new FakeBrain(), { auth: new FakeAuth() });
  const server = await startServer(app);
  const jobs = async (): Promise<JobsBody["jobs"]> =>
    ((await (await fetch(`${server.url}/api/jobs`)).json()) as JobsBody).jobs;
  try {
    assert.deepEqual(await jobs(), []);
    const ran = project.orch.runChecks(repo, declare(SLOW), {
      report: (j) => project.channels.job("web:1", j),
    });
    while ((await jobs()).length === 0) await sleep(10);
    const [running] = await jobs();
    assert.deepEqual([running.type, running.channel, running.status], ["job", "web:1", "running"]);
    await ran;
    const [done] = await jobs();
    assert.deepEqual([done.job, done.status], [running.job, "done"]); // still listed for a minute
  } finally {
    await server.close();
  }
});

/** Routes to the developer; at its stop it has just written a file, so its checks run. */
class Developer extends FakeBrain {
  readonly repo: string;

  constructor(repo: string) {
    super();
    this.repo = repo;
  }

  override async run(request: BrainRequest): Promise<BrainResult> {
    if (!request.claude_code) {
      const route = {
        department: "it-department",
        model: "sonnet",
        effort: "low",
        flow: "none",
        feature_id: "",
        approved: false,
        reason: "",
      };
      return newBrainResult({ session_id: "s-r", text: "", structured: route });
    }
    writeFileSync(path.join(this.repo, "changed.txt"), "x");
    await request.before_stop?.(true);
    return newBrainResult({ session_id: "s-dev", text: "done" });
  }
}

function toml(repo: string, code: string): void {
  mkdirSync(path.join(repo, ".luxebots"), { recursive: true });
  const argv = JSON.stringify([NODE, "-e", code]);
  writeFileSync(
    path.join(repo, FILE),
    `auto_approve_change = true\n[checks.tests]\nrun = ${argv}\n`,
  );
}

test("test_the_developers_checks_report_to_its_chat", async () => {
  const repo = tmpDir();
  toml(repo, "console.log('ok')");
  const brain = new Developer(repo);
  const human = new Jobs();
  const sessions = new InMemorySessionStore();
  const orch = new Orchestrator(new EventStore(), brain, sessions, human, {}, lobbyDeps());
  const lobby = new Lobby(orch, brain, sessions, human, orch.background, {
    ...lobbyDeps(),
    cwd: repo,
  });
  await lobby.say("fix it", { chat: "web:1" }).promise;
  await orch.waitIdle();
  assert.ok(human.jobs.length >= 2 && human.jobs.every(([fid]) => fid === "web:1"));
  assert.deepEqual([human.jobs[0][1].status, human.jobs.at(-1)?.[1].status], ["running", "done"]);
});

test("test_a_features_change_gate_checks_report_to_the_feature", async () => {
  const repo = tmpDir();
  toml(repo, "console.log('2 passed')");
  const res = (session_id: string, structured: unknown) =>
    newBrainResult({ session_id, text: "", structured, cost_usd: 0.1 });
  const task = {
    id: "api",
    role: "software-engineer",
    instruction: "api",
    depends_on: [],
    files: ["api.py"],
  };
  const pass = { findings: [], unverified: [], summary: "correct", verified: [] };
  const brain = new FakeBrain(
    res("s-ba", {
      title: "Export",
      user_stories: ["s"],
      acceptance_criteria: [{ text: "ac1", verify: "read" }],
      questions: [],
    }),
    res("s-plan", { tasks: [task] }),
    res("s-se", { status: "changed", summary: "done", branch: "feat" }),
    res("s-qa", pass),
    res("s-sec", pass),
  );
  const human = new Jobs();
  const orch = new Orchestrator(
    new EventStore(),
    brain,
    new InMemorySessionStore(),
    human,
    Object.fromEntries(Object.values(Role).map((r) => [r, repo])),
    lobbyDeps(),
  );
  await orch.handle(newEvent("F7", EventKind.REQUESTED, { request: "export", bypass: true }));
  await orch.waitIdle();
  assert.ok(human.jobs.length >= 2 && human.jobs.every(([fid]) => fid === "F7"));
  assert.equal(human.jobs.at(-1)?.[1].status, "done");
});

test("test_a_reused_check_shows_no_reader_stats", async () => {
  const repo = tmpDir();
  execFileSync("git", ["init", "-q"], { cwd: repo });
  const seen: Update[] = [];
  await checks.run(repo, declare("console.log('ok')"), undefined, (j) => seen.push(j));
  seen.length = 0;
  await checks.run(repo, declare("console.log('ok')"), undefined, (j) => seen.push(j));
  assert.deepEqual(
    seen.map((j) => j.view),
    [{ stage: "not run again" }],
  );
});
