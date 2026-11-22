import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { ValueError } from "../src/compat.ts";
import { signals } from "../src/flow.ts";
import { Undo } from "../src/undo.ts";
import { tmpDir } from "./helpers.ts";

test("test_a_broken_manifest_is_a_value_error_naming_the_file", () => {
  const tmp = tmpDir();
  const folder = path.join(tmp, "undo");
  mkdirSync(folder);
  writeFileSync(path.join(folder, "manifest.json"), "{not json", "utf-8");
  const kept = new Undo(folder, tmp);
  assert.throws(
    () => kept.restore(),
    (e) => e instanceof ValueError && e.message.includes("manifest.json"),
  );
});

test("test_signals_match_config_names_with_a_star_and_keep_case_on_every_platform", () => {
  const diff = (file: string) => [{ file, removed: ["a"], added: ["b"] }];
  assert.deepEqual(signals(diff("web/tsconfig.app.json")).held, [
    "edits check config: web/tsconfig.app.json (-1 +1)",
  ]);
  assert.deepEqual(signals(diff("Pyproject.toml")).held, []);
});
