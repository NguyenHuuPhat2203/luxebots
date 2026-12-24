import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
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
  planFromDict,
  Role,
  type Trace,
} from "../src/core/domain.ts";
import { Settings } from "../src/core/settings.ts";
import { UiLog } from "../src/core/uilog.ts";
import { Orchestrator } from "../src/orchestrator/service.ts";
import {
  type By,
  type Decision,
  EventKind,
  Feature,
  Gate,
  inFlight,
  newEvent,
  newLimits,
  type Run,
  RunAgent,
  State,
} from "../src/orchestrator/state.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import { scorecard } from "../src/reports/stats.ts";
import { Event, sleep } from "../src/std/aio.ts";
import { flowsOn, lobbyDeps, noWait, tmpDir } from "./support/helpers.ts";

const SPEC = {
  title: "T",
  user_stories: ["s"],
  acceptance_criteria: [{ text: "ac1", verify: "read" }],
  questions: [],
};
const PLAN = {
  tasks: [
    { id: "api", role: "software-engineer", instruction: "api", depends_on: [], files: ["api.py"] },
    { id: "model", role: "ai-engineer", instruction: "model", depends_on: [], files: ["model.py"] },
    {
      id: "screen",
      role: "ui-engineer",
      instruction: "ui",
      depends_on: ["api"],
      files: ["ui.tsx"],
    },
  ],
};
const CHANGE = { status: "changed", summary: "done" };
const PASS = { findings: [], unverified: [], summary: "correct", verified: [] };

function result(structured: unknown, init: Partial<BrainResult> = {}): BrainResult {
  return newBrainResult({ session_id: "s", text: "", structured, ...init });
}

function finished(
  fid: string,
  role: Role,
  output: Record<string, unknown>,
  task_id: string | null = null,
  cost = 1.0,
) {
  return newEvent(fid, EventKind.AGENT_FINISHED, { role, task_id, output, cost_usd: cost });
}

function approved(fid: string, gate: Gate, task_id: string | null = null) {
  return newEvent(fid, EventKind.APPROVED, { gate, task_id });
}

/** Reports a quota hit on its first run, as the Claude brain does when the SDK says so. */
class QuotaHit extends FakeBrain {
  private hit = false;

  override async run(
    request: BrainRequest,
    trace?: Trace,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    if (!this.hit) {
      this.hit = true;
      const resets_at = Date.now() / 1000 + 3600; // far enough that no load can pass it
      const input = { status: "rejected" as const, type: "five_hour", resets_at };
      trace?.(newTraceEvent({ kind: "rate_limit", text: "", input }));
    }
    return super.run(request, trace, signal);
  }
}

test("test_service_runs_agents_and_replays_from_store", async () => {
  // Bypass mode: BA → plan → one SE task; humans only approve the change.
  const tmp = tmpDir();
  const brain = new QuotaHit(
    result(SPEC, { session_id: "s-ba", cost_usd: 0.1 }),
    result({ tasks: [PLAN.tasks[0]] }, { session_id: "s-plan", cost_usd: 0.1 }),
    result(CHANGE, { session_id: "s-se", cost_usd: 0.1 }),
    result(PASS, { session_id: "s-qa", cost_usd: 0.1 }),
    result(PASS, { session_id: "s-sec", cost_usd: 0.1 }),
  );
  const human = new FakeChatHumans();
  const store = new EventStore(path.join(tmp, "events.db"));
  const meter = new Meter();
  const orch = new Orchestrator(
    store,
    new Metered(brain, meter),
    new InMemorySessionStore(),
    human,
    {
      [Role.SOFTWARE_ENGINEER]: tmp,
    },
    { ...lobbyDeps(), meter, sleep: noWait }, // the reset is an hour away: the wait is skipped, not slept
  );

  // Quota hit (the BA's run reports it): the plan waits for the reset instead of burning a retry.
  const req = { request: "r", bypass: true, model: "claude-opus-5-5", effort: "high" as const };
  await orch.handle(newEvent("F5", EventKind.REQUESTED, req));
  await orch.waitIdle();
  assert.ok(human.notices[0][1].startsWith("rate limit hit"));
  assert.deepEqual(human.asked, [["F5", Gate.CHANGE, "api"]]);
  await orch.handle(approved("F5", Gate.CHANGE, "api"));
  await orch.waitIdle();

  // staging comes up once the change is approved, and the reviews follow it
  const kinds = store.load("F5").map((e) => e.kind);
  assert.equal(kinds.filter((k) => k === EventKind.STAGING_READY).length, 1);
  assert.ok(kinds.indexOf(EventKind.STAGING_READY) > kinds.indexOf(EventKind.APPROVED));
  assert.equal(kinds.at(-1), EventKind.AGENT_FINISHED);
  assert.deepEqual(human.asked.at(-1), ["F5", Gate.DONE, null]);
  const replayed = orch.feature("F5");
  assert.ok(replayed.state === State.DONE_GATE && Math.abs(replayed.cost_usd - 0.5) < 1e-9);
  assert.equal(brain.requests[2].cwd, tmp);
  assert.ok(brain.requests.every((r) => r.model === "claude-opus-5-5" && r.effort === "high"));
});

