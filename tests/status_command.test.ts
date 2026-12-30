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
import {
  type Decision,
  type DecisionSource,
  Feature,
  type Gate,
  State,
} from "../src/orchestrator/state.ts";
import type { FeatureSpan } from "../src/orchestrator/store.ts";
import { NEVER_REFUSED } from "../src/repo/checks.ts";
import { Retro } from "../src/reports/retro.ts";
import { computeScorecard, renderScorecard, scorecard } from "../src/reports/stats.ts";
import { fakeCli } from "./support/fake_cli.ts";
import { temporaryFolder } from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";

const dec = (gate: Gate, approved: boolean, by: DecisionSource = "human"): Decision => ({
  gate,
  taskId: null,
  approved,
  reason: "",
  passedBy: by,
});

test("test_the_stats_card_matches_the_stats_text_and_median_minutes_survive_the_hours_round_trip", () => {
  {
    freshHome();
    const deployed = new Feature("a", {
      state: State.DEPLOYED,
      costUsd: 0.4,
      fixRound: 1,
      decisions: [dec("spec", false), dec("spec", true), dec("change", true, "checks")],
      checkFailed: ["tests"],
    });
    const planning = new Feature("b", {
      state: State.PLANNING,
      costUsd: 0.1,
      decisions: [dec("spec", true)],
    });
    const wed = Math.trunc(new Date(2026, 10, 4, 12).getTime() / 1000);
    const spans = new Map<string, FeatureSpan>([
      ["a", { firstAt: wed, lastAt: wed + 1800 }],
      ["b", { firstAt: wed + 7 * 86400, lastAt: wed + 7 * 86400 }],
    ]);
    assert.equal(computeScorecard([], spans), null);
    const card = computeScorecard([deployed, planning], spans);
    assert.ok(card);
    assert.equal(card.features, 2);
    assert.equal(card.deployed, 1);
    assert.equal(card.open, 1);
    assert.equal(card.costUsd, 0.5);
    assert.deepEqual(card.firstAnswers, [
      { who: "business-analyst", gate: "spec", signed: 1, asked: 2 },
    ]);
    assert.deepEqual(card.withoutHuman, [{ by: "checks", count: 1 }]);
    assert.equal(card.costPerChange, 0.5);
    assert.equal(card.deployedMeans?.medianS, 1800);
    assert.deepEqual(card.failedChecks, [{ name: "tests", count: 1 }]);
    assert.equal(card.weeks.length, 2);
    assert.deepEqual(card.cache, null);
    assert.equal(renderScorecard(card), scorecard([deployed, planning], spans));
    assert.equal(renderScorecard(null), "stats: no feature yet");
  }
  for (const [secs, text] of [
    [990, "16 min"],
    [3690, "62 min"],
    [3750, "62 min"],
    [3930, "66 min"],
  ] as [number, string][]) {
    const feature = new Feature("a", { state: State.DEPLOYED });
    const out = scorecard([feature], new Map([["a", { firstAt: 0, lastAt: secs }]]));
    assert.ok(out.includes(` ${text} from request to deploy`), `${secs}: ${out}`);
  }
});

test("test_status_lines_of_retro_inbox_and_api_key_name_no_secret", async () => {
  {
    freshHome();
    const pattern = { problem: "p", seen: 2, kind: "rule", proposal: "do x" };
    const brain = new FakeBrain(
      newBrainResult({ sessionId: "s", text: "", structured: { patterns: [pattern] } }),
    );
    const rejectedAtSpec = (id: string): Feature =>
      new Feature(id, { decisions: [{ ...dec("spec", false), reason: `why ${id}` }] });
    const orch = { features: () => [rejectedAtSpec("f1"), rejectedAtSpec("f2")] };
    const tmp = temporaryFolder();
    const retro = new Retro(
      orch as never,
      brain,
      tmp,
      new Changes({
        databaseFile: ":memory:",
        stateDir: tmp,
        repoDir: tmp,
        host: new FakeChatHumans(),
        refusal: NEVER_REFUSED,
      }),
    );
    assert.deepEqual(retro.status(), []);
    await retro.report();
    assert.deepEqual(retro.status(), [{ number: 1, ...pattern }]);
  }
  {
    freshHome();
    const url = "https://hooks.slack.com/services/T0/B0/secret";
    const root = temporaryFolder();
    const mcp = { type: "http", url: "https://mcp.example/x" };
    const box = (owner: string, more: object): object => ({ client_id: "cid-77", owner, ...more });
    const mailboxes = {
      gmail: box("me@gmail.com", {}),
      outlook: box("", { tenant_id: "tenant-77" }),
    };
    writeFileSync(path.join(root, "inbox.json"), JSON.stringify({ mailboxes, mcp }), "utf-8");
    Secrets.inHome(root).setAll({
      "gmail.client_secret": "GOCSPX-hidden",
      "inbox.slack_webhook": url,
      "inbox.mcp_headers": JSON.stringify({ a: "tok" }),
    });
    const inbox = new Inbox(root, new FakeBrain(), () => {});
    const status = inbox.status();
    assert.deepEqual(status.mailboxes, [
      { kind: "outlook", owner: "", error: "" },
      { kind: "gmail", owner: "me@gmail.com", error: "" },
    ]);
    assert.equal(status.slack, true);
    assert.equal(status.costUsd, 0);
    const text = JSON.stringify(status);
    for (const hidden of ["secret", "GOCSPX", "tok", "mcp", "cid-77", "tenant-77"]) {
      assert.ok(!text.includes(hidden), hidden);
    }
  }
  {
    freshHome();
    const auth = fakeCli({ out: "" }).auth(path.join(temporaryFolder(), "claude"));
    assert.equal(auth.usingApiKey(), false);
    await auth.setApiKey("sk-ant-good");
    assert.equal(auth.usingApiKey(), true);
    assert.equal(auth.runEnv()[KEY_ENV], "sk-ant-good");
    auth.dropApiKey();
    assert.equal(auth.usingApiKey(), false);
  }
});
