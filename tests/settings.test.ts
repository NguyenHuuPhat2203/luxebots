import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Settings } from "../src/core/settings.ts";
import { ValueError } from "../src/std/compat.ts";
import { tmpDir } from "./support/helpers.ts";

const fileWith = (content: string): string => {
  const file = path.join(tmpDir(), "settings.json");
  writeFileSync(file, content);
  return file;
};

test("test_a_settings_file_that_is_broken_names_itself_and_a_hand_edited_cache_ttl_is_read_or_dropped", () => {
  for (const broken of ["{not json", "", "[1, 2"]) {
    const file = fileWith(broken);
    assert.throws(
      () => new Settings(file).role("coder"),
      (e) => e instanceof ValueError && e.message.startsWith(file),
      JSON.stringify(broken),
    );
  }
  const CASES: [string, "5m" | "1h" | null][] = [
    ['{"cache": {"ttl": "5m"}}', "5m"],
    ['{"cache": {"ttl": "1h"}}', "1h"],
    ['{"cache": {"ttl": "2h"}}', null], // an unknown one falls back to the default
    ['{"cache": {"ttl": "5M"}}', null], // case counts
    ['{"cache": {"ttl": 5}}', null], // not a string
    ['{"cache": {"ttl": null}}', null],
    ['{"cache": {}}', null],
    ['{"cache": "5m"}', null], // the wrong shape
    ["{}", null],
  ];
  for (const [text, want] of CASES) {
    assert.equal(new Settings(fileWith(text)).cacheTtl(), want, text);
  }
});

test("test_the_cost_limit_and_the_agents_at_once_are_kept_cleared_and_an_odd_value_is_the_default", () => {
  const file = path.join(tmpDir(), "settings.json");
  const s = new Settings(file);
  assert.deepEqual([s.costLimit(), s.dailyLimit(), s.parallel()], [null, null, null]);
  s.setCostLimit(7.5);
  s.setDailyLimit(20);
  s.setParallel(2);
  assert.equal(new Settings(file).dailyLimit(), 20);
  assert.deepEqual([new Settings(file).costLimit(), new Settings(file).parallel()], [7.5, 2]);
  assert.match(
    s.describe(),
    /cost: a feature halts over 7\.50 USD\ndaily: .* 20\.00 USD a day\nparallel: at most 2 of/,
  );
  s.setCostLimit(null);
  s.setDailyLimit(null);
  s.setParallel(null);
  assert.deepEqual([s.costLimit(), s.dailyLimit(), s.parallel()], [null, null, null]);
  assert.doesNotMatch(s.describe(), /cost:|daily:|parallel:/);
  for (const [usd, agents] of [
    ["0", "0"],
    ["-1", "1.5"],
    ['"9"', '"2"'],
    ["null", "-1"],
  ]) {
    const odd = new Settings(
      fileWith(
        `{"roles": {}, "cost": {"usd": ${usd}}, "daily": {"usd": ${usd}}, "parallel": {"agents": ${agents}}}`,
      ),
    );
    const read = [odd.costLimit(), odd.dailyLimit(), odd.parallel()];
    assert.deepEqual(read, [null, null, null], `${usd} ${agents}`);
  }
});

test("test_roles_the_watchdog_and_the_cache_are_kept_cleared_and_described", () => {
  const s = new Settings(path.join(tmpDir(), "settings.json")); // no file yet
  assert.deepEqual(s.role("coder"), { model: null, effort: null });
  assert.equal(s.watchdog(), null);
  assert.match(s.describe(), /^no overrides: every role uses the model picked in the composer\n/);

  s.set("coder", "sonnet", "high"); // an alias is stored as the model it stands for
  s.set("qa", "my-own-model"); // a name that is no alias is kept as typed
  assert.deepEqual(s.role("coder"), { model: "claude-sonnet-5-5", effort: "high" });
  assert.deepEqual(s.role("qa"), { model: "my-own-model", effort: null });
  s.set("coder", null, "low"); // an effort alone is an override too
  assert.deepEqual(s.role("coder"), { model: null, effort: "low" });
  s.set("coder", null, null); // nothing left to override: the role is dropped
  assert.deepEqual(s.role("coder"), { model: null, effort: null });

  s.setWatchdog("haiku");
  assert.equal(s.watchdog(), "claude-haiku-5-5");
  s.setCacheTtl("1h");
  const text = s.describe();
  assert.match(text, /^qa: my-own-model \/ -\n/);
  assert.match(text, /cache: conversations stay cached for 1h/);
  assert.match(text, /watchdog: reviews the developer's turns on claude-haiku-5-5/);
  s.setWatchdog("some-model");
  assert.equal(s.watchdog(), "some-model");
  s.setWatchdog(null);
  s.setCacheTtl(null);
  assert.equal(s.watchdog(), null);
  assert.equal(s.cacheTtl(), null);
  assert.doesNotMatch(s.describe(), /watchdog|cache:/);
});
