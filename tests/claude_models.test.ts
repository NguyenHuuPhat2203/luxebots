/** The models a human picks from, as the machine's Claude Code names them. */
import assert from "node:assert/strict";
import { test } from "node:test";
import type { ModelInfo } from "@anthropic-ai/claude-agent-sdk";
import { ClaudeModels, choicesOf } from "../src/brains/claude_models.ts";
import { FakeAuth } from "./support/helpers.ts";

const LEVELS: ModelInfo["supportedEffortLevels"] = ["low", "medium", "high", "xhigh", "max"];
const info = (value: string, resolvedModel: string, displayName: string, description: string) =>
  ({
    value,
    resolvedModel,
    displayName,
    description,
    supportsEffort: true,
    supportedEffortLevels: LEVELS,
  }) satisfies ModelInfo;

test("test_claude_codes_list_becomes_the_newest_of_each_name_then_the_older_versions", () => {
  const signedIn = choicesOf([
    info("default", "claude-opus-9-1", "Default (recommended)", "Opus 9.1 · For complex work"),
    info("claude-opus-9", "claude-opus-9", "Opus 9", "For complex work"),
    info("opus", "claude-opus-9-1", "Opus 9.1", "For complex work"),
    {
      value: "claude-haiku-4",
      resolvedModel: "claude-haiku-4",
      displayName: "Haiku 4",
      description: "Fast",
    },
  ]);
  assert.deepEqual(
    signedIn.map((m) => [m.id, m.alias, m.name, m.about, m.efforts.length]),
    [
      ["claude-opus-9-1", "opus", "Opus 9.1", "For complex work", 5],
      ["claude-opus-9", "", "Opus 9", "For complex work", 5],
      ["claude-haiku-4", "", "Haiku 4", "Fast", 0], // it takes no effort
    ],
  );
  // signed out the version stands in the description, and the price after it
  const [out] = choicesOf([
    info("sonnet", "claude-sonnet-9", "Sonnet", "Sonnet 9 · For simpler tasks · $2/$10 per Mtok"),
  ]);
  assert.deepEqual([out.name, out.about], ["Sonnet 9", "For simpler tasks, $2/$10 per Mtok"]);
});

test("test_the_list_is_asked_again_after_an_hour_a_sign_in_or_on_demand_and_a_failure_leaves_the_short_names", async () => {
  const auth = new FakeAuth();
  let asked = 0;
  let now = 1000;
  let fails = false;
  const models = new ClaudeModels(auth, {
    now: () => now,
    ask: async () => {
      asked++;
      if (fails) throw new Error("it hung");
      return [info("sonnet", "claude-sonnet-9", "Sonnet 9", "")];
    },
  });
  const [one, two] = await Promise.all([models.view(), models.view()]);
  assert.equal(asked, 1); // two pages at once are one question
  assert.deepEqual(
    [one.models[0].name, two.models[0].name, one.at],
    ["Sonnet 9", "Sonnet 9", 1000],
  );
  now += 3599;
  await models.view();
  assert.equal(asked, 1);
  now += 1;
  await models.view();
  assert.equal(asked, 2);
  auth.ok = false;
  await models.view();
  assert.equal(asked, 3);
  await models.view(true);
  assert.equal(asked, 4);
  fails = true;
  const without = await models.view(true);
  assert.match(without.why, /it hung/);
  assert.deepEqual(
    without.models.map((m) => [m.id, m.name]),
    [
      ["sonnet", "Sonnet"],
      ["opus", "Opus"],
      ["haiku", "Haiku"],
    ],
  );
  fails = false;
  assert.equal((await models.view()).why, ""); // a failure is not kept for the hour
});
