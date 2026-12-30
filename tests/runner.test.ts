import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Roster } from "../src/agents/roster.ts";
import { type Brain, FakeBrain } from "../src/brains/brain.ts";
import { Meter, Metered } from "../src/brains/meter.ts";
import { InMemorySessionStore } from "../src/brains/sessions.ts";
import {
  type BrainRequest,
  type BrainResult,
  newBrainResult,
  newTraceEvent,
  planFromDict,
  Role,
  type TraceListener,
} from "../src/core/domain.ts";
import { CHECKS_FILE } from "../src/core/flow.ts";
import { Settings } from "../src/core/settings.ts";
import { Memory } from "../src/memory/index.ts";
import { Conductor } from "../src/orchestrator/conductor.ts";
import { AgentRunner, type RunnerDeps } from "../src/orchestrator/runner.ts";
import { By, EventKind, Feature, newLimits, RunAgent } from "../src/orchestrator/state.ts";
import { Links } from "../src/orchestrator/store.ts";
import { Slots } from "../src/std/aio.ts";
import { noWait, tmpDir } from "./support/helpers.ts";

const SPEC = {
  title: "T",
  userStories: ["s"],
  acceptanceCriteria: [{ text: "ac1", verify: "read" }],
  questions: [],
};
const CHANGE = { status: "changed", summary: "done" };

const result = (structured: unknown, costUsd = 0.1): BrainResult =>
  newBrainResult({ sessionId: "s", text: "", structured, costUsd });

/** A runner over a feature built by hand: no event log, no orchestrator, nothing replayed. */
function runnerOn(brain: Brain, feature = new Feature("F"), deps: Partial<RunnerDeps> = {}) {
  const tmp = tmpDir();
  const notes: string[] = [];
  const slept: number[] = [];
  const runner = new AgentRunner({
    brain,
    sessions: new InMemorySessionStore(),
    roster: new Roster(path.join(tmp, "agents")),
    settings: new Settings(path.join(tmp, "settings.json")),
    memory: null,
    links: new Links(),
    repos: { [Role.BUSINESS_ANALYST]: tmp, [Role.SOFTWARE_ENGINEER]: tmp },
    conductor: new Conductor(),
    limits: newLimits(),
    shots: null,
    remote: false,
    notify: async (_fid, text) => void notes.push(text),
    feature: () => feature,
    onTrace: null,
    sleep: (ms, signal) => {
      slept.push(ms);
      return noWait(ms, signal);
    },
    ...deps,
  });
  return { runner, notes, slept, signal: new AbortController().signal, repo: tmp };
}

/** Fails its first run the way a provider does, then answers. */
class Flaky extends FakeBrain {
  private failed = false;

  override async run(
    request: BrainRequest,
    trace?: TraceListener,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    if (!this.failed) {
      this.failed = true;
      this.requests.push(request);
      return newBrainResult({ sessionId: "s", text: "", isError: true, error: "overloaded" });
    }
    return super.run(request, trace, signal);
  }
}