test("test_a_provider_error_is_retried_then_halts_and_work_cut_off_by_a_restart_is_started_again", async () => {
  {
    const brain = new FakeBrain(
      result(null, { session_id: "s1", is_error: true, error: "rate limited" }),
      result(SPEC, { session_id: "s2", cost_usd: 0.1 }),
      result(null, { session_id: "s3", is_error: true, error: "down" }),
      result(null, { session_id: "s4", is_error: true, error: "still down" }),
    );
    const human = new FakeChatHumans();
    const orch = new Orchestrator(
      new EventStore(),
      brain,
      new InMemorySessionStore(),
      human,
      {},
      { ...lobbyDeps(), limits: newLimits({ retry_backoff_s: [0.0] }) },
    );

    await orch.handle(newEvent("F6", EventKind.REQUESTED, { request: "r" }));
    await orch.waitIdle();
    // BA: fail → retry → spec ok → gate 1.
    assert.deepEqual(human.asked, [["F6", Gate.SPEC, null]]);
    assert.ok(
      human.notices[0][1].startsWith(
        "business-analyst failed (business-analyst: rate limited); retry 1/1",
      ),
    );
    // Plan: fail, retry, fail → HALTED.
    await orch.handle(approved("F6", Gate.SPEC));
    await orch.waitIdle();

    assert.equal(orch.feature("F6").state, State.HALTED);
    assert.equal(brain.requests.length, 4);
  }
  {
    /**
     * The log shows what was started and never answered. Of two coders running together
     * only the one that was cut off runs again, and is told so; a feature waiting at a gate
     * or halted has nothing to pick up.
     */
    const tmp = tmpDir();
    const events = [
      newEvent("F20", EventKind.REQUESTED, { request: "r", bypass: true }),
      finished("F20", Role.BUSINESS_ANALYST, SPEC),
      finished("F20", Role.TECH_LEAD, { tasks: PLAN.tasks.slice(0, 2) }), // api + model start
      finished("F20", Role.SOFTWARE_ENGINEER, CHANGE, "api"), // model was still running
    ];
    const left = (log: typeof events) => inFlight(Feature.replay("F20", log));
    assert.deepEqual(left(events.slice(0, 1)), [new RunAgent(Role.BUSINESS_ANALYST, "r")]);
    assert.deepEqual(
      left(events).map((a) => (a as RunAgent).task_id),
      ["model"],
    );
    const failed = newEvent("F20", EventKind.AGENT_FAILED, { role: "ai-engineer", reason: "x" });
    assert.deepEqual(left([...events, failed]), []);

    const store = new EventStore(path.join(tmp, "events.db"));
    for (const e of events) store.append(e);
    store.append(newEvent("F21", EventKind.REQUESTED, { request: "r" }));
    store.append(finished("F21", Role.BUSINESS_ANALYST, SPEC)); // waits at its spec gate
    const brain = new FakeBrain(result(CHANGE, { session_id: "s-ai", cost_usd: 0.1 }));
    const human = new FakeChatHumans();
    const repos = Object.fromEntries(Object.values(Role).map((r) => [r, tmp]));
    const orch = new Orchestrator(
      store,
      brain,
      new InMemorySessionStore(),
      human,
      repos,
      lobbyDeps(),
    );

    assert.equal(await orch.resume(), 1);
    assert.equal(await orch.resume(), 0); // it is running again: not started twice
    await orch.waitIdle();
    assert.equal(await orch.resume(), 0); // and now waits at its gate

    assert.equal(brain.requests.length, 1);
    const asked = brain.requests[0];
    assert.ok(asked.instruction.startsWith("model") && asked.instruction.includes("restarted"));
    assert.deepEqual(human.asked, [["F20", Gate.CHANGE, "model"]]);
    assert.ok(
      human.notices.some(
        (n) => n[0] === "F20" && n[1] === "picking up after a restart: ai-engineer",
      ),
    );
  }
});

