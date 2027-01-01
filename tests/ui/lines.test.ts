import assert from "node:assert/strict";
import { test } from "node:test";
import {
  mobileRenameLine,
  mobileRevokeLine,
  mobileUrlLine,
  remoteLine,
  routineLine,
  settingsLine,
  type When,
  whenLine,
} from "../../ui/src/lines.ts";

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
  // edges: an empty effort, an empty role, a blank text, a missing count, every day, a text that is only spaces
  assert.equal(settingsLine("review", "codex", ""), "/settings review codex");
  assert.equal(settingsLine("", "opus", "high"), "/settings  opus high");
  assert.equal(settingsLine("đánh-giá", "default", "default"), "/settings đánh-giá default");
  assert.equal(whenLine({ ...w, every: "every", n: "", unit: "m" }), "every m");
  assert.equal(whenLine({ ...w, every: "daily", time: "" }), "daily ");
  for (const day of ["mon", "tue", "wed", "thu", "fri", "sat", "sun"])
    assert.equal(whenLine({ ...w, every: "weekly", day }), `weekly ${day} 09:30`);
  assert.equal(routineLine("custom", w, "default", "   "), "/routine add daily 09:30");
  assert.equal(routineLine("memory", w, "opus", "ignored"), "/routine memory daily 09:30 opus");
  assert.equal(routineLine("news", w, "default", "Việt Nam"), "/routine news daily 09:30 Việt Nam");
  assert.equal(
    routineLine("custom", { ...w, every: "weekly" }, "haiku", "a\nb"),
    "/routine add weekly mon 09:30 haiku a\nb",
  );
});

test("test_remoteLine_formats_settings_remote_commands", () => {
  const cases: readonly [string, boolean, string, string][] = [
    ["off with empty origins", false, "", "/settings remote off"],
    ["off ignores leftover origins", false, "https://mobile.example.com", "/settings remote off"],
    [
      "on with single origin",
      true,
      "https://mobile.example.com",
      "/settings remote on https://mobile.example.com",
    ],
    [
      "on with comma and whitespace separated origins",
      true,
      " https://a.example.com, https://b.example.com ",
      "/settings remote on https://a.example.com https://b.example.com",
    ],
    [
      "on with newline and multiple commas",
      true,
      "https://a.example.com,\n  http://localhost:5173 , , *",
      "/settings remote on https://a.example.com http://localhost:5173 *",
    ],
    ["on with whitespace only", true, "   ", ""],
    ["on with commas only", true, " , , ", ""],
  ];
  for (const [name, on, origins, want] of cases) {
    assert.equal(remoteLine(on, origins), want, name);
  }
});

test("test_mobile_command_lines_format_url_revoke_and_rename", () => {
  assert.equal(
    mobileUrlLine(" https://pc.tailnet.ts.net "),
    "/mobile url https://pc.tailnet.ts.net",
  );
  assert.equal(mobileUrlLine(""), "");
  assert.equal(mobileUrlLine("   "), "");

  assert.equal(mobileRevokeLine("ab12"), "/mobile revoke ab12");
  assert.equal(mobileRevokeLine("  ab12  "), "/mobile revoke ab12");
  assert.equal(mobileRevokeLine("   "), "");

  assert.equal(mobileRenameLine("ab12", " My Phone "), "/mobile rename ab12 My Phone");
  assert.equal(mobileRenameLine("ab12", "   "), "");
  assert.equal(mobileRenameLine("", "Phone"), "");
});
