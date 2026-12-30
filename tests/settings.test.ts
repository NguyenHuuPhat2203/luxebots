import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Settings } from "../src/core/settings.ts";
import { InvalidValueError } from "../src/std/compat.ts";
import { temporaryFolder } from "./support/helpers.ts";

const fileWith = (content: string): string => {
  const file = path.join(temporaryFolder(), "settings.json");
  writeFileSync(file, content);
  return file;
};

test("test_a_settings_file_that_is_broken_names_itself_and_a_hand_edited_cache_ttl_is_read_or_dropped", () => {
  for (const broken of ["{not json", "", "[1, 2"]) {
    const file = fileWith(broken);
    assert.throws(
      () => new Settings(file).role("coder"),
      (error: unknown) => error instanceof InvalidValueError && error.message.startsWith(file),
      JSON.stringify(broken),
    );
  }
  const unknownTtlFallsBack: [string, null] = ['{"cache": {"ttl": "2h"}}', null];
  const caseCounts: [string, null] = ['{"cache": {"ttl": "5M"}}', null];
  const notAString: [string, null][] = [
    ['{"cache": {"ttl": 5}}', null],
    ['{"cache": {"ttl": null}}', null],
  ];
  const wrongShape: [string, null][] = [
    ['{"cache": {}}', null],
    ['{"cache": "5m"}', null],
    ["{}", null],
  ];
  const cases: [string, "5m" | "1h" | null][] = [
    ['{"cache": {"ttl": "5m"}}', "5m"],
    ['{"cache": {"ttl": "1h"}}', "1h"],
    unknownTtlFallsBack,
    caseCounts,
    ...notAString,
    ...wrongShape,
  ];
  for (const [text, want] of cases) {
    assert.equal(new Settings(fileWith(text)).cacheTtl(), want, text);
  }
});

test("test_the_cost_limit_and_the_agents_at_once_are_kept_cleared_and_an_odd_value_is_the_default", () => {
  const file = path.join(temporaryFolder(), "settings.json");
  const settings = new Settings(file);
  const limits = (of: Settings): (number | null)[] => [
    of.costLimit(),
    of.dailyLimit(),
    of.parallel(),
  ];
  assert.deepEqual(limits(settings), [null, null, null]);
  settings.setCostLimit(7.5);
  settings.setDailyLimit(20);
  settings.setParallel(2);
  assert.equal(new Settings(file).dailyLimit(), 20);
  assert.deepEqual([new Settings(file).costLimit(), new Settings(file).parallel()], [7.5, 2]);
  assert.match(
    settings.describe(),
    /cost: a feature halts over 7\.50 USD\ndaily: .* 20\.00 USD a day\nparallel: at most 2 of/,
  );
  settings.setCostLimit(null);
  settings.setDailyLimit(null);
  settings.setParallel(null);
  assert.deepEqual(limits(settings), [null, null, null]);
  assert.doesNotMatch(settings.describe(), /cost:|daily:|parallel:/);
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
    assert.deepEqual(limits(odd), [null, null, null], `${usd} ${agents}`);
  }
});

test("test_roles_the_watchdog_and_the_cache_are_kept_cleared_and_described", () => {
  const settingsOfNoFile = new Settings(path.join(temporaryFolder(), "settings.json"));
  assert.deepEqual(settingsOfNoFile.role("coder"), { model: null, effort: null });
  assert.equal(settingsOfNoFile.watchdog(), null);
  assert.match(
    settingsOfNoFile.describe(),
    /^no overrides: every role uses the model picked in the composer\n/,
  );

  settingsOfNoFile.setRoleModel("coder", { model: "sonnet", effort: "high" });
  settingsOfNoFile.setRoleModel("qa", { model: "my-own-model" });
  assert.deepEqual(
    settingsOfNoFile.role("coder"),
    { model: "sonnet", effort: "high" },
    "an alias is kept, so it stays the newest of its name",
  );
  assert.deepEqual(
    settingsOfNoFile.role("qa"),
    { model: "my-own-model", effort: null },
    "a name that is no alias is kept as typed",
  );
  settingsOfNoFile.setRoleModel("coder", { model: null, effort: "low" });
  assert.deepEqual(
    settingsOfNoFile.role("coder"),
    { model: null, effort: "low" },
    "an effort alone is an override too",
  );
  settingsOfNoFile.setRoleModel("coder", { model: null, effort: null });
  assert.deepEqual(
    settingsOfNoFile.role("coder"),
    { model: null, effort: null },
    "nothing left to override: the role is dropped",
  );

  settingsOfNoFile.setWatchdog("haiku");
  assert.equal(settingsOfNoFile.watchdog(), "haiku");
  settingsOfNoFile.setCacheTtl("1h");
  const text = settingsOfNoFile.describe();
  assert.match(text, /^qa: my-own-model \/ -\n/);
  assert.match(text, /cache: conversations stay cached for 1h/);
  assert.match(text, /watchdog: reviews the developer's turns on haiku/);
  settingsOfNoFile.setWatchdog("some-model");
  assert.equal(settingsOfNoFile.watchdog(), "some-model");
  settingsOfNoFile.setWatchdog(null);
  settingsOfNoFile.setCacheTtl(null);
  assert.equal(settingsOfNoFile.watchdog(), null);
  assert.equal(settingsOfNoFile.cacheTtl(), null);
  assert.doesNotMatch(settingsOfNoFile.describe(), /watchdog|cache:/);
});

test("test_an_edit_by_another_writer_is_read_and_a_roles_change_keeps_it", () => {
  const file = fileWith('{"cache": {"ttl": "5m"}}');
  const settings = new Settings(file);
  assert.equal(settings.cacheTtl(), "5m");
  writeFileSync(file, '{"cache": {"ttl": "1h"}, "flows": {"on": true}}');
  assert.deepEqual([settings.cacheTtl(), settings.flowsOn()], ["1h", true]);
  settings.setRoleModel("qa", { model: "haiku" });
  assert.deepEqual([settings.cacheTtl(), settings.flowsOn()], ["1h", true]);
});