test("test_a_run_gives_back_its_event_and_a_failing_one_is_retried_after_each_back_off_the_limits_give_and_then_fails", async () => {
  {
    const brain = new FakeBrain(result(SPEC, 0.25));
    const { runner, signal, notes } = runnerOn(brain);
    const event = await runner.run(
      "F",
      new RunAgent(Role.BUSINESS_ANALYST, "write the spec"),
      signal,
    );
    assert.equal(event.kind, EventKind.AGENT_FINISHED);
    assert.equal(event.featureId, "F");
    assert.deepEqual(
      [event.payload.role, event.payload.taskId, event.payload.output, event.payload.costUsd],
      [Role.BUSINESS_ANALYST, null, SPEC, 0.25],
    );
    const run = event.payload.run as { resumed: boolean; model: string; tools: string[] };
    assert.deepEqual([run.resumed, run.tools], [false, ["Read", "Glob", "Grep"]]);
    assert.ok(brain.requests[0].instruction.startsWith("write the spec"));
    assert.deepEqual(notes, []);
  }
  {
    const brain = new FakeBrain(); // nothing scripted: every attempt fails
    const { runner, signal, notes, slept } = runnerOn(brain);
    const event = await runner.run("F", new RunAgent(Role.BUSINESS_ANALYST, "go"), signal);
    assert.deepEqual(slept, [5000, 20000, 60000]);
    assert.equal(notes.length, 3);
    assert.match(
      notes[0],
      /^business-analyst failed \(FakeBrain: no scripted result left\); retry 1\/3 in 5s$/,
    );
    assert.ok(notes[2].endsWith("retry 3/3 in 60s"));
    assert.equal(event.kind, EventKind.AGENT_FAILED);
    assert.deepEqual(Object.keys(event.payload), ["role", "taskId", "reason", "costUsd"]);
    assert.equal(event.payload.role, Role.BUSINESS_ANALYST);
    assert.equal(brain.requests.length, 4);
  }
  {
    const brain = new Flaky(result(CHANGE));
    const { runner, signal, notes, slept } = runnerOn(brain);
    const event = await runner.run(
      "F",
      new RunAgent(Role.SOFTWARE_ENGINEER, "add x", "api"),
      signal,
    );
    assert.equal(event.kind, EventKind.AGENT_FINISHED);
    assert.deepEqual(slept, [5000]);
    assert.match(notes[0], /software-engineer failed \(.*overloaded\); retry 1\/3 in 5s/);
    const [first, second] = brain.requests;
    assert.ok(!first.instruction.includes("ended early"));
    assert.equal(second.instruction.split("ended early").length - 1, 1);
    assert.equal(event.payload.taskId, "api");
  }
  {
    const limits = newLimits({ retryBackoffS: [0.5] });
    const { runner, signal, slept, notes } = runnerOn(new FakeBrain(), new Feature("F"), {
      limits,
    });
    const event = await runner.run("F", new RunAgent(Role.BUSINESS_ANALYST, "go"), signal);
    assert.deepEqual(slept, [500]);
    assert.ok(notes[0].endsWith("retry 1/1 in 0.5s"));
    assert.equal(event.kind, EventKind.AGENT_FAILED);
  }
  // an attempt that failed is paid for: its cost goes into the run's event, whether that one ends well or not
  const failing = (costUsd: number) => ({ ...result(SPEC, costUsd), isError: true, error: "x" });
  const limits = newLimits({ retryBackoffS: [0] });
  for (const [last, kind] of [
    [result(SPEC, 0.25), EventKind.AGENT_FINISHED],
    [failing(0.25), EventKind.AGENT_FAILED],
  ] as const) {
    const brain = new FakeBrain(failing(0.5), last);
    const { runner, signal } = runnerOn(brain, new Feature("F"), { limits });
    const event = await runner.run("F", new RunAgent(Role.BUSINESS_ANALYST, "go"), signal);
    assert.equal(event.kind, kind);
    assert.equal(event.payload.costUsd, 0.75, kind);
  }

  // a plan that cannot be used says why to the next attempt, once: the last failure only
  const plan = { tasks: [{ id: "a", role: Role.UI_ENGINEER, instruction: "x" }] };
  const cycle = { tasks: [{ ...plan.tasks[0], dependsOn: ["a"] }] };
  const lead = new FakeBrain(result({ tasks: [] }), result(cycle), result(plan));
  const planning = runnerOn(lead);
  const planned = await planning.runner.run(
    "F",
    new RunAgent(Role.TECH_LEAD, "plan it"),
    planning.signal,
  );
  assert.equal(planned.kind, EventKind.AGENT_FINISHED);
  assert.deepEqual(
    lead.requests.map((r) => /\(Your last attempt failed: (.*)\)/.exec(r.instruction)?.[1] ?? ""),
    [
      "",
      "tech-lead: invalid plan: a plan needs at least one task",
      "tech-lead: invalid plan: dependency cycle",
    ],
  );
  assert.ok(lead.requests.every((r) => r.instruction.startsWith("plan it")));

  // a task runs on the model its plan gives it, else on the feature's; the owner's own pick for the role wins
  const tasks = [
    { id: "a", role: Role.UI_ENGINEER, instruction: "x", model: "haiku" },
    { id: "b", role: Role.UI_ENGINEER, instruction: "y" },
  ];
  const both = new FakeBrain(result(CHANGE), result(CHANGE), result(CHANGE));
  const settings = new Settings(path.join(tmpDir(), "settings.json"));
  const picked = runnerOn(
    both,
    new Feature("F", { plan: planFromDict({ tasks }), model: "claude-opus-5-5" }),
    { settings },
  );
  const start = (id: string) =>
    picked.runner.run("F", new RunAgent(Role.UI_ENGINEER, "go", id), picked.signal);
  await start("a");
  await start("b");
  settings.set(Role.UI_ENGINEER, "sonnet");
  await start("a");
  assert.deepEqual(
    both.requests.map((r) => r.model),
    ["haiku", "claude-opus-5-5", "sonnet"],
  );

  // two tasks of one role at once: a conversation each, which a rework of either goes on in
  const lanes = new Map([
    ["a", 1],
    ["b", 2],
  ]);
  const said = (sessionId: string) => ({ ...result(CHANGE), sessionId: sessionId });
  const pair = new FakeBrain(said("s1"), said("s2"), said("s3"), said("s4"));
  const team = runnerOn(pair, new Feature("F", { plan: planFromDict({ tasks }), lanes }));
  const work = (id: string) =>
    team.runner.run("F", new RunAgent(Role.UI_ENGINEER, "go", id), team.signal);
  await Promise.all([work("a"), work("b")]);
  await work("b");
  await work("a");
  assert.deepEqual(
    pair.requests.map((r) => r.sessionId),
    [null, null, "s2", "s1"],
  );

  // an attempt that takes the feature over its cost limit is the last one
  const costly = new FakeBrain(failing(3), failing(3), failing(3));
  const near = runnerOn(costly, new Feature("F", { costUsd: 5, budget: 10 }));
  const stopped = await near.runner.run("F", new RunAgent(Role.TECH_LEAD, "go"), near.signal);
  assert.equal(stopped.kind, EventKind.AGENT_FAILED);
  assert.deepEqual([costly.requests.length, stopped.payload.costUsd], [2, 6]);
});

