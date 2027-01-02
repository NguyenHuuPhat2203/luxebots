import assert from "node:assert/strict";
import { test } from "node:test";
import {
  mobileRenameLine,
  mobileUrlLine,
  remoteLine,
  routineLine,
  settingsLine,
  type When,
  whenLine,
} from "../../ui/src/command_lines.ts";

const daily: When = { every: "daily", day: "mon", time: "09:30", count: "30", unit: "m" };

test("test_Settings_forms_send_the_lines_a_person_would_type", () => {
  assert.equal(settingsLine("review", "codex", "high"), "/settings review codex high");
  assert.equal(settingsLine("review", "opus", "default"), "/settings review opus");
  assert.equal(settingsLine("review", "default", "high"), "/settings review default");
  assert.equal(whenLine({ ...daily, every: "weekly" }), "weekly mon 09:30");
  assert.equal(whenLine({ ...daily, every: "every", count: " 2 ", unit: "h" }), "every 2h");
  assert.equal(
    routineLine("custom", daily, "default", " look at TODOs "),
    "/routine add daily 09:30 look at TODOs",
  );
  assert.equal(
    routineLine("news", { ...daily, every: "every" }, "haiku", "rust"),
    "/routine news every 30m haiku rust",
  );
  assert.equal(
    routineLine("cleanup", daily, "default", "stale text"),
    "/routine cleanup daily 09:30",
  );
  assert.equal(routineLine("report", daily, "opus", ""), "/routine report daily 09:30 opus");
  assert.equal(settingsLine("review", "codex", ""), "/settings review codex");
  assert.equal(settingsLine("", "opus", "high"), "/settings  opus high");
  assert.equal(settingsLine("đánh-giá", "default", "default"), "/settings đánh-giá default");
  assert.equal(whenLine({ ...daily, every: "every", count: "", unit: "m" }), "every m");
  assert.equal(whenLine({ ...daily, every: "daily", time: "" }), "daily ");
  for (const day of ["mon", "tue", "wed", "thu", "fri", "sat", "sun"])
    assert.equal(whenLine({ ...daily, every: "weekly", day }), `weekly ${day} 09:30`);
  assert.equal(routineLine("custom", daily, "default", "   "), "/routine add daily 09:30");
  assert.equal(routineLine("memory", daily, "opus", "ignored"), "/routine memory daily 09:30 opus");
  assert.equal(
    routineLine("news", daily, "default", "Việt Nam"),
    "/routine news daily 09:30 Việt Nam",
  );
  assert.equal(
    routineLine("custom", { ...daily, every: "weekly" }, "haiku", "a\nb"),
    "/routine add weekly mon 09:30 haiku a\nb",
  );
  assert.equal(remoteLine(false, ["https://mobile.example.com"]), "/settings remote off");
  assert.equal(
    remoteLine(true, [" https://mobile.example.com ", ""]),
    "/settings remote on https://mobile.example.com",
  );
  assert.equal(mobileUrlLine("  "), "/mobile url clear");
  assert.equal(
    mobileUrlLine(" https://pc.example.ts.net "),
    "/mobile url https://pc.example.ts.net",
  );
  assert.equal(mobileRenameLine(" dev_1 ", " My Phone "), "/mobile rename dev_1 My Phone");
});
