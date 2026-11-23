import assert from "node:assert/strict";
import { test } from "node:test";
import { FakeBrain } from "../src/brain.ts";
import { changeKey } from "../src/changes.ts";
import { newBrainResult } from "../src/domain.ts";
import { evidence, Retro } from "../src/retro.ts";
import { compute, render } from "../src/stats.ts";
import { CHAT, chatEnv, node } from "./writer.ts";

/** A chat whose first change failed a check and was sent back, and whose second was approved anyway. */
async function twoChanges() {
  const e = chatEnv(`[checks.tests]\nrun = ${node("process.exit(1)")}\n`);
  await e.turn({ "a.txt": "one\n" }, 0.5);
  const [first] = e.changes.all();
  e.changes.answer(CHAT, changeKey(first.id), false, "too big");
  await e.turn({ "b.txt": "two\n" }, 0.25);
  const second = e.changes.all()[1];
  e.changes.answer(CHAT, changeKey(second.id), true, "fine");
  return e;
}

test("test_retro_reads_a_chats_reject_reason_and_failed_check", async () => {
  const e = await twoChanges();
  const lines = evidence([], e.changes.all());
  assert.deepEqual(lines, [
    "change #1 · a human sent it back: too big",
    "change #1 · check `tests` failed 1x on the developer's change",
    "change #2 · check `tests` failed 1x on the developer's change",
  ]);
  const pattern = { problem: "p", seen: 2, kind: "check", proposal: "run x" };
  const brain = new FakeBrain(
    newBrainResult({ session_id: "s", text: "", structured: { patterns: [pattern] } }),
  );
  const said = await new Retro(e.orch, brain, e.repo, e.changes).report();
  assert.ok(said.startsWith("retro: 3 events in 0 features and 2 changes"));
  assert.ok(brain.requests[0].instruction.includes("change #1 · a human sent it back: too big"));
});

test("test_stats_counts_a_chats_changes_even_with_no_feature", async () => {
  const e = await twoChanges();
  assert.equal(compute([], new Map(), []), null);
  const c = compute([], new Map(), e.changes.all());
  assert.equal(c?.features, 0);
  assert.deepEqual(
    { ...c?.changes, weeks: undefined },
    {
      total: 2,
      open: 0,
      by_checks: 0,
      by_human: 1,
      sent_back: 1,
      cost_usd: 0.75,
      cost_per_approved: 0.75,
      failed_checks: [{ name: "tests", count: 2 }],
      weeks: undefined,
    },
  );
  const text = render(c);
  assert.ok(text.includes("Changes: 2: 0 approved by the checks, 1 by a human, 1 sent back"));
  assert.ok(text.includes("Approved the first time: 1/2 (50%)"));
  assert.ok(text.includes("Cost per approved change: $0.75"));
  assert.ok(text.includes("Checks that failed on a change: tests 2x"));
});