function usage(read: number, write: number, held: number) {
  return {
    input: 100,
    cache_read: read,
    cache_write: write,
    cache_write_1h: 0,
    output: 50,
    context: held,
  };
}

test("test_agent_runs_record_their_cache_use_and_a_first_turn_gets_the_repo_map", async () => {
  const tmp = tmpDir();
  writeFileSync(path.join(tmp, "app.py"), "x = 1\n", "utf-8");
  const used = usage(0, 900, 1000);
  const brain = new FakeBrain(
    ...[0, 1].map(() => result(SPEC, { session_id: "s-ba", usage: used })),
  );
  const settings = flowsOn(new Settings(path.join(tmp, "settings.json")));
  settings.setCacheTtl("1h");
  const human = new FakeChatHumans();
  const store = new EventStore();
  const orch = new Orchestrator(
    store,
    brain,
    new InMemorySessionStore(),
    human,
    Object.fromEntries(Object.values(Role).map((r) => [r, tmp])),
    { ...lobbyDeps(), settings },
  );

  await orch.handle(newEvent("F30", EventKind.REQUESTED, { request: "r" }));
  await orch.waitIdle();
  settings.set("business-analyst", "opus"); // the next run comes back on another model
  await orch.decide("F30", false, { reason: "shorter" });
  await orch.waitIdle();

  const [first, again] = brain.requests;
  assert.ok(
    first.instruction.includes("The repository's files") && first.instruction.includes("app.py"),
  );
  assert.ok(!again.instruction.includes("The repository's files")); // its session has seen them
  assert.ok(first.cache_ttl === "1h" && again.cache_ttl === "1h");
  const f = orch.feature("F30");
  assert.deepEqual(
    f.runs.map((r) => r.resumed),
    [false, true],
  );
  assert.deepEqual(f.runs[0].usage, used);
  assert.deepEqual(f.runs[1].changed, ["model (claude-sonnet-5-5 → claude-opus-5-5)"]);
  assert.ok(human.notices.some(([, t]) => t.includes("read again without the prompt cache")));
  // The state is kept between events, and a log written by someone else is still seen.
  assert.equal(orch.feature("F30"), f);
  assert.ok(f instanceof Feature);
  store.append(
    newEvent("F30", EventKind.AGENT_FAILED, { role: Role.AI_ENGINEER, reason: "elsewhere" }),
  );
  assert.equal(orch.feature("F30").state, State.HALTED);
});