test("test_the_quota_wait_sleeps_until_the_window_resets_for_every_project_and_a_journal_that_fails_does_not_fail_the_run", async () => {
  {
    const resetsAt = Date.now() / 1000 + 120;
    class QuotaHit extends FakeBrain {
      override async run(
        request: BrainRequest,
        trace?: TraceListener,
        signal?: AbortSignal,
      ): Promise<BrainResult> {
        while (other.notes.length === 0) await new Promise(setImmediate); // until the other is in line
        const input = { status: "rejected" as const, type: "five_hour", resetsAt: resetsAt };
        trace?.(newTraceEvent({ kind: "rate_limit", text: "", input }));
        return super.run(request, trace, signal);
      }
    }
    // Two projects of one process: one meter, and one place to work in.
    const meter = new Meter();
    const slots = new Slots(() => 1);
    const brain = new QuotaHit(result(SPEC), result(SPEC));
    const one = runnerOn(new Metered(brain, meter), new Feature("F"), { meter, slots });
    const other = runnerOn(new Metered(brain, meter), new Feature("F"), { meter, slots });
    assert.equal(meter.quota(), null);
    const first = one.runner.run("F", new RunAgent(Role.BUSINESS_ANALYST, "one"), one.signal);
    const queued = other.runner.run("F", new RunAgent(Role.BUSINESS_ANALYST, "two"), other.signal);
    await first;
    assert.equal(meter.quota()?.status, "rejected");
    assert.deepEqual(one.slept, []); // the first run did not wait
    await queued; // it stood in line while the quota was hit, and does not burn a run on it
    assert.equal(other.slept.length, 1);
    assert.ok(other.slept[0] > 110_000 && other.slept[0] <= 120_000, String(other.slept[0]));
    assert.match(other.notes[0], /waits its turn/);
    assert.equal(other.notes[1], "rate limit hit (five_hour); waiting 2 min");
    assert.equal(brain.requests.length, 2);
  }
  {
    // The day's budget: a feature waits, said once, until the next day or a raised budget. One that
    // ran out just as the run started is no failed attempt.
    let most = 0.05;
    let looks = 0;
    const meter = new Meter({ daily: () => most });
    const brain = new FakeBrain(result(SPEC), result(SPEC), result(SPEC));
    const metered = new Metered(brain, meter);
    const { runner, signal, notes } = runnerOn(metered, new Feature("F"), {
      meter,
      sleep: async () => {
        looks += 1;
        if (looks === 3) most = 0.15;
      },
    });
    const go = () => runner.run("F", new RunAgent(Role.BUSINESS_ANALYST, "go"), signal);
    await go();
    assert.deepEqual(notes, []);
    assert.equal((await go()).kind, EventKind.AGENT_FINISHED);
    assert.deepEqual([looks, brain.requests.length], [3, 2]);
    assert.deepEqual(notes, [
      "today's budget is used ($0.10 of $0.05): waits until tomorrow, or until /settings daily is raised",
    ]);
    most = 0.25;
    const over = meter.over.bind(meter);
    let asked = 0;
    // the wait and the slot find room, the brain itself does not
    meter.over = () => (++asked === 3 ? "used" : over());
    assert.equal((await go()).kind, EventKind.AGENT_FINISHED);
    assert.deepEqual([notes.length, brain.requests.length], [1, 3]);
  }
  {
    const by: string[] = [];
    const journal = {
      sync: (who: string) => {
        by.push(who);
        if (by.length === 2) throw new Error("disk full");
      },
    };
    const { runner, signal, notes } = runnerOn(new FakeBrain(result(SPEC)), new Feature("F"), {
      journal,
    });
    const go = () => runner.run("F", new RunAgent(Role.BUSINESS_ANALYST, "go"), signal);
    assert.equal((await go()).kind, EventKind.AGENT_FINISHED);
    assert.deepEqual(by, ["business-analyst · feature F"]);
    assert.deepEqual(notes, []);
    // nothing scripted any more: the run fails (after its retries), is journaled, and the journal's own failure is only said
    const failed = await go();
    assert.equal(failed.kind, EventKind.AGENT_FAILED);
    assert.equal(by.length, 2);
    assert.equal(notes.at(-1), "notes journal: disk full");
  }
});

