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
  parsePlan,
  Role,
  type TraceListener,
} from "../src/core/domain.ts";
import { CHECKS_FILE } from "../src/core/flow.ts";
import { Settings } from "../src/core/settings.ts";
import { Memory } from "../src/memory/index.ts";
import { Conductor } from "../src/orchestrator/conductor.ts";
import { AgentRunner, type AgentRunnerDependencies } from "../src/orchestrator/runner.ts";
import {
  DecisionSource,
  EventKind,
  Feature,
  newLimits,
  RunAgent,
} from "../src/orchestrator/state.ts";
import { FeatureChats } from "../src/orchestrator/store.ts";
import { NEVER_REFUSED } from "../src/repo/checks.ts";
import { Slots } from "../src/std/aio.ts";
import { eventually, noWait, temporaryFolder } from "./support/helpers.ts";
import { result, SPEC } from "./support/scripts.ts";

const CHANGE = { status: "changed", summary: "done" };

const pricedResult = (structured: unknown, costUsd = 0.1): BrainResult => ({
  ...result("s", "", structured),
  costUsd,
});

interface RunnerUnderTest {
  runner: AgentRunner;
  notes: string[];
  slept: number[];
  signal: AbortSignal;
  repo: string;
}

function runnerOn(
  brain: Brain,
  feature: Feature = new Feature("F"),
  dependencies: Partial<AgentRunnerDependencies> = {},
): RunnerUnderTest {
  const tmp = temporaryFolder();
  const notes: string[] = [];
  const slept: number[] = [];
  const runner = new AgentRunner({
    refusal: NEVER_REFUSED,
    brain,
    sessions: new InMemorySessionStore(),
    roster: new Roster(path.join(tmp, "agents")),
    settings: new Settings(path.join(tmp, "settings.json")),
    memory: null,
    links: new FeatureChats(),
    repo: tmp,
    conductor: new Conductor(),
    limits: newLimits(),
    shots: null,
    isCompanyServer: false,
    notify: async (_featureId: string, text: string): Promise<void> => void notes.push(text),
    feature: (): Feature => feature,
    onTrace: null,
    sleep: (durationMs: number, signal?: AbortSignal): Promise<void> => {
      slept.push(durationMs);
      return noWait(durationMs, signal);
    },
    ...dependencies,
  });
  return { runner, notes, slept, signal: new AbortController().signal, repo: tmp };
}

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
    const brain = new FakeBrain(pricedResult(SPEC, 0.25));
    const { runner, signal, notes } = runnerOn(brain);
    const event = await runner.run(
      "F",
      new RunAgent({ role: Role.BUSINESS_ANALYST, instruction: "write the spec" }),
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
    const brain = new FakeBrain();
    const { runner, signal, notes, slept } = runnerOn(brain);
    const event = await runner.run(
      "F",
      new RunAgent({ role: Role.BUSINESS_ANALYST, instruction: "go" }),
      signal,
    );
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
    const brain = new Flaky(pricedResult(CHANGE));
    const { runner, signal, notes, slept } = runnerOn(brain);
    const event = await runner.run(
      "F",
      new RunAgent({ role: Role.SOFTWARE_ENGINEER, instruction: "add x", taskId: "api" }),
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
    const limits = newLimits({ retryDelaysS: [0.5] });
    const { runner, signal, slept, notes } = runnerOn(new FakeBrain(), new Feature("F"), {
      limits,
    });
    const event = await runner.run(
      "F",
      new RunAgent({ role: Role.BUSINESS_ANALYST, instruction: "go" }),
      signal,
    );
    assert.deepEqual(slept, [500]);
    assert.ok(notes[0].endsWith("retry 1/1 in 0.5s"));
    assert.equal(event.kind, EventKind.AGENT_FAILED);
  }
  const failing = (costUsd: number): BrainResult => ({
    ...pricedResult(SPEC, costUsd),
    isError: true,
    error: "x",
  });
  const limits = newLimits({ retryDelaysS: [0] });
  for (const [last, kind] of [
    [pricedResult(SPEC, 0.25), EventKind.AGENT_FINISHED],
    [failing(0.25), EventKind.AGENT_FAILED],
  ] as const) {
    const brain = new FakeBrain(failing(0.5), last);
    const { runner, signal } = runnerOn(brain, new Feature("F"), { limits });
    const event = await runner.run(
      "F",
      new RunAgent({ role: Role.BUSINESS_ANALYST, instruction: "go" }),
      signal,
    );
    assert.equal(event.kind, kind);
    assert.equal(event.payload.costUsd, 0.75, kind);
  }

  const plan = { tasks: [{ id: "a", role: Role.UI_ENGINEER, instruction: "x" }] };
  const cycle = { tasks: [{ ...plan.tasks[0], dependsOn: ["a"] }] };
  const lead = new FakeBrain(pricedResult({ tasks: [] }), pricedResult(cycle), pricedResult(plan));
  const planning = runnerOn(lead);
  const planned = await planning.runner.run(
    "F",
    new RunAgent({ role: Role.TECH_LEAD, instruction: "plan it" }),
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

  const tasks = [
    { id: "a", role: Role.UI_ENGINEER, instruction: "x", model: "haiku" },
    { id: "b", role: Role.UI_ENGINEER, instruction: "y" },
  ];
  const both = new FakeBrain(pricedResult(CHANGE), pricedResult(CHANGE), pricedResult(CHANGE));
  const settings = new Settings(path.join(temporaryFolder(), "settings.json"));
  const picked = runnerOn(
    both,
    new Feature("F", { plan: parsePlan({ tasks }), model: "claude-opus-5-5" }),
    { settings },
  );
  const start = (id: string): Promise<unknown> =>
    picked.runner.run(
      "F",
      new RunAgent({ role: Role.UI_ENGINEER, instruction: "go", taskId: id }),
      picked.signal,
    );
  await start("a");
  await start("b");
  settings.setRoleModel(Role.UI_ENGINEER, { model: "sonnet" });
  await start("a");
  assert.deepEqual(
    both.requests.map((r) => r.model),
    ["haiku", "claude-opus-5-5", "sonnet"],
  );

  const lanes = new Map([
    ["a", 1],
    ["b", 2],
  ]);
  const said = (sessionId: string): BrainResult => ({
    ...pricedResult(CHANGE),
    sessionId: sessionId,
  });
  const pair = new FakeBrain(said("s1"), said("s2"), said("s3"), said("s4"));
  const team = runnerOn(pair, new Feature("F", { plan: parsePlan({ tasks }), lanes }));
  const work = (id: string): Promise<unknown> =>
    team.runner.run(
      "F",
      new RunAgent({ role: Role.UI_ENGINEER, instruction: "go", taskId: id }),
      team.signal,
    );
  const laneA = work("a");
  await eventually("lane a has asked the model", () => pair.requests.length === 1);
  await Promise.all([laneA, work("b")]);
  await work("b");
  await work("a");
  assert.deepEqual(
    pair.requests.map((r) => r.session.sessionId),
    [null, null, "s2", "s1"],
  );

  const costly = new FakeBrain(failing(3), failing(3), failing(3));
  const near = runnerOn(costly, new Feature("F", { costUsd: 5, budget: 10 }));
  const stopped = await near.runner.run(
    "F",
    new RunAgent({ role: Role.TECH_LEAD, instruction: "go" }),
    near.signal,
  );
  assert.equal(stopped.kind, EventKind.AGENT_FAILED);
  assert.deepEqual([costly.requests.length, stopped.payload.costUsd], [2, 6]);
});