test("test_a_feature_deleted_while_an_agent_works_stops_that_agent_and_starts_over_and_context_commands_keep_its_cost", async () => {
  {
    /** A brain that never answers until its run is aborted (FakeBrain ignores the signal). */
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
    const brain = new Hanging(result(SPEC, { session_id: "s-ba" }));
    const human = new FakeChatHumans();
    const orch = new Orchestrator(
      new EventStore(),
      brain,
      new InMemorySessionStore(),
      human,
      {},
      lobbyDeps(),
    );

    const fid = await orch.startFeature("r");
    await brain.began.promise;
    assert.ok(orch.running(fid));
    assert.equal(await orch.restart(fid), true);
    await orch.waitIdle();

    assert.equal(brain.stopped, 1); // the old run was stopped, not left to finish later
    assert.equal(brain.started, 2); // and the feature began again from its request
    assert.deepEqual(human.asked, [[fid, Gate.SPEC, null]]);
    assert.equal(orch.feature(fid).state, State.SPEC_GATE);
    assert.ok(!human.notices.some(([, t]) => t.includes("failed")));
  }
  {
    const tmp = tmpDir();
    const brain = new FakeBrain(
      newBrainResult({ session_id: "s-ba", text: "", structured: SPEC, cost_usd: 0.3 }),
      newBrainResult({ session_id: "s-ba2", text: "compacted", cost_usd: 0.01 }),
      newBrainResult({ session_id: "s-ba3", text: "", structured: SPEC, cost_usd: 0.2 }),
    );
    const human = new FakeChatHumans();
    const store = new EventStore(`${tmp}/e.db`);
    const sessions = new InMemorySessionStore();
    const log = new UiLog();
    const orch = new Orchestrator(store, brain, sessions, human, {}, lobbyDeps());
    const ctx = new Context(sessions, log, brain, human, orch.background);

    await orch.handle(newEvent("F8", EventKind.REQUESTED, { request: "r" }));
    await orch.waitIdle();
    log.append("F8", { type: "notify", text: "seen" });
    assert.ok(
      orch.feature("F8").cost_usd === 0.3 && sessions.get("F8", Role.BUSINESS_ANALYST) === "s-ba",
    );

    // compact: a "/compact" turn on the live session, session id refreshed, cost noted
    assert.deepEqual(ctx.compact("F8"), [Role.BUSINESS_ANALYST]);
    await orch.waitIdle();
    assert.equal(brain.requests.at(-1)?.instruction, "/compact");
    assert.equal(brain.requests.at(-1)?.session_id, "s-ba");
    assert.ok(
      sessions.get("F8", Role.BUSINESS_ANALYST) === "s-ba2" &&
        human.notices.at(-1)?.[1].includes("compacted"),
    );

    // new: sessions gone, history and cost stay
    assert.deepEqual(ctx.new("F8"), [Role.BUSINESS_ANALYST]);
    assert.ok(sessions.get("F8", Role.BUSINESS_ANALYST) === null && log.load("F8").length > 0);
    assert.equal(orch.feature("F8").cost_usd, 0.3);

    // clear: history gone too, cost stays
    ctx.clear("F8");
    assert.ok(log.load("F8").length === 0 && orch.feature("F8").cost_usd === 0.3);

    // delete: events gone, restarted in place from the original request → cost from 0
    assert.equal(await orch.restart("F8"), true);
    await orch.waitIdle();
    const f = orch.feature("F8");
    assert.ok(f.request === "r" && f.cost_usd === 0.2 && f.state === State.SPEC_GATE);
    assert.equal(await orch.restart("nope"), false);
  }
});