/** Writes a file before it answers, as a coder's Write call shows in the trace. */
class Writing extends FakeBrain {
  file = "";

  override async run(
    request: BrainRequest,
    trace?: TraceListener,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    const input = { file_path: this.file };
    trace?.(newTraceEvent({ kind: "tool_use", text: "", tool: "Write", call: "c1", input }));
    return super.run(request, trace, signal);
  }
}

test("test_a_change_that_edits_the_checks_file_keeps_its_gate_and_a_said_fact_may_quote_only_what_a_human_wrote", async () => {
  // The repo's own file, and the same path written with backslashes.
  for (const file of [CHECKS_FILE, CHECKS_FILE.replaceAll("/", "\\")]) {
    const brain = new Writing(result(CHANGE));
    brain.file = file;
    const { runner, signal, repo } = runnerOn(brain);
    mkdirSync(path.join(repo, ".luxebots"), { recursive: true });
    const argv = JSON.stringify([process.execPath.replaceAll("\\", "/"), "-e", "0"]);
    const declared = `auto_approve_change = true\n[checks.tests]\nrun = ${argv}\n`;
    writeFileSync(path.join(repo, CHECKS_FILE), declared, "utf-8");
    const action = new RunAgent(Role.SOFTWARE_ENGINEER, "edit", "api");
    const event = await runner.run("F", action, signal);
    const out = event.payload.output as { checks: { name: string; ok: boolean | null }[] };
    assert.deepEqual(
      out.checks.map((c) => [c.name, c.ok]),
      [["checks", null]],
      file,
    );
    assert.equal(event.payload.auto, false, file);
  }
  {
    const feature = new Feature("F", {
      request: "Please add Dark  Mode",
      decisions: [
        { gate: "spec", taskId: null, approved: false, reason: "Use Postgres", by: By.HUMAN },
        { gate: "change", taskId: "a", approved: true, reason: "checks passed", by: By.CHECKS },
        { gate: "plan", taskId: null, approved: true, reason: "", by: By.HUMAN },
      ],
    });
    const brain = new FakeBrain(result(SPEC));
    const memory = new Memory(path.join(tmpDir(), "memory.db"), null);
    const { runner, signal } = runnerOn(brain, feature, { memory });
    await runner.run("F", new RunAgent(Role.BUSINESS_ANALYST, "go"), signal);
    const remember = brain.requests[0].functions.find((f) => f.name === "remember");
    assert.ok(remember);
    const said = (quote: string) =>
      remember.handler({ text: "t", kind: "decision", about: ["notes.md"], source: "said", quote });
    assert.match(await said("add dark mode"), /^remembered #/); // the request, case and spacing aside
    assert.match(await said("use  POSTGRES"), /^remembered #/); // a human's reason at a gate
    // what a gate that passed on its own said is not the human's
    assert.match(await said("checks passed"), /not in what the human wrote here/);
  }
});
