import assert from "node:assert/strict";
import { test } from "node:test";
import { Bridge, toolkit } from "../src/ui/editor_tools.ts";

test("test_the_editor_lends_reads_to_run_together_and_edits_one_call_at_a_time", () => {
  // The editor's read tools are lent read-only, so Claude Code runs a message's reads at
  // once and they reach VS Code in one response. Edits and the terminal run one call at a
  // time, and Copilot's batch edit tools are never lent: writes go one by one.
  const names = [
    "read_file",
    "grep_search",
    "list_dir",
    "get_errors",
    "replace_string_in_file",
    "multi_replace_string_in_file",
    "apply_patch",
    "create_file",
    "run_in_terminal",
  ];
  const offered = names.map((n) => ({ type: "function", function: { name: n, parameters: {} } }));
  const kit = toolkit(new Bridge(), offered, "mcp");
  assert.ok(kit !== null);
  assert.deepEqual(Object.fromEntries(kit.functions.map((f) => [f.name, f.read_only])), {
    read_file: true,
    grep_search: true,
    list_dir: true,
    get_errors: true,
    replace_string_in_file: false,
    create_file: false,
    run_in_terminal: false,
  });
});
