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
} from "../src/core/domain.ts";
import { State } from "../src/orchestrator/state.ts";
import { personalApp, tmpDir } from "./support/helpers.ts";

const request = newBrainRequest({ systemPrompt: "", instruction: "go", cwd: "." });

test("test_no_run_starts_over_the_days_budget_and_the_day_is_kept_over_a_restart_and_ends_at_midnight", async () => {
  const file = path.join(tmpDir(), "spend.json");
  let now = new Date(2026, 11, 25, 23, 50).getTime();
  let most: number | null = 1;
  const open = () => new Meter({ file, daily: () => most, now: () => now });
  const paid = (costUsd: number, isError = false) =>
    newBrainResult({ sessionId: "s", text: "", costUsd, isError });
  const inner = new FakeBrain(paid(0.4), paid(0.7, true), paid(0), paid(0.2));

  let meter = open();
  let brain = new Metered(inner, meter);
  await brain.run(request);
  assert.equal(meter.over(), null);
  await brain.run(request); // a run that failed is paid for too, and the last one may go over
  assert.equal(meter.over(), "today's budget is used ($1.10 of $1.00)");

  meter = open(); // a restart forgets nothing
  brain = new Metered(inner, meter);
  await assert.rejects(
    brain.run(request),
    (e) =>
      e instanceof UnsupportedRequestError &&
      e.reason === "over_budget" &&
      /\$1\.10/.test(e.message),
  );
  assert.equal(inner.requests.length, 2);
  most = 2; // raised: read at once
  await brain.run(request);
  most = 1;
  assert.ok(meter.over());
  now += 20 * 60_000; // the next day
  assert.deepEqual([meter.spent(), meter.over()], [0, null]);
  await brain.run(request);
  assert.equal(meter.spent(), 0.2);

  most = null; // no limit is the default
  assert.equal(meter.over(), null);
  for (const odd of ['{"date": 3, "usd": 9}', '{"date": "2026-12-26"}', "[]"]) {
    writeFileSync(file, odd);
    assert.equal(open().spent(), 0, odd);
  }
});

test("test_a_chat_takes_a_place_the_features_wait_for_but_none_while_it_waits_for_its_human_and_is_told_when_the_day_is_used_up", async () => {
  const spec = { title: "T", userStories: [], acceptanceCriteria: [], questions: [] };
  let go = Promise.withResolvers<void>();
  const answers: (string | null)[] = [];
  /** A developer that asks for two shell commands at once, then works until `go`; anyone else writes the spec. */
  class Asking extends FakeBrain {
    override async run(r: BrainRequest): Promise<BrainResult> {
      this.requests.push(r);
      const ask = r.canUseTool;
      if (!r.outputSchema && ask) {
        const { signal } = new AbortController();
        const calls = ["a", "b"].map((command) => ask("Bash", { command }, signal));
        answers.push(...(await Promise.all(calls)));
        await go.promise;
      }
      const structured = r.outputSchema ? spec : null;
      return newBrainResult({ sessionId: "s", text: "ok", structured, costUsd: 1 });
    }
  }
  const brain = new Asking();
  const { project } = personalApp(tmpDir(), brain);
  const { orch, lobby, approvals, settings, log } = project;
  settings.setParallel(1);
  settings.setApproval("exec");
  const until = async (what: string, ok: () => boolean): Promise<void> => {
    for (let n = 0; n < 500 && !ok(); n++) await new Promise((r) => setTimeout(r, 10));
    assert.ok(ok(), what);
  };
  const waits = (fid: string) =>
    log.load(fid).some((m) => m.type === "notify" && /waits its turn/.test(m.text));
  const slips = () => approvals.slips().map((a) => a.key);

  const turn = lobby.develop("run them", { chat: "" });
  await until("two calls wait", () => slips().length === 2);
  const one = await orch.startFeature("while the human is asked");
  await until("its spec is written", () => orch.feature(one).state === State.SPEC_GATE);
  assert.equal(waits(one), false);

  for (const key of slips()) approvals.answer("", key, { approved: true });
  await until("the developer goes on", () => answers.length === 2);
  const two = await orch.startFeature("while the developer works");
  await until("it waits", () => waits(two));
  assert.equal(orch.feature(two).state, State.SPEC_DRAFTING);
  go.resolve();
  await turn.promise;
  await orch.waitIdle();
  assert.equal(orch.feature(two).state, State.SPEC_GATE);

  settings.setDailyLimit(3); // the three runs cost that
  go = Promise.withResolvers();
  const ran = brain.requests.length;
  await lobby.develop("one more", { chat: "" }).promise;
  assert.equal(brain.requests.length, ran);
  const told = log.load("").flatMap((m) => (m.type === "notify" ? [m.text] : []));
  assert.equal(
    told.at(-1),
    "developer could not finish: today's budget is used ($3.00 of $3.00): it opens again tomorrow, or when /settings daily is raised",
  );
});
