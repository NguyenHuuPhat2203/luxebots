import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { AgentError } from "../src/agents/agents.ts";
import { DeveloperAgent } from "../src/agents/lobby_agents.ts";
import { FakeBrain } from "../src/brains/brain.ts";
import { Meter, Metered } from "../src/brains/meter.ts";
import { InMemorySessionStore } from "../src/brains/sessions.ts";
import { Context } from "../src/chat/context.ts";
import { FakeChatHumans } from "../src/chat/humans.ts";
import {
  type BrainRequest,
  type BrainResult,
  newAgentTask,
  newBrainResult,
  newTraceEvent,
  parsePlan,
  Role,
  type TraceListener,
} from "../src/core/domain.ts";
import { projectDir } from "../src/core/home.ts";
import { Settings } from "../src/core/settings.ts";
import { UiLog } from "../src/core/uilog.ts";
import { Orchestrator } from "../src/orchestrator/orchestrator.ts";
import {
  type Decision,
  type DecisionSource,
  EventKind,
  Feature,
  type FeatureEvent,
  type FinishedRun,
  Gate,
  inFlight,
  newEvent,
  newLimits,
  RunAgent,
  State,
} from "../src/orchestrator/state.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import { scorecard } from "../src/reports/stats.ts";
import { Latch, sleep } from "../src/std/aio.ts";
import { flowsOn, lobbyDependencies, noWait, temporaryFolder } from "./support/helpers.ts";

const SPEC = {
  title: "T",
  userStories: ["s"],
  acceptanceCriteria: [{ text: "ac1", verify: "read" }],
  questions: [],
};
const PLAN = {
  tasks: [
    { id: "api", role: "software-engineer", instruction: "api", dependsOn: [], files: ["api.py"] },
    { id: "model", role: "ai-engineer", instruction: "model", dependsOn: [], files: ["model.py"] },
    {
      id: "screen",
      role: "ui-engineer",
      instruction: "ui",
      dependsOn: ["api"],
      files: ["ui.tsx"],
    },
  ],
};
const CHANGE = { status: "changed", summary: "done" };
const PASS = { findings: [], unverified: [], summary: "correct", verified: [] };

function result(structured: unknown, init: Partial<BrainResult> = {}): BrainResult {
  return newBrainResult({ sessionId: "s", text: "", structured, ...init });
}

function finished(
  fid: string,
  role: Role,
  output: Record<string, unknown>,
  taskId: string | null = null,
  cost = 1.0,
): FeatureEvent {
  return newEvent(fid, EventKind.AGENT_FINISHED, { role, taskId, output, costUsd: cost });
}

function approved(fid: string, gate: Gate, taskId: string | null = null): FeatureEvent {
  return newEvent(fid, EventKind.APPROVED, { gate, taskId });
}

class QuotaHit extends FakeBrain {
  private hit = false;

  override async run(
    request: BrainRequest,
    trace?: TraceListener,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    if (!this.hit) {
      this.hit = true;
      const resetsAt = Date.now() / 1000 + 3600;
      const input = { status: "rejected" as const, type: "five_hour", resetsAt: resetsAt };
      trace?.(newTraceEvent({ kind: "rate_limit", text: "", input }));
    }
    return super.run(request, trace, signal);
  }
}

