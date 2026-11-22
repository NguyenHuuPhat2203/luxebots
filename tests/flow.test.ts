import assert from "node:assert/strict";
import { test } from "node:test";
import { ChangeGate, fnmatch } from "../src/flow.ts";

test("a bracket set in a change_gate path works as in fnmatch, a leading ] included", () => {
  const held = (pattern: string, file: string) =>
    new ChangeGate([pattern]).held([file]).length === 1;
  assert.ok(held("[ab].py", "a.py") && !held("[ab].py", "c.py"));
  assert.ok(held("[!a].py", "b.py") && !held("[!a].py", "a.py"));
  assert.ok(held("[]].py", "].py") && !held("[]].py", "a.py"));
});

test("test_fnmatch_keeps_the_case_rule_the_caller_asks_for", () => {
  assert.ok(fnmatch("README.MD", "readme.*", true));
  assert.ok(!fnmatch("README.MD", "readme.*", false));
  assert.ok(fnmatch("a/b.py", "*.py", false)); // * crosses folders
});
