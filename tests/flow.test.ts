import assert from "node:assert/strict";
import { test } from "node:test";
import { fnmatch, HoldRules } from "../src/core/flow.ts";

test("test_a_bracket_set_in_a_change_gate_path_works_as_in_fnmatch_a_leading_bracket_included", () => {
  const held = (pattern: string, file: string) =>
    new HoldRules([pattern]).held([file]).length === 1;
  assert.ok(held("[ab].py", "a.py") && !held("[ab].py", "c.py"));
  assert.ok(held("[!a].py", "b.py") && !held("[!a].py", "a.py"));
  assert.ok(held("[]].py", "].py") && !held("[]].py", "a.py"));
});

test("test_fnmatch_keeps_the_case_rule_the_caller_asks_for", () => {
  assert.ok(fnmatch("README.MD", "readme.*", true));
  assert.ok(!fnmatch("README.MD", "readme.*", false));
  assert.ok(fnmatch("a/b.py", "*.py", false)); // * crosses folders
});
