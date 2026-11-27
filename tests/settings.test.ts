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

test("test_a_broken_settings_file_is_an_error_that_names_the_file", () => {
  const file = fileWith("{not json");
  assert.throws(
    () => new Settings(file).role("coder"),
    (e) => e instanceof ValueError && e.message.startsWith(file),
  );
});

test("test_a_hand_edited_unknown_cache_ttl_falls_back_to_the_default", () => {
  const s = new Settings(fileWith('{"cache": {"ttl": "2h"}}'));
  assert.equal(s.cacheTtl(), null);
});

test("test_a_known_cache_ttl_is_kept", () => {
  assert.equal(new Settings(fileWith('{"cache": {"ttl": "5m"}}')).cacheTtl(), "5m");
});