test("test_service_runs_agents_and_replays_from_store", async () => {
  const tmp = temporaryFolder();
  const brain = new QuotaHit(
    result(SPEC, { sessionId: "s-ba", costUsd: 0.1 }),
    result({ tasks: [PLAN.tasks[0]] }, { sessionId: "s-plan", costUsd: 0.1 }),
    result(CHANGE, { sessionId: "s-se", costUsd: 0.1 }),
    result(PASS, { sessionId: "s-qa", costUsd: 0.1 }),
    result(PASS, { sessionId: "s-sec", costUsd: 0.1 }),
  );
  const human = new FakeChatHumans();
  const store = new EventStore(path.join(tmp, "events.db"));
  const meter = new Meter();
  const orch = new Orchestrator(
    store,
    new Metered(brain, meter),
    new InMemorySessionStore(),
    human,
    tmp,
    { ...lobbyDependencies(), meter, sleep: noWait },
  );

  const req = { request: "r", bypass: true, model: "claude-opus-5-5", effort: "high" as const };
  await orch.handle(newEvent("F5", EventKind.REQUESTED, req));
  await orch.waitIdle();
  assert.ok(human.notices[0].text.startsWith("rate limit hit"));
  assert.deepEqual(human.asked, [{ featureId: "F5", gate: Gate.CHANGE, taskId: "api" }]);
  await orch.handle(approved("F5", Gate.CHANGE, "api"));
  await orch.waitIdle();

  const kinds = store.load("F5").map((e) => e.kind);
  assert.equal(kinds.filter((k) => k === EventKind.STAGING_READY).length, 1);
  assert.ok(kinds.indexOf(EventKind.STAGING_READY) > kinds.indexOf(EventKind.APPROVED));
  assert.equal(kinds.at(-1), EventKind.AGENT_FINISHED);
  assert.deepEqual(human.asked.at(-1), { featureId: "F5", gate: Gate.DONE, taskId: null });
  const replayed = orch.feature("F5");
  assert.ok(replayed.state === State.DONE_GATE && Math.abs(replayed.costUsd - 0.5) < 1e-9);
  assert.equal(brain.requests[2].cwd, tmp);
  assert.ok(brain.requests.every((r) => r.model === "claude-opus-5-5" && r.effort === "high"));
});

test("test_a_provider_error_is_retried_then_halts_and_work_cut_off_by_a_restart_is_started_again", async () => {
  {
    const brain = new FakeBrain(
      result(null, { sessionId: "s1", isError: true, error: "rate limited" }),
      result(SPEC, { sessionId: "s2", costUsd: 0.1 }),
      result(null, { sessionId: "s3", isError: true, error: "down" }),
      result(null, { sessionId: "s4", isError: true, error: "still down" }),
    );
    const human = new FakeChatHumans();
    const orch = new Orchestrator(
      new EventStore(),
      brain,
      new InMemorySessionStore(),
      human,
      null,
      { ...lobbyDependencies(), limits: newLimits({ retryDelaysS: [0.0] }) },
    );

    await orch.handle(newEvent("F6", EventKind.REQUESTED, { request: "r" }));
    await orch.waitIdle();
    assert.deepEqual(human.asked, [{ featureId: "F6", gate: Gate.SPEC, taskId: null }]);
    assert.ok(
      human.notices[0].text.startsWith(
        "business-analyst failed (business-analyst: rate limited); retry 1/1",
      ),
    );
    await orch.handle(approved("F6", Gate.SPEC));
    await orch.waitIdle();

    assert.equal(orch.feature("F6").state, State.HALTED);
    assert.equal(brain.requests.length, 4);
  }
  {
    const tmp = temporaryFolder();
    const events = [
      newEvent("F20", EventKind.REQUESTED, { request: "r", bypass: true }),
      finished("F20", Role.BUSINESS_ANALYST, SPEC),
      finished("F20", Role.TECH_LEAD, { tasks: PLAN.tasks.slice(0, 2) }),
      finished("F20", Role.SOFTWARE_ENGINEER, CHANGE, "api"),
    ];
    const left = (log: typeof events): ReturnType<typeof inFlight> =>
      inFlight(Feature.replay("F20", log));
    assert.deepEqual(left(events.slice(0, 1)), [
      new RunAgent({ role: Role.BUSINESS_ANALYST, instruction: "r" }),
    ]);
    assert.deepEqual(
      left(events).map((a) => (a as RunAgent).taskId),
      ["model"],
    );
    const failed = newEvent("F20", EventKind.AGENT_FAILED, { role: "ai-engineer", reason: "x" });
    assert.deepEqual(left([...events, failed]), []);

    const store = new EventStore(path.join(tmp, "events.db"));
    for (const event of events) store.append(event);
    store.append(newEvent("F21", EventKind.REQUESTED, { request: "r" }));
    store.append(finished("F21", Role.BUSINESS_ANALYST, SPEC));
    const brain = new FakeBrain(result(CHANGE, { sessionId: "s-ai", costUsd: 0.1 }));
    const human = new FakeChatHumans();
    const orch = new Orchestrator(
      store,
      brain,
      new InMemorySessionStore(),
      human,
      tmp,
      lobbyDependencies(),
    );

    assert.equal(await orch.resume(), 1);
    assert.equal(await orch.resume(), 0);
    await orch.waitIdle();
    assert.equal(await orch.resume(), 0);

    assert.equal(brain.requests.length, 1);
    const asked = brain.requests[0];
    assert.ok(asked.instruction.startsWith("model") && asked.instruction.includes("restarted"));
    assert.deepEqual(human.asked, [{ featureId: "F20", gate: Gate.CHANGE, taskId: "model" }]);
    assert.ok(
      human.notices.some(
        (n) => n.channel === "F20" && n.text === "picking up after a restart: ai-engineer",
      ),
    );
  }
});