test("test_the_quota_wait_sleeps_until_the_window_resets_for_every_project_and_a_journal_that_fails_does_not_fail_the_run", async () => {
  {
    const resetsAt = Date.now() / 1000 + 120;
    const entered = Promise.withResolvers<void>();
    class QuotaHit extends FakeBrain {
      override async run(
        request: BrainRequest,
        trace?: TraceListener,
        signal?: AbortSignal,
      ): Promise<BrainResult> {
        entered.resolve();
        await eventually("the other agent has noted", () => other.notes.length > 0);
        const input = { status: "rejected" as const, type: "five_hour", resetsAt: resetsAt };
        trace?.(newTraceEvent({ kind: "rate_limit", text: "", input }));
        return super.run(request, trace, signal);
      }
    }
    const meter = new Meter();
    const slots = new Slots(() => 1);
    const brain = new QuotaHit(pricedResult(SPEC), pricedResult(SPEC));
    const one = runnerOn(new Metered(brain, meter), new Feature("F"), { meter, slots });
    const other = runnerOn(new Metered(brain, meter), new Feature("F"), { meter, slots });
    assert.equal(meter.quota(), null);
    const first = one.runner.run(
      "F",
      new RunAgent({ role: Role.BUSINESS_ANALYST, instruction: "one" }),
      one.signal,
    );
    await entered.promise;
    const queued = other.runner.run(
      "F",
      new RunAgent({ role: Role.BUSINESS_ANALYST, instruction: "two" }),
      other.signal,
    );
    await first;
    assert.equal(meter.quota()?.status, "rejected");
    assert.deepEqual(one.slept, []);
    await queued;
    assert.equal(other.slept.length, 1);
    assert.ok(other.slept[0] > 110_000 && other.slept[0] <= 120_000, String(other.slept[0]));
    assert.match(other.notes[0], /waits its turn/);
    assert.equal(other.notes[1], "rate limit hit (five_hour); waiting 2 min");
    assert.equal(brain.requests.length, 2);
  }
  {
    let most = 0.05;
    let looks = 0;
    const meter = new Meter({ daily: () => most });
    const brain = new FakeBrain(pricedResult(SPEC), pricedResult(SPEC), pricedResult(SPEC));
    const metered = new Metered(brain, meter);
    const { runner, signal, notes } = runnerOn(metered, new Feature("F"), {
      meter,
      sleep: async () => {
        looks += 1;
        if (looks === 3) most = 0.15;
      },
    });
    const runSpec = (): ReturnType<AgentRunner["run"]> =>
      runner.run("F", new RunAgent({ role: Role.BUSINESS_ANALYST, instruction: "go" }), signal);
    await runSpec();
    assert.deepEqual(notes, []);
    assert.equal((await runSpec()).kind, EventKind.AGENT_FINISHED);
    assert.deepEqual([looks, brain.requests.length], [3, 2]);
    assert.deepEqual(notes, [
      "today's budget is used ($0.10 of $0.05): waits until tomorrow, or until /settings daily is raised",
    ]);
    most = 0.25;
    const over = meter.budgetRefusal.bind(meter);
    let asked = 0;
    meter.budgetRefusal = (): string | null => (++asked === 3 ? "used" : over());
    assert.equal((await runSpec()).kind, EventKind.AGENT_FINISHED);
    assert.deepEqual([notes.length, brain.requests.length], [1, 3]);
  }
  {
    const syncedBy: string[] = [];
    const journal = {
      sync: (who: string) => {
        syncedBy.push(who);
        if (syncedBy.length === 2) throw new Error("disk full");
      },
    };
    const { runner, signal, notes } = runnerOn(
      new FakeBrain(pricedResult(SPEC)),
      new Feature("F"),
      {
        journal,
      },
    );
    const runSpec = (): ReturnType<AgentRunner["run"]> =>
      runner.run("F", new RunAgent({ role: Role.BUSINESS_ANALYST, instruction: "go" }), signal);
    assert.equal((await runSpec()).kind, EventKind.AGENT_FINISHED);
    assert.deepEqual(syncedBy, ["business-analyst · feature F"]);
    assert.deepEqual(notes, []);
    const failed = await runSpec();
    assert.equal(failed.kind, EventKind.AGENT_FAILED);
    assert.equal(syncedBy.length, 2);
    assert.equal(notes.at(-1), "notes journal: disk full");
  }
});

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
  for (const file of [CHECKS_FILE, CHECKS_FILE.replaceAll("/", "\\")]) {
    const brain = new Writing(pricedResult(CHANGE));
    brain.file = file;
    const { runner, signal, repo } = runnerOn(brain);
    mkdirSync(path.join(repo, ".luxebots"), { recursive: true });
    const argv = JSON.stringify([process.execPath.replaceAll("\\", "/"), "-e", "0"]);
    const declared = `auto_approve_change = true\n[checks.tests]\nrun = ${argv}\n`;
    writeFileSync(path.join(repo, CHECKS_FILE), declared, "utf-8");
    const action = new RunAgent({
      role: Role.SOFTWARE_ENGINEER,
      instruction: "edit",
      taskId: "api",
    });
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
        {
          gate: "spec",
          taskId: null,
          approved: false,
          reason: "Use Postgres",
          passedBy: DecisionSource.HUMAN,
        },
        {
          gate: "change",
          taskId: "a",
          approved: true,
          reason: "checks passed",
          passedBy: DecisionSource.CHECKS,
        },
        { gate: "plan", taskId: null, approved: true, reason: "", passedBy: DecisionSource.HUMAN },
      ],
    });
    const brain = new FakeBrain(pricedResult(SPEC));
    const memory = new Memory(path.join(temporaryFolder(), "memory.db"), null);
    const { runner, signal } = runnerOn(brain, feature, { memory });
    await runner.run("F", new RunAgent({ role: Role.BUSINESS_ANALYST, instruction: "go" }), signal);
    const remember = brain.requests[0].access.functions.find((f) => f.name === "remember");
    assert.ok(remember);
    const said = (quote: string): string | Promise<string> =>
      remember.handler({ text: "t", kind: "decision", about: ["notes.md"], source: "said", quote });
    assert.match(await said("add dark mode"), /^remembered #/);
    assert.match(await said("use  POSTGRES"), /^remembered #/);
    assert.match(await said("checks passed"), /not in what the human wrote here/);
  }
});
