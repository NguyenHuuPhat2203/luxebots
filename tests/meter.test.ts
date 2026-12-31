import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain, UnsupportedRequestError } from "../src/brains/brain.ts";
import { Meter, Metered } from "../src/brains/meter.ts";
import {
  type BrainRequest,
  type BrainResult,
  newBrainRequest,
  newBrainResult,
  newTraceEvent,
  type TraceListener,
} from "../src/core/domain.ts";
import { State } from "../src/orchestrator/state.ts";
import { eventually, personalApp, temporaryFolder } from "./support/helpers.ts";

const request = newBrainRequest({ systemPrompt: "", instruction: "go", cwd: "." });

test("test_no_run_starts_over_the_days_budget_and_the_day_is_kept_over_a_restart_and_ends_at_midnight", async () => {
  const file = path.join(temporaryFolder(), "spend.json");
  let now = new Date(2026, 11, 25, 23, 50).getTime();
  let most: number | null = 1;
  const open = (): Meter =>
    new Meter({ file, daily: (): number | null => most, now: (): number => now });
  const paid = (costUsd: number, isError: boolean = false): BrainResult =>
    newBrainResult({ sessionId: "s", text: "", costUsd, isError });
  const inner = new FakeBrain(paid(0.4), paid(0.7, true), paid(0), paid(0.2));

  let meter = open();
  let brain = new Metered(inner, meter);
  await brain.run(request);
  assert.equal(meter.budgetRefusal(), null);
  await brain.run(request);
  assert.equal(meter.budgetRefusal(), "today's budget is used ($1.10 of $1.00)");

  meter = open();
  brain = new Metered(inner, meter);
  await assert.rejects(
    brain.run(request),
    (e) =>
      e instanceof UnsupportedRequestError &&
      e.reason === "over_budget" &&
      /\$1\.10/.test(e.message),
  );
  assert.equal(inner.requests.length, 2);
  most = 2;
  await brain.run(request);
  most = 1;
  assert.ok(meter.budgetRefusal());
  now += 20 * 60_000;
  assert.deepEqual([meter.spent(), meter.budgetRefusal()], [0, null]);
  await brain.run(request);
  assert.equal(meter.spent(), 0.2);

  most = null;
  assert.equal(meter.budgetRefusal(), null);
  for (const odd of ['{"date": 3, "usd": 9}', '{"date": "2026-12-26"}', "[]"]) {
    writeFileSync(file, odd);
    assert.equal(open().spent(), 0, odd);
  }
});

test("test_a_chat_takes_a_place_the_features_wait_for_but_none_while_it_waits_for_its_human_and_is_told_when_the_day_is_used_up", async () => {
  const spec = { title: "T", userStories: [], acceptanceCriteria: [], questions: [] };
  let release = Promise.withResolvers<void>();
  const answers: (string | null)[] = [];
  class Asking extends FakeBrain {
    override async run(asked: BrainRequest): Promise<BrainResult> {
      this.requests.push(asked);
      const ask = asked.access.canUseTool;
      if (!asked.outputSchema && ask) {
        const { signal } = new AbortController();
        const calls = ["a", "b"].map((command) => ask("Bash", { command }, signal));
        answers.push(...(await Promise.all(calls)));
        await release.promise;
      }
      const structured = asked.outputSchema ? spec : null;
      return newBrainResult({ sessionId: "s", text: "ok", structured, costUsd: 1 });
    }
  }
  const brain = new Asking();
  const { project } = personalApp(temporaryFolder(), brain);
  const { orch, lobby, approvals, settings, log } = project;
  settings.setParallel(1);
  settings.setApproval("exec");
  const waits = (featureId: string): boolean =>
    log.load(featureId).some((m) => m.type === "notify" && /waits its turn/.test(m.text));
  const slips = (): string[] => approvals.slips().map((a) => a.key);

  const turn = lobby.develop("run them", { chat: "" });
  await eventually("two calls wait", () => slips().length === 2);
  const one = await orch.startFeature("while the human is asked");
  await eventually("its spec is written", () => orch.feature(one).state === State.SPEC_GATE);
  assert.equal(waits(one), false);

  for (const key of slips()) approvals.answer("", key, { approved: true });
  await eventually("the developer goes on", () => answers.length === 2);
  const two = await orch.startFeature("while the developer works");
  await eventually("it waits", () => waits(two));
  assert.equal(orch.feature(two).state, State.SPEC_DRAFTING);
  release.resolve();
  await turn.promise;
  await orch.waitIdle();
  assert.equal(orch.feature(two).state, State.SPEC_GATE);

  settings.setDailyLimit(3);
  release = Promise.withResolvers();
  const ran = brain.requests.length;
  await lobby.develop("one more", { chat: "" }).promise;
  assert.equal(brain.requests.length, ran);
  const told = log.load("").flatMap((m) => (m.type === "notify" ? [m.text] : []));
  assert.equal(
    told.at(-1),
    "developer could not finish: today's budget is used ($3.00 of $3.00): it opens again tomorrow, or when /settings daily is raised",
  );
});

test("test_what_a_stopped_run_had_reported_as_spent_is_added_to_the_day", async () => {
  const meter = new Meter();
  class Stopped extends FakeBrain {
    override async run(_: BrainRequest, trace?: TraceListener): Promise<BrainResult> {
      trace?.(newTraceEvent({ kind: "result", text: "", input: { costUsd: 0.3 } }));
      throw new Error("stopped");
    }
  }
  await assert.rejects(new Metered(new Stopped(), meter).run(request), /stopped/);
  assert.equal(meter.spent(), 0.3);
});
