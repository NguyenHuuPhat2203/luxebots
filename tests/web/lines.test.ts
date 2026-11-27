import assert from "node:assert/strict";
import { test } from "node:test";
import { routineLine, settingsLine, type When, whenLine } from "../../web/src/lines.ts";
import { OPENS } from "../../web/src/types.ts";

const w: When = { every: "daily", day: "mon", time: "09:30", n: "30", unit: "m" };

test("test_Settings_forms_send_the_lines_a_person_would_type", () => {
  assert.equal(settingsLine("review", "codex", "high"), "/settings review codex high");
  assert.equal(settingsLine("review", "opus", "default"), "/settings review opus");
  assert.equal(settingsLine("review", "default", "high"), "/settings review default");
  assert.equal(whenLine({ ...w, every: "weekly" }), "weekly mon 09:30");
  assert.equal(whenLine({ ...w, every: "every", n: " 2 ", unit: "h" }), "every 2h");
  assert.equal(
    routineLine("custom", w, "default", " look at TODOs "),
    "/routine add daily 09:30 look at TODOs",
  );
  assert.equal(
    routineLine("news", { ...w, every: "every" }, "haiku", "rust"),
    "/routine news every 30m haiku rust",
  );
  assert.equal(routineLine("cleanup", w, "default", "stale text"), "/routine cleanup daily 09:30");
  assert.equal(routineLine("report", w, "opus", ""), "/routine report daily 09:30 opus");
});

test("test_bare_commands_open_their_UI_only_bare_ones", () => {
  assert.deepEqual(
    [
      "/status",
      "/login",
      "/settings",
      "/telegram",
      "/discord",
      "/inbox",
      "/routine",
      "/stats",
      "/retro",
      "/search",
      "/memory",
    ].map((c) => OPENS[c]),
    [
      "account",
      "account",
      "models",
      "connections",
      "connections",
      "connections",
      "routines",
      "scorecard",
      "scorecard",
      "search",
      "memory",
    ],
  );
  for (const c of [
    "/logout",
    "/clear",
    "/new",
    "/compact",
    "/learn",
    "/flow",
    "/approve",
    "/reject",
    "/delete",
    "/agents",
  ])
    assert.equal(Object.hasOwn(OPENS, c), false);
});