function usage(read: number, write: number, held: number): FinishedRun["usage"] {
  return {
    input: 100,
    cacheRead: read,
    cacheWrite: write,
    cacheWrite1h: 0,
    output: 50,
    context: held,
  };
}

test("test_agent_runs_record_their_cache_use_and_a_first_turn_gets_the_repo_map", async () => {
  const tmp = temporaryFolder();
  writeFileSync(path.join(tmp, "app.py"), "x = 1\n", "utf-8");
  const used = usage(0, 900, 1000);
  const brain = new FakeBrain(
    ...[0, 1].map(() => result(SPEC, { sessionId: "s-ba", usage: used })),
  );
  const settings = flowsOn(new Settings(path.join(tmp, "settings.json")));
  settings.setCacheTtl("1h");
  const human = new FakeChatHumans();
  const store = new EventStore();
  const orch = new Orchestrator(store, brain, new InMemorySessionStore(), human, tmp, {
    ...lobbyDependencies(),
    settings,
  });

  await orch.handle(newEvent("F30", EventKind.REQUESTED, { request: "r" }));
  await orch.waitIdle();
  settings.setRoleModel("business-analyst", { model: "opus" });
  await orch.decide("F30", false, { reason: "shorter" });
  await orch.waitIdle();

  const [first, again] = brain.requests;
  assert.ok(
    first.instruction.includes("The repository's files") && first.instruction.includes("app.py"),
  );
  assert.ok(!again.instruction.includes("The repository's files"));
  assert.ok(first.session.cacheTtl === "1h" && again.session.cacheTtl === "1h");
  const feature = orch.feature("F30");
  assert.deepEqual(
    feature.runs.map((r) => r.resumed),
    [false, true],
  );
  assert.deepEqual(feature.runs[0].usage, used);
  assert.deepEqual(feature.runs[1].changed, ["model (sonnet → opus)"]);
  assert.ok(human.notices.some(({ text: t }) => t.includes("read again without the prompt cache")));
  assert.equal(orch.feature("F30"), feature);
  assert.ok(feature instanceof Feature);
  store.append(
    newEvent("F30", EventKind.AGENT_FAILED, { role: Role.AI_ENGINEER, reason: "elsewhere" }),
  );
  assert.equal(orch.feature("F30").state, State.HALTED);
});

