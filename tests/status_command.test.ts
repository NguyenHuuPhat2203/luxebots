import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { KEY_ENV } from "../src/brains/auth.ts";
import { FakeBrain } from "../src/brains/brain.ts";
import { Changes } from "../src/chat/changes.ts";
import { FakeChatHumans } from "../src/chat/humans.ts";
import { newBrainResult } from "../src/core/domain.ts";
import { Secrets } from "../src/core/secrets.ts";
import { Inbox } from "../src/mail/inbox.ts";
import { type By, type Decision, Feature, type Gate, State } from "../src/orchestrator/state.ts";
import { Retro } from "../src/reports/retro.ts";
import { compute, render, scorecard } from "../src/reports/stats.ts";
import { fakeCli } from "./support/fake_cli.ts";
import { tmpDir } from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";

const dec = (gate: Gate, approved: boolean, by: By = "human"): Decision => ({
  gate,
  task_id: null,
  approved,
  reason: "",
  by,
});

test("test_the_stats_card_matches_the_stats_text_and_median_minutes_survive_the_hours_round_trip", () => {
  {
    // card numbers match the stats text
    freshHome();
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
  }
  // stats median minutes survive the hours round trip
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

test("test_status_lines_of_retro_inbox_and_api_key_name_no_secret", async () => {
  {
    // retro status lists the last proposals by number
    freshHome();
    const pattern = { problem: "p", seen: 2, kind: "rule", proposal: "do x" };
    const brain = new FakeBrain(
      newBrainResult({ session_id: "s", text: "", structured: { patterns: [pattern] } }),
    );
    const f = (id: string) =>
      new Feature(id, { decisions: [{ ...dec("spec", false), reason: `why ${id}` }] });
    const orch = { features: () => [f("f1"), f("f2")] };
    const tmp = tmpDir();
    const retro = new Retro(
      orch as never,
      brain,
      tmp,
      new Changes(":memory:", tmp, tmp, new FakeChatHumans()),
    );
    assert.deepEqual(retro.status(), []);
    await retro.report();
    assert.deepEqual(retro.status(), [{ n: 1, ...pattern }]);
  }
  {
    // inbox status names the mailboxes and has no secret nor slack url nor mcp headers
    freshHome();
    const url = "https://hooks.slack.com/services/T0/B0/secret";
    const root = tmpDir();
    const mcp = { type: "http", url: "https://mcp.example/x" };
    const box = (owner: string, more: object) => ({ client_id: "cid-77", owner, ...more });
    const mailboxes = {
      gmail: box("me@gmail.com", {}),
      outlook: box("", { tenant_id: "tenant-77" }),
    };
    writeFileSync(path.join(root, "inbox.json"), JSON.stringify({ mailboxes, mcp }), "utf-8");
    // what the inbox keeps secret is in the store, not in inbox.json
    Secrets.in(root).setAll({
      "gmail.client_secret": "GOCSPX-hidden",
      "inbox.slack_webhook": url,
      "inbox.mcp_headers": JSON.stringify({ a: "tok" }),
    });
    const inbox = new Inbox(root, new FakeBrain(), () => {});
    const s = inbox.status();
    assert.deepEqual(s.mailboxes, [
      { kind: "outlook", owner: "", error: "" },
      { kind: "gmail", owner: "me@gmail.com", error: "" },
    ]);
    assert.equal(s.slack, true);
    assert.equal(s.cost_usd, 0);
    const text = JSON.stringify(s);
    for (const hidden of ["secret", "GOCSPX", "tok", "mcp", "cid-77", "tenant-77"]) {
      assert.ok(!text.includes(hidden), hidden);
    }
  }
  {
    // using api key follows set and drop
    freshHome();
    const a = fakeCli({ out: "" }).auth(path.join(tmpDir(), "claude"));
    assert.equal(a.usingApiKey(), false);
    await a.setApiKey("sk-ant-good");
    assert.equal(a.usingApiKey(), true);
    assert.equal(a.runEnv()[KEY_ENV], "sk-ant-good");
    a.dropApiKey();
    assert.equal(a.usingApiKey(), false);
  }
});
