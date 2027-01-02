import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { InMemorySessionStore } from "../src/brains/sessions.ts";
import { FakeChatHumans } from "../src/chat/humans.ts";
import { type BrainRequest, type BrainResult, newBrainResult } from "../src/core/domain.ts";
import { CHECKS_FILE } from "../src/core/flow.ts";
import { UiLog } from "../src/core/uilog.ts";
import type { JobMsg, JobsBody } from "../src/core/wire.ts";
import { Orchestrator } from "../src/orchestrator/orchestrator.ts";
import { EventKind, newEvent } from "../src/orchestrator/state.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import * as checks from "../src/repo/checks.ts";
import { ChatTranscriber, LIVE } from "../src/server/lines.ts";
import { Channels } from "../src/server/project.ts";
import { unixNow } from "../src/std/dates.ts";
import {
  eventually,
  FakeAuth,
  lobbyDependencies,
  newLobby,
  personalApp,
  startServer,
  temporaryFolder,
} from "./support/helpers.ts";

const NODE = process.execPath.replaceAll("\\", "/");

type Update = checks.JobUpdate;

class Jobs extends FakeChatHumans {
  jobs: [string, Update][] = [];

  override job(channel: string, job: Update): void {
    this.jobs.push([channel, job]);
  }
}

const declare = (code: string, limit = 30): checks.Checks =>
  checks.newChecks({
    commands: new Map([["tests", { argv: [NODE, "-e", code], timeoutS: limit, newOnly: false }]]),
  });

const SLOW =
  "let i = 0; const t = setInterval(() => { console.log('step ' + ++i); if (i === 12) clearInterval(t); }, 250);";

test("test_a_check_reports_running_updates_and_how_it_ended_and_one_that_passed_on_the_same_files_reports_done_at_once", async () => {
  {
    const seen: Update[] = [];
    const reportTimes: number[] = [];
    const out = await checks.runChecks(temporaryFolder(), {
      declared: declare(SLOW),
      report: (j: Update) => {
        seen.push(j);
        reportTimes.push(performance.now());
      },
    });
    assert.equal(out[0].ok, true);
    assert.equal(new Set(seen.map((j) => j.job)).size, 1, "one job");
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
    const running = reportTimes.filter((_, i) => seen[i].status === "running");
    for (let i = 1; i < running.length; i++) assert.ok(running[i] - running[i - 1] >= 950);
  }
  {
    const code =
      "console.log('one'); setTimeout(() => console.log('two'), 100); setTimeout(() => {}, 2000);";
    const seen: Update[] = [];
    await checks.runChecks(temporaryFolder(), {
      declared: declare(code),
      report: (j: Update) => seen.push(j),
    });
    const both = seen.findIndex((j) => j.status === "running" && j.view?.stage === "two");
    assert.ok(both >= 0, "a running message showed both lines");
    assert.equal(seen[both].view?.glance, "lines 2");
    assert.equal(seen.at(-1)?.status, "done");
  }
  {
    const code = "/* npm test */ process.stdout.write('✔ a (1ms)\\nℹ tests 1');";
    const seen: Update[] = [];
    await checks.runChecks(temporaryFolder(), {
      declared: declare(code),
      report: (j: Update) => seen.push(j),
    });
    assert.deepEqual(seen.at(-1)?.view?.meter, { label: "tests passed", done: 1, total: 1 });
  }
  {
    const repo = temporaryFolder();
    const seen: Update[] = [];
    const report = (j: Update): number => seen.push(j);
    await checks.runChecks(repo, { declared: declare("process.exit(3)"), report });
    assert.equal(seen.at(-1)?.status, "failed");

    seen.length = 0;
    const gone = checks.newChecks({
      commands: new Map([
        ["lint", { argv: ["no-such-program-luxebots"], timeoutS: 5, newOnly: false }],
      ]),
    });
    await checks.runChecks(repo, { declared: gone, report });
    assert.equal(seen.at(-1)?.status, "failed");
    assert.match(seen.at(-1)?.view?.stage ?? "", /could not run: .*no-such-program-luxebots/);

    seen.length = 0;
    const stop = new AbortController();
    const stopped = checks.runChecks(repo, {
      declared: declare("setInterval(() => {}, 1000)"),
      signal: stop.signal,
      report,
    });
    await eventually("the job reports", () => seen.length > 0);
    stop.abort();
    await assert.rejects(stopped, { name: "AbortError" });
    assert.equal(seen.at(-1)?.status, "cancelled");
  }
  {
    const repo = temporaryFolder();
    execFileSync("git", ["init", "-q"], { cwd: repo });
    const seen: Update[] = [];
    const report = (j: Update): number => seen.push(j);
    await checks.runChecks(repo, { declared: declare("console.log('ok')"), report });
    seen.length = 0;
    await checks.runChecks(repo, { declared: declare("console.log('ok')"), report });
    assert.deepEqual(
      seen.map((j) => [j.status, j.view?.stage]),
      [["done", "not run again"]],
    );
    assert.deepEqual(
      seen.map((j) => j.view),
      [{ stage: "not run again" }],
      "a reused check shows no reader stats",
    );
  }
});