test("test_a_feature_deleted_while_an_agent_works_stops_that_agent_and_starts_over_and_context_commands_keep_its_cost", async () => {
  {
    class Hanging extends FakeBrain {
      started = 0;
      stopped = 0;
      readonly began = Promise.withResolvers<void>();

      override async run(
        request: Parameters<FakeBrain["run"]>[0],
        trace?: Parameters<FakeBrain["run"]>[1],
        signal?: AbortSignal,
      ): Promise<BrainResult> {
        this.started++;
        if (this.started > 1) return super.run(request, trace);
        const hung = Promise.withResolvers<never>();
        signal?.addEventListener("abort", () => {
          this.stopped++;
          hung.reject(signal.reason);
        });
        this.began.resolve();
        return hung.promise;
      }
    }
    const brain = new Hanging(result(SPEC, { sessionId: "s-ba" }));
    const human = new FakeChatHumans();
    const orch = new Orchestrator(
      new EventStore(),
      brain,
      new InMemorySessionStore(),
      human,
      null,
      lobbyDependencies(),
    );

    const fid = await orch.startFeature("r");
    await brain.began.promise;
    assert.ok(orch.running(fid));
    assert.equal(await orch.startAnew(fid), true);
    await orch.waitIdle();

    assert.equal(brain.stopped, 1);
    assert.equal(brain.started, 2);
    assert.deepEqual(human.asked, [{ featureId: fid, gate: Gate.SPEC, taskId: null }]);
    assert.equal(orch.feature(fid).state, State.SPEC_GATE);
    assert.ok(!human.notices.some(({ text: t }) => t.includes("failed")));
  }
  {
    const tmp = temporaryFolder();
    const brain = new FakeBrain(
      newBrainResult({ sessionId: "s-ba", text: "", structured: SPEC, costUsd: 0.3 }),
      newBrainResult({ sessionId: "s-ba2", text: "compacted", costUsd: 0.01 }),
      newBrainResult({ sessionId: "s-ba3", text: "", structured: SPEC, costUsd: 0.2 }),
    );
    const human = new FakeChatHumans();
    const store = new EventStore(`${tmp}/e.db`);
    const sessions = new InMemorySessionStore();
    const log = new UiLog();
    const orch = new Orchestrator(store, brain, sessions, human, null, lobbyDependencies());
    const ctx = new Context({
      sessions,
      log,
      brain,
      human,
      background: orch.background,
      where: () => process.cwd(),
    });

    await orch.handle(newEvent("F8", EventKind.REQUESTED, { request: "r" }));
    await orch.waitIdle();
    log.append("F8", { type: "notify", text: "seen" });
    assert.ok(
      orch.feature("F8").costUsd === 0.3 && sessions.get("F8", Role.BUSINESS_ANALYST) === "s-ba",
    );

    assert.deepEqual(ctx.compact("F8"), [Role.BUSINESS_ANALYST]);
    await orch.waitIdle();
    assert.equal(brain.requests.at(-1)?.instruction, "/compact");
    assert.equal(brain.requests.at(-1)?.session.sessionId, "s-ba");
    assert.ok(
      sessions.get("F8", Role.BUSINESS_ANALYST) === "s-ba2" &&
        human.notices.at(-1)?.text.includes("compacted"),
    );

    assert.deepEqual(ctx.new("F8"), [Role.BUSINESS_ANALYST]);
    assert.ok(sessions.get("F8", Role.BUSINESS_ANALYST) === null && log.load("F8").length > 0);
    assert.equal(orch.feature("F8").costUsd, 0.3);

    ctx.clear("F8");
    assert.ok(log.load("F8").length === 0 && orch.feature("F8").costUsd === 0.3);

    assert.equal(await orch.startAnew("F8"), true);
    await orch.waitIdle();
    const feature = orch.feature("F8");
    assert.ok(
      feature.request === "r" && feature.costUsd === 0.2 && feature.state === State.SPEC_GATE,
    );
    assert.equal(await orch.startAnew("nope"), false);
  }
});

