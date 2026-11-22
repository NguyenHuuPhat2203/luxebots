import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ClaudeAuth, KEY_ENV } from "../src/auth.ts";
import { FakeBrain } from "../src/brain.ts";
import { newBrainResult } from "../src/domain.ts";
import { Inbox } from "../src/inbox.ts";
import { type By, type Decision, Feature, type Gate, State } from "../src/orchestrator/state.ts";
import { compute, render, scorecard } from "../src/stats.ts";
import { Steer } from "../src/steer.ts";
import { tmpDir } from "./helpers.ts";

const dec = (gate: Gate, approved: boolean, by: By = "human"): Decision => ({
  gate,
  task_id: null,
  approved,
  reason: "",
  by,
});

test("test_card_numbers_match_the_stats_text", () => {
  const a = new Feature("a", {
    state: State.DEPLOYED,
    cost_usd: 0.4,
    fix_round: 1,
    decisions: [dec("spec", false), dec("spec", true), dec("change", true, "checks")],
    check_failed: ["tests"],
  });
  const b = new Feature("b", {
    state: State.PLANNING,
    cost_usd: 0.1,
    decisions: [dec("spec", true)],
  });
  const wed = Math.trunc(new Date(2026, 10, 4, 12).getTime() / 1000);
  const spans = new Map<string, [number, number]>([
    ["a", [wed, wed + 1800]],
    ["b", [wed + 7 * 86400, wed + 7 * 86400]],
  ]);
  assert.equal(compute([], spans), null);
  const c = compute([a, b], spans);
  assert.ok(c);
  assert.equal(c.features, 2);
  assert.equal(c.deployed, 1);
  assert.equal(c.open, 1);
  assert.equal(c.cost_usd, 0.5);
  assert.deepEqual(c.first_answers, [
    { who: "business-analyst", gate: "spec", signed: 1, asked: 2 },
  ]);
  assert.deepEqual(c.without_human, [{ by: "checks", count: 1 }]);
  assert.equal(c.cost_per_change, 0.5);
  assert.equal(c.deployed_means?.median_s, 1800);
  assert.deepEqual(c.failed_checks, [{ name: "tests", count: 1 }]);
  assert.equal(c.weeks.length, 2);
  assert.deepEqual(c.cache, null);
  assert.equal(render(c), scorecard([a, b], spans));
  assert.equal(render(null), "stats: no feature yet");
});

test("test_steer_status_lists_the_last_proposals_by_number", async () => {
  const pattern = { problem: "p", seen: 2, kind: "rule", proposal: "do x" };
  const brain = new FakeBrain(
    newBrainResult({ session_id: "s", text: "", structured: { patterns: [pattern] } }),
  );
  const f = (id: string) =>
    new Feature(id, { decisions: [{ ...dec("spec", false), reason: `why ${id}` }] });
  const orch = { features: () => [f("f1"), f("f2")] };
  const steer = new Steer(orch as never, brain, tmpDir());
  assert.deepEqual(steer.status(), []);
  await steer.report();
  assert.deepEqual(steer.status(), [{ n: 1, ...pattern }]);
});

test("test_inbox_status_has_no_slack_url_or_mcp_headers", () => {
  const url = "https://hooks.slack.com/services/T0/B0/secret";
  const root = tmpDir();
  const mcp = { type: "http", url: "https://mcp.example/x", headers: { a: "tok" } };
  writeFileSync(path.join(root, "inbox.json"), JSON.stringify({ slack: url, mcp }), "utf-8");
  const inbox = new Inbox(root, new FakeBrain(), () => {});
  const s = inbox.status();
  assert.equal(s.slack, true);
  assert.equal(s.cost_usd, 0);
  const text = JSON.stringify(s);
  assert.ok(!text.includes("secret") && !text.includes("tok") && !text.includes("mcp"));
});

test("test_using_api_key_follows_set_and_drop", async () => {
  const tmp = tmpDir();
  const a = new ClaudeAuth(path.join(tmp, "claude"));
  (a as unknown as { run: () => Promise<{ code: number; output: string }> }).run = async () => ({
    code: 0,
    output: "",
  });
  assert.equal(a.usingApiKey(), false);
  const realFetch = globalThis.fetch;
  try {
    globalThis.fetch = (async () => new Response("{}", { status: 200 })) as typeof fetch;
    await a.setApiKey("sk-ant-good");
  } finally {
    globalThis.fetch = realFetch;
  }
  assert.equal(a.usingApiKey(), true);
  assert.equal(a.env[KEY_ENV], "sk-ant-good");
  a.dropApiKey();
  assert.equal(a.usingApiKey(), false);
});

test("test_stats_median_minutes_survive_the_hours_round_trip", () => {
  for (const [secs, text] of [
    [990, "16 min"],
    [3690, "62 min"],
    [3750, "62 min"],
    [3930, "66 min"],
  ] as [number, string][]) {
    const f = new Feature("a", { state: State.DEPLOYED });
    const out = scorecard([f], new Map([["a", [0, secs]]]));
    assert.ok(out.includes(` ${text} from request to deploy`), `${secs}: ${out}`);
  }
});
