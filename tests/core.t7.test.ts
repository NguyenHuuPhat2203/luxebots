import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { Role } from "../src/domain.ts";
import { JsonSessionStore } from "../src/sessions.ts";
import { tmpDir } from "./helpers.ts";

test("test_json_session_store_roundtrip", () => {
  const file = path.join(tmpDir(), "sessions.json");
  const store = new JsonSessionStore(file);
  assert.equal(store.get("FEAT-1", Role.BUSINESS_ANALYST), null);
  store.set("FEAT-1", Role.BUSINESS_ANALYST, "abc");
  store.set("FEAT-1", Role.QUALITY_ASSURANCE, "def");
  assert.equal(new JsonSessionStore(file).get("FEAT-1", Role.BUSINESS_ANALYST), "abc");
});