test("test_the_scorecard_counts_a_humans_first_answer_at_each_gate_and_tells_whether_an_hour_long_cache_would_pay", () => {
  {
    const decisionOf = (
      gate: Gate,
      ok: boolean,
      task: string | null = null,
      by: DecisionSource = "human",
      role?: Role,
    ): Decision => ({
      gate,
      taskId: task,
      approved: ok,
      reason: "",
      passedBy: by,
      ...(role && { role }),
    });
    const answers = [
      decisionOf("spec", false),
      decisionOf("spec", true),
      decisionOf("plan", true),
      decisionOf("change", true, "api", "human", Role.SOFTWARE_ENGINEER),
      decisionOf("change", true, "fix1-software-engineer", "checks"),
      decisionOf("bugs", true),
      decisionOf("done", true),
    ];
    const deployed = new Feature("a", {
      state: State.DEPLOYED,
      costUsd: 0.4,
      fixRound: 1,
      decisions: answers,
      approvedPlan: parsePlan(PLAN),
      checkFailed: ["tests", "tests"],
    });
    const planning = new Feature("b", {
      state: State.PLANNING,
      costUsd: 0.1,
      decisions: [decisionOf("spec", true)],
    });
    const wednesday = Math.trunc(new Date(2026, 10, 4, 12, 0, 0).getTime() / 1000);
    const later = wednesday + 7 * 86400;
    const text = scorecard(
      [deployed, planning],
      new Map([
        ["a", { firstAt: wednesday, lastAt: wednesday + 1800 }],
        ["b", { firstAt: later, lastAt: later }],
      ]),
    );
    for (const line of [
      "stats: 2 features: 1 deployed, 0 halted, 1 open · $0.50",
      "- spec · business-analyst: 1/2 (50%)",
      "- change · software-engineer: 1/1 (100%)",
      "Gates that passed without a human: 1 by checks",
      "Cost per approved change: $0.25 (2 approved, 0 sent back)",
      "A deployed feature: $0.40, 1.0 fix rounds, 30 min from request to deploy (median)",
      "Checks that failed on a coder's change: tests 2x",
      "- 2026-11-02: 1 started, 1 deployed, 80% signed first time, $0.40 each",
      "- 2026-11-09: 1 started, 0 deployed, 100% signed first time, $0.10 each",
    ]) {
      assert.ok(text.includes(line), line);
    }
  }
  {
    const run = (
      role: Role,
      start: number,
      at: number,
      resumed: boolean,
      use: FinishedRun["usage"],
    ): FinishedRun => ({
      role,
      taskId: null,
      start,
      at,
      resumed,
      usage: use,
      model: "m",
      tools: [],
      changed: [],
    });
    const resumedFeature = new Feature("a", { state: State.SPEC_GATE });
    resumedFeature.runs = [
      run("business-analyst", 0, 100, false, usage(0, 10_000, 10_000)),
      run("business-analyst", 1300, 1400, true, usage(30_000, 10_500, 11_000)),
    ];
    const text = scorecard([resumedFeature], new Map([["a", { firstAt: 0, lastAt: 1400 }]]));
    assert.ok(text.includes("Prompt cache (2 agent runs): 59% of their input was read from it"));
    assert.ok(
      text.includes("Resumed sessions: 1; 1 found their cache expired and wrote 10k tokens"),
    );
    assert.ok(
      text.includes("`/settings cache 1h` would have cost about 4k input-token equivalents"),
    );
    resumedFeature.runs = [
      run("business-analyst", 0, 100, false, usage(0, 10_000, 10_000)),
      run("business-analyst", 1300, 1400, true, usage(0, 10_000, 10_000)),
      run("business-analyst", 2700, 2800, true, usage(0, 10_000, 10_000)),
    ];
    assert.ok(
      scorecard([resumedFeature], new Map([["a", { firstAt: 0, lastAt: 2800 }]])).includes(
        "would have saved about 500 input-token",
      ),
    );
  }
});

test("test_a_run_is_stopped_once_it_shows_no_sign_of_work_or_runs_too_long", async () => {
  const tmp = temporaryFolder();

  class Slow extends FakeBrain {
    private readonly beats: number;
    private readonly hang: boolean;

    constructor(beats: number, hang = false) {
      super(newBrainResult({ sessionId: "s", text: "done" }));
      this.beats = beats;
      this.hang = hang;
    }

    override async run(
      request: BrainRequest,
      trace?: TraceListener,
      signal?: AbortSignal,
    ): Promise<BrainResult> {
      for (let i = 0; i < this.beats; i++) {
        await sleep(20, signal);
        trace?.(newTraceEvent({ kind: "delta", text: "x" }));
      }
      if (this.hang) await new Latch().wait(signal);
      return super.run(request, trace);
    }
  }

  async function run(brain: FakeBrain, idle: number, total: number): Promise<string> {
    const dev = new DeveloperAgent(brain, new InMemorySessionStore(), {
      skillsIn: tmp,
      idleSeconds: idle,
      maxRunSeconds: total,
    });
    return (await dev.run(newAgentTask({ channel: "web:1", instruction: "go", cwd: tmp }))).output;
  }

  assert.equal(await run(new Slow(15), 0.5, 5), "done");
  await assert.rejects(
    run(new Slow(2, true), 0.5, 5),
    (e) => e instanceof AgentError && /no sign of work for 0\.5 s: stopped/.test(e.message),
  );
  await assert.rejects(
    run(new Slow(1000), 0.5, 0.5),
    (e) => e instanceof AgentError && /still running after 0\.5 s: stopped/.test(e.message),
  );
});

test("test_a_repo_bot_whose_file_is_torn_stays_off_and_is_written_anew_when_turned_on", async () => {
  const repo = temporaryFolder();
  const file = path.join(projectDir(repo), "bot.json");
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, '{"on": tr', "utf-8");
  const orch = new Orchestrator(
    new EventStore(),
    new FakeBrain(),
    new InMemorySessionStore(),
    new FakeChatHumans(),
    repo,
    lobbyDependencies(),
  );
  assert.equal(orch.bot.isOn(), false);
  await orch.bot.setOn(true);
  assert.equal(JSON.parse(readFileSync(file, "utf-8")).on, true);
});
