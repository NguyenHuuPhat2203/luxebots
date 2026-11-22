import assert from "node:assert/strict";
import { test } from "node:test";
import { FakeBrain } from "../src/brain.ts";
import { Context } from "../src/context.ts";
import { newBrainResult, planFromDict, Role } from "../src/domain.ts";
import { FakeHumanChannel } from "../src/orchestrator/ports.ts";
import { Orchestrator } from "../src/orchestrator/service.ts";
import {
  type By,
  type Decision,
  EventKind,
  Feature,
  type Gate,
  newEvent,
  type Run,
  State,
} from "../src/orchestrator/state.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import { InMemorySessionStore } from "../src/sessions.ts";
import { scorecard } from "../src/stats.ts";
import { UiLog } from "../src/uilog.ts";
import { lobbyDeps, tmpDir } from "./helpers.ts";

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

test("test_context_and_delete", async () => {
  const tmp = tmpDir();
  const brain = new FakeBrain(
    newBrainResult({ session_id: "s-ba", text: "", structured: SPEC, cost_usd: 0.3 }),
    newBrainResult({ session_id: "s-ba2", text: "compacted", cost_usd: 0.01 }),
    newBrainResult({ session_id: "s-ba3", text: "", structured: SPEC, cost_usd: 0.2 }),
  );
  const human = new FakeHumanChannel();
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
  assert.equal(await orch.delete("F8"), true);
  await orch.waitIdle();
  const f = orch.feature("F8");
  assert.ok(f.request === "r" && f.cost_usd === 0.2 && f.state === State.SPEC_REVIEW);
  assert.equal(await orch.delete("nope"), false);
});

test("test_the_scorecard_counts_a_humans_first_answer_at_each_gate", () => {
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

test("test_the_scorecard_tells_whether_an_hour_long_cache_would_pay", () => {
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
  const f = new Feature("a", { state: State.SPEC_REVIEW });
  f.runs = [
    run("business-analyst", 0, 100, false, usage(0, 10_000, 10_000)),
    // back 20 minutes later: the 5-minute cache is gone, the whole session written again
    run("business-analyst", 1300, 1400, true, usage(30_000, 10_500, 11_000)),
  ];
  const text = scorecard([f], new Map([["a", [0, 1400]]]));
  assert.ok(text.includes("Prompt cache (2 agent runs): 59% of their input was read from it"));
  assert.ok(text.includes("Resumed sessions: 1; 1 found their cache expired and wrote 10k tokens"));
  // 10k read instead of rewritten saves 11.5k; 20.5k written at the dearer rate costs 15.4k
  assert.ok(text.includes("`/settings cache 1h` would have cost about 4k input-token equivalents"));
  // It pays once a session keeps coming back: two cold returns save 23k against 22.5k.
  f.runs = [
    run("business-analyst", 0, 100, false, usage(0, 10_000, 10_000)),
    run("business-analyst", 1300, 1400, true, usage(0, 10_000, 10_000)),
    run("business-analyst", 2700, 2800, true, usage(0, 10_000, 10_000)),
  ];
  assert.ok(
    scorecard([f], new Map([["a", [0, 2800]]])).includes("would have saved about 500 input-token"),
  );
});