test("test_the_scorecard_counts_a_humans_first_answer_at_each_gate_and_tells_whether_an_hour_long_cache_would_pay", () => {
  {
    const d = (
      gate: Gate,
      ok: boolean,
      task: string | null = null,
      by: By = "human",
      role?: Role,
    ): Decision => ({ gate, task_id: task, approved: ok, reason: "", by, ...(role && { role }) });
    const answers = [
      d("spec", false),
      d("spec", true),
      d("plan", true),
      d("change", true, "api", "human", Role.SOFTWARE_ENGINEER),
      d("change", true, "fix1-software-engineer", "checks"),
      d("bugs", true),
      d("done", true),
    ];
    const a = new Feature("a", {
      state: State.DEPLOYED,
      cost_usd: 0.4,
      fix_round: 1,
      decisions: answers,
      planned: planFromDict(PLAN),
      check_failed: ["tests", "tests"],
    });
    const b = new Feature("b", {
      state: State.PLANNING,
      cost_usd: 0.1,
      decisions: [d("spec", true)],
    });
    const wednesday = Math.trunc(new Date(2026, 10, 4, 12, 0, 0).getTime() / 1000);
    const later = wednesday + 7 * 86400;
    const text = scorecard(
      [a, b],
      new Map([
        ["a", [wednesday, wednesday + 1800]],
        ["b", [later, later]],
      ]),
    );
    for (const line of [
      "stats: 2 features: 1 deployed, 0 halted, 1 open · $0.50",
      "- spec · business-analyst: 1/2 (50%)", // the second answer to a's spec does not count
      "- change · software-engineer: 1/1 (100%)",
      "Gates that passed without a human: 1 by checks",
      "Cost per approved change: $0.25 (2 approved, 0 sent back)", // all of $0.50 over 2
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
      use: Run["usage"],
    ): Run => ({
      role,
      task_id: null,
      start,
      at,
      resumed,
      usage: use,
      model: "m",
      tools: [],
      changed: [],
    });
    const f = new Feature("a", { state: State.SPEC_GATE });
    f.runs = [
      run("business-analyst", 0, 100, false, usage(0, 10_000, 10_000)),
      // back 20 minutes later: the 5-minute cache is gone, the whole session written again
      run("business-analyst", 1300, 1400, true, usage(30_000, 10_500, 11_000)),
    ];
    const text = scorecard([f], new Map([["a", [0, 1400]]]));
    assert.ok(text.includes("Prompt cache (2 agent runs): 59% of their input was read from it"));
    assert.ok(
      text.includes("Resumed sessions: 1; 1 found their cache expired and wrote 10k tokens"),
    );
    // 10k read instead of rewritten saves 11.5k; 20.5k written at the dearer rate costs 15.4k
    assert.ok(
      text.includes("`/settings cache 1h` would have cost about 4k input-token equivalents"),
    );
    // It pays once a session keeps coming back: two cold returns save 23k against 22.5k.
    f.runs = [
      run("business-analyst", 0, 100, false, usage(0, 10_000, 10_000)),
      run("business-analyst", 1300, 1400, true, usage(0, 10_000, 10_000)),
      run("business-analyst", 2700, 2800, true, usage(0, 10_000, 10_000)),
    ];
    assert.ok(
      scorecard([f], new Map([["a", [0, 2800]]])).includes(
        "would have saved about 500 input-token",
      ),
    );
  }
});

test("test_a_run_is_stopped_once_it_shows_no_sign_of_work_or_runs_too_long", async () => {
  const tmp = tmpDir();

  /** Works for `beats` steps (a sign of work every 20 ms), then answers or hangs. */
  class Slow extends FakeBrain {
    private readonly beats: number;
    private readonly hang: boolean;

    constructor(beats: number, hang = false) {
      super(newBrainResult({ session_id: "s", text: "done" }));
      this.beats = beats;
      this.hang = hang;
    }

    override async run(
      request: BrainRequest,
      trace?: Trace,
      signal?: AbortSignal,
    ): Promise<BrainResult> {
      for (let i = 0; i < this.beats; i++) {
        await sleep(20, signal);
        trace?.(newTraceEvent({ kind: "delta", text: "x" }));
      }
      if (this.hang) await new Event().wait(signal); // a stuck tool: nothing ever comes again
      return super.run(request, trace);
    }
  }

  async function run(brain: FakeBrain, idle: number, total: number): Promise<string> {
    const dev = new DeveloperAgent(brain, new InMemorySessionStore(), {
      skillsIn: tmp,
      idleS: idle,
      runS: total,
    });
    return (await dev.run(newAgentTask({ channel: "web:1", instruction: "go", cwd: tmp }))).output;
  }

  // a beat is 20 ms against an idle limit of 0.5 s: a busy machine cannot make steady work look idle
  assert.equal(await run(new Slow(15), 0.5, 5), "done"); // 0.3 s of steady work is not idle
  await assert.rejects(
    run(new Slow(2, true), 0.5, 5),
    (e) => e instanceof AgentError && /no sign of work for 0\.5 s: stopped/.test(e.message),
  );
  await assert.rejects(
    run(new Slow(1000), 0.5, 0.5), // beats never stop, so only the total limit can stop it
    (e) => e instanceof AgentError && /still running after 0\.5 s: stopped/.test(e.message),
  );
});
