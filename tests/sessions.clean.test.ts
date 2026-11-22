import assert from "node:assert/strict";
import { writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ValueError } from "../src/compat.ts";
import { Role } from "../src/domain.ts";
import { JsonSessionStore } from "../src/sessions.ts";
import { tmpDir } from "./helpers.ts";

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