test("test_a_job_is_live_the_list_keeps_running_ones_and_those_done_within_a_minute_and_the_route_lists_them", async () => {
  {
    assert.ok(LIVE.includes("job"));
    const log = new UiLog();
    const channels = new Channels(log);
    const queue = channels.subscribe();
    channels.job("web:1", {
      job: "j1",
      kind: "check",
      label: "tests",
      status: "running",
      started: 5,
    });
    assert.deepEqual(log.load("web:1"), []);
    const msg = await queue.get();
    assert.deepEqual(msg, {
      type: "job",
      channel: "web:1",
      job: "j1",
      kind: "check",
      label: "tests",
      status: "running",
      started: 5,
    });
    assert.equal(new ChatTranscriber([], { chat: "web:1" }).textOf(msg), null);
  }
  {
    const channels = new Channels();
    const now = unixNow();
    const job = (id: string, status: JobMsg["status"], ended?: number): void =>
      channels.job("web:1", {
        job: id,
        kind: "check",
        label: id,
        status,
        started: now - 500,
        ...(ended === undefined ? {} : { ended }),
      });
    job("running", "running");
    job("fresh", "done", now - 10);
    job("old", "failed", now - 61);
    job("changed", "running");
    job("changed", "done", now);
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
  }
  {
    const dir = temporaryFolder();
    const { app, project, repo } = personalApp(dir, new FakeBrain(), { auth: new FakeAuth() });
    const server = await startServer(app);
    const jobs = async (): Promise<JobsBody["jobs"]> =>
      ((await (await fetch(`${server.url}/api/jobs`)).json()) as JobsBody).jobs;
    try {
      assert.deepEqual(await jobs(), []);
      const ran = project.orch.runChecks(repo, declare(SLOW), {
        report: (update: Update): void => project.channels.job("web:1", update),
      });
      await eventually("the job is listed", async () => (await jobs()).length > 0);
      const [running] = await jobs();
      assert.deepEqual(
        [running.type, running.channel, running.status],
        ["job", "web:1", "running"],
      );
      await ran;
      const [done] = await jobs();
      assert.deepEqual([done.job, done.status], [running.job, "done"], "still listed for a minute");
    } finally {
      await server.close();
    }
  }
});

class Developer extends FakeBrain {
  readonly repo: string;

  constructor(repo: string) {
    super();
    this.repo = repo;
  }

  override async run(request: BrainRequest): Promise<BrainResult> {
    if (!request.claudeCode) {
      const route = {
        department: "it-department",
        model: "sonnet",
        effort: "low",
        flow: "none",
        feature_id: "",
        approved: false,
        reason: "",
      };
      return newBrainResult({ sessionId: "s-r", text: "", structured: route });
    }
    writeFileSync(path.join(this.repo, "changed.txt"), "x");
    await request.hooks.beforeStop?.({ wroteFile: true });
    return newBrainResult({ sessionId: "s-dev", text: "done" });
  }
}

function toml(repo: string, code: string): void {
  mkdirSync(path.join(repo, ".luxebots"), { recursive: true });
  const argv = JSON.stringify([NODE, "-e", code]);
  writeFileSync(
    path.join(repo, CHECKS_FILE),
    `auto_approve_change = true\n[checks.tests]\nrun = ${argv}\n`,
  );
}

test("test_the_checks_of_the_developer_and_of_a_features_change_gate_report_to_their_chat_and_feature", async () => {
  {
    const repo = temporaryFolder();
    toml(repo, "console.log('ok')");
    const brain = new Developer(repo);
    const human = new Jobs();
    const sessions = new InMemorySessionStore();
    const orch = new Orchestrator(
      new EventStore(),
      brain,
      sessions,
      human,
      null,
      lobbyDependencies(),
    );
    const lobby = newLobby(orch, brain, sessions, human, {
      ...lobbyDependencies(),
      cwd: repo,
    });
    await lobby.say("fix it", { chat: "web:1" }).promise;
    await orch.waitIdle();
    assert.ok(human.jobs.length >= 2 && human.jobs.every(([fid]) => fid === "web:1"));
    assert.deepEqual([human.jobs[0][1].status, human.jobs.at(-1)?.[1].status], ["running", "done"]);
  }
  {
    const repo = temporaryFolder();
    toml(repo, "console.log('2 passed')");
    const res = (sessionId: string, structured: unknown): BrainResult =>
      newBrainResult({ sessionId, text: "", structured, costUsd: 0.1 });
    const task = {
      id: "api",
      role: "software-engineer",
      instruction: "api",
      dependsOn: [],
      files: ["api.py"],
    };
    const pass = { findings: [], unverified: [], summary: "correct", verified: [] };
    const brain = new FakeBrain(
      res("s-ba", {
        title: "Export",
        userStories: ["s"],
        acceptanceCriteria: [{ text: "ac1", verify: "read" }],
        questions: [],
      }),
      res("s-plan", { tasks: [task] }),
      res("s-se", { status: "changed", summary: "done" }),
      res("s-qa", pass),
      res("s-sec", pass),
    );
    const human = new Jobs();
    const orch = new Orchestrator(
      new EventStore(),
      brain,
      new InMemorySessionStore(),
      human,
      repo,
      lobbyDependencies(),
    );
    await orch.handle(newEvent("F7", EventKind.REQUESTED, { request: "export", bypass: true }));
    await orch.waitIdle();
    assert.ok(human.jobs.length >= 2 && human.jobs.every(([fid]) => fid === "F7"));
    assert.equal(human.jobs.at(-1)?.[1].status, "done");
  }
});
