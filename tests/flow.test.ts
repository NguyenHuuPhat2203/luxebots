import assert from "node:assert/strict";
import { test } from "node:test";
import { fnmatch, HoldRules, redactTokens, TOKEN_PREFIXES } from "../src/core/flow.ts";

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

test("test_redactTokens_replaces_each_known_token_with_the_run_after_its_prefix", () => {
  for (const prefix of Object.values(TOKEN_PREFIXES).flat()) {
    assert.equal(redactTokens(`key ${prefix}ab_C-9 here`), "key [redacted] here", prefix);
  }
  assert.equal(redactTokens("a ghp_x1, b glpat-y2."), "a [redacted], b [redacted].");
});

test("test_redactTokens_leaves_text_without_a_token_as_it_is", () => {
  assert.equal(
    redactTokens("fix the login (sk is short) and gh_pages"),
    "fix the login (sk is short) and gh_pages",
  );
});
