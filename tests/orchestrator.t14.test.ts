import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brain.ts";
import type { BrainRequest, BrainResult, Trace } from "../src/domain.ts";
import { newBrainResult, newTraceEvent, Role } from "../src/domain.ts";
import { FakeHumanChannel } from "../src/orchestrator/ports.ts";
import { Orchestrator } from "../src/orchestrator/service.ts";
import {
  EventKind,
  Feature,
  Gate,
  inFlight,
  newEvent,
  newLimits,
  RunAgent,
  State,
} from "../src/orchestrator/state.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import { InMemorySessionStore } from "../src/sessions.ts";
import { Settings } from "../src/settings.ts";
import { flowsOn, lobbyDeps, noWait, tmpDir } from "./helpers.ts";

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
const CHANGE = { status: "changed", summary: "done", branch: "feat" };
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
  const human = new FakeHumanChannel();
  const store = new EventStore(path.join(tmp, "events.db"));
  const orch = new Orchestrator(
    store,
    brain,
    new InMemorySessionStore(),
    human,
    {
      [Role.SOFTWARE_ENGINEER]: tmp,
    },
    { ...lobbyDeps(), sleep: noWait }, // the reset is an hour away: the wait is skipped, not slept
  );

  // Quota hit (the BA's run reports it): the plan waits for the reset instead of burning a retry.
  const req = { request: "r", bypass: true, model: "claude-opus-5-5", effort: "high" as const };
  await orch.handle(newEvent("F5", EventKind.REQUESTED, req));
  await orch.waitIdle();
  assert.ok(human.notices[0][1].startsWith("rate limit hit"));
  assert.equal(orch.rateLimit()?.status, "rejected");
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
  assert.ok(replayed.state === State.DONE_REVIEW && Math.abs(replayed.cost_usd - 0.5) < 1e-9);
  assert.equal(brain.requests[2].cwd, tmp);
  assert.ok(brain.requests.every((r) => r.model === "claude-opus-5-5" && r.effort === "high"));
});

test("test_provider_error_is_retried_then_halts", async () => {
  const brain = new FakeBrain(
    result(null, { session_id: "s1", is_error: true, error: "rate limited" }),
    result(SPEC, { session_id: "s2", cost_usd: 0.1 }),
    result(null, { session_id: "s3", is_error: true, error: "down" }),
    result(null, { session_id: "s4", is_error: true, error: "still down" }),
  );
  const human = new FakeHumanChannel();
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
});

test("test_work_cut_off_by_a_restart_is_started_again", async () => {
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
  assert.deepEqual(inFlight("F20", events.slice(0, 1)), [new RunAgent(Role.BUSINESS_ANALYST, "r")]);
  assert.deepEqual(
    inFlight("F20", events).map((a) => (a as RunAgent).task_id),
    ["model"],
  );
  const failed = newEvent("F20", EventKind.AGENT_FAILED, { role: "ai-engineer", reason: "x" });
  assert.deepEqual(inFlight("F20", [...events, failed]), []);

  const store = new EventStore(path.join(tmp, "events.db"));
  for (const e of events) store.append(e);
  store.append(newEvent("F21", EventKind.REQUESTED, { request: "r" }));
  store.append(finished("F21", Role.BUSINESS_ANALYST, SPEC)); // waits at its spec gate
  const brain = new FakeBrain(result(CHANGE, { session_id: "s-ai", cost_usd: 0.1 }));
  const human = new FakeHumanChannel();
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
    human.notices.some((n) => n[0] === "F20" && n[1] === "picking up after a restart: ai-engineer"),
  );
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
  const human = new FakeHumanChannel();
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

test("a_feature_that_is_deleted_while_an_agent_works_stops_that_agent_and_starts_over", async () => {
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
  const human = new FakeHumanChannel();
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
  assert.equal(await orch.delete(fid), true);
  await orch.waitIdle();

  assert.equal(brain.stopped, 1); // the old run was stopped, not left to finish later
  assert.equal(brain.started, 2); // and the feature began again from its request
  assert.deepEqual(human.asked, [[fid, Gate.SPEC, null]]);
  assert.equal(orch.feature(fid).state, State.SPEC_REVIEW);
  assert.ok(!human.notices.some(([, t]) => t.includes("failed")));
});
