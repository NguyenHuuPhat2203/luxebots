import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { JsonSessionStore } from "../src/brains/sessions.ts";
import { Role } from "../src/core/domain.ts";
import { ValueError } from "../src/std/compat.ts";
import { tmpDir } from "./support/helpers.ts";

test("test_a_broken_sessions_file_is_an_error_that_names_the_file", () => {
  const file = path.join(tmpDir(), "sessions.json");
  writeFileSync(file, "{not json");
  assert.throws(
    () => new JsonSessionStore(file).get("f", Role.TECH_LEAD),
    (e) => e instanceof ValueError && e.message.startsWith(file),
  );
});

test("test_no_sessions_file_is_no_session", () => {
  const store = new JsonSessionStore(path.join(tmpDir(), "none.json"));
  assert.equal(store.get("f", Role.TECH_LEAD), null);
});

test("test_a_department_session_saved_on_a_channel_of_its_own_is_the_chats_and_new_clears_it", () => {
  const file = path.join(tmpDir(), "sessions.json");
  // as a build from before sessions had names wrote it
  writeFileSync(
    file,
    JSON.stringify({
      "department:hr:tech-lead": "s-hr", // the default chat ""
      "department:inbox:web:1:tech-lead": "s-desk",
      "web:1:software-engineer": "s-dev",
      "f00d:tech-lead": "s-plan", // a feature's planner is nobody's department
    }),
  );
  const store = new JsonSessionStore(file);
  assert.equal(store.get("", "department:hr"), "s-hr");
  assert.equal(store.get("web:1", "department:inbox"), "s-desk");
  assert.equal(store.get("f00d", Role.TECH_LEAD), "s-plan");
  assert.deepEqual(store.open("web:1").sort(), ["department:inbox", "software-engineer"]);
  assert.deepEqual(store.open(""), ["department:hr"]);
  store.clearAll("web:1");
  assert.deepEqual(new JsonSessionStore(file).open("web:1"), []);
  assert.equal(new JsonSessionStore(file).get("", "department:hr"), "s-hr"); // another chat's stays
});

test("test_json_session_store_roundtrip", () => {
  const file = path.join(tmpDir(), "sessions.json");
  const store = new JsonSessionStore(file);
  assert.equal(store.get("FEAT-1", Role.BUSINESS_ANALYST), null);
  store.set("FEAT-1", Role.BUSINESS_ANALYST, "abc");
  store.set("FEAT-1", Role.QUALITY_ASSURANCE, "def");
  assert.equal(new JsonSessionStore(file).get("FEAT-1", Role.BUSINESS_ANALYST), "abc");
});
