import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { JobView } from "../src/core/wire.ts";
import { reader, viewOf } from "../src/repo/widgets.ts";

const fixture = (name: string): string =>
  readFileSync(path.join(import.meta.dirname, "support", "fixtures", "widgets", name), "utf8");

const stat = (view: JobView | null, label: string): string | undefined =>
  view?.stats?.find((s) => s.label === label)?.value;

test("test_node_test_run_in_progress_has_a_meter_without_a_total", () => {
  const view = viewOf("node --test tests/aio.test.ts", fixture("node-running.txt"));
  assert.deepEqual(view?.meter, { label: "tests passed", done: 7, total: null });
  assert.equal(view?.glance, "tests passed 7");
  assert.equal(stat(view, "fail"), "0");
  assert.match(view?.stage ?? "", /^✔ /);
});

test("test_node_test_summary_gives_the_total_and_the_glance", () => {
  const view = viewOf("npm test", fixture("node-done.txt"));
  assert.deepEqual(view?.meter, { label: "tests passed", done: 15, total: 15 });
  assert.equal(view?.glance, "tests passed 15/15");
  assert.equal(stat(view, "fail"), "0");
  assert.equal(stat(view, "skipped"), undefined);
});

test("test_node_test_counts_fail_and_skip_and_leaves_suites_and_the_failing_list_out", () => {
  const text = fixture("node-fail.txt");
  const running = viewOf("npm test", text.split("ℹ tests")[0]);
  assert.deepEqual(running?.meter, { label: "tests passed", done: 2, total: null });
  assert.equal(stat(running, "fail"), "1");
  assert.equal(stat(running, "skipped"), "1");
  assert.match(running?.stage ?? "", /^✔ a Queue hands items out in order/);
  const done = viewOf("npm test", text);
  assert.deepEqual(done?.meter, { label: "tests passed", done: 2, total: 4 });
  assert.equal(stat(done, "fail"), "1");
  assert.equal(stat(done, "skipped"), "1");
});

test("test_node_test_summary_numbers_win_over_the_counted_lines", () => {
  const view = viewOf(
    "",
    "ℹ tests 5\nℹ suites 0\nℹ pass 3\nℹ fail 1\nℹ cancelled 0\nℹ skipped 1\n",
  );
  assert.deepEqual(view?.meter, { label: "tests passed", done: 3, total: 5 });
  assert.equal(stat(view, "fail"), "1");
  assert.equal(stat(view, "skipped"), "1");
});

test("test_node_test_is_recognised_by_its_output_without_a_command", () => {
  assert.equal(viewOf("", fixture("node-done.txt"))?.meter?.total, 15);
  assert.equal(viewOf("", fixture("node-running.txt"))?.meter?.done, 7);
});

test("test_pytest_verbose_run_in_progress", () => {
  const view = viewOf("python -m pytest -v", fixture("pytest-running.txt"));
  assert.deepEqual(view?.meter, { label: "tests passed", done: 3, total: null });
  assert.equal(stat(view, "failed"), "1");
  assert.equal(stat(view, "skipped"), "1");
  assert.equal(stat(view, "progress"), "45%");
  assert.match(view?.stage ?? "", /test_stream PASSED/);
});

test("test_pytest_summary_gives_the_total_and_ignores_the_short_summary_lines", () => {
  const view = viewOf("pytest", fixture("pytest-done.txt"));
  assert.deepEqual(view?.meter, { label: "tests passed", done: 120, total: 125 });
  assert.equal(view?.glance, "tests passed 120/125");
  assert.equal(stat(view, "failed"), "3");
  assert.equal(stat(view, "skipped"), "2");
  assert.equal(stat(view, "progress"), undefined);
});

test("test_pytest_dot_lines_and_quiet_summary", () => {
  const text = fixture("pytest-dots.txt");
  const running = viewOf("pytest", text.split("\n\n=")[0]);
  assert.deepEqual(running?.meter, { label: "tests passed", done: 8, total: null });
  assert.equal(stat(running, "failed"), "1");
  assert.equal(stat(running, "skipped"), "1");
  const done = viewOf("", text);
  assert.deepEqual(done?.meter, { label: "tests passed", done: 8, total: 10 });
});

test("test_tsc_counts_error_lines_and_found_overrides_the_count", () => {
  assert.equal(stat(viewOf("npx tsc --noEmit", fixture("tsc-errors.txt")), "TS errors"), "2");
  const pretty = viewOf("tsc --pretty", fixture("tsc-pretty.txt"));
  assert.equal(stat(pretty, "TS errors"), "2");
  assert.match(pretty?.stage ?? "", /error TS7006/);
  const over = "a.ts(1,1): error TS2322: x\nFound 3 errors in 2 files.\n";
  assert.equal(stat(viewOf("tsc", over), "TS errors"), "3");
  assert.equal(stat(viewOf("", over), "TS errors"), "3");
});

test("test_tsc_command_with_no_error_reads_zero", () => {
  const view = viewOf("npm run check", fixture("tsc-clean.txt"));
  assert.equal(stat(view, "TS errors"), "0");
  assert.equal(view?.glance, "TS errors 0");
  assert.equal(view?.meter, undefined);
});

test("test_biome_files_errors_and_warnings", () => {
  const clean = viewOf("npx --no-install biome check", fixture("biome-clean.txt"));
  assert.equal(stat(clean, "files"), "2");
  assert.equal(stat(clean, "errors"), undefined);
  assert.match(clean?.stage ?? "", /^Checked 2 files/);
  const bad = viewOf("npx --no-install biome check", fixture("biome-errors.txt"));
  assert.equal(stat(bad, "files"), "1");
  assert.equal(stat(bad, "errors"), "1");
  assert.equal(stat(bad, "warnings"), "1");
  assert.equal(viewOf("", fixture("biome-errors.txt"))?.stats?.length, 3);
});

test("test_ruff_all_passed_and_found_errors", () => {
  assert.equal(stat(viewOf("ruff check .", fixture("ruff-clean.txt")), "ruff errors"), "0");
  assert.equal(stat(viewOf("", fixture("ruff-clean.txt")), "ruff errors"), "0");
  assert.equal(stat(viewOf("ruff check .", fixture("ruff-errors.txt")), "ruff errors"), "2");
  const noCommand = viewOf("", fixture("ruff-errors.txt"));
  assert.equal(stat(noCommand, "ruff errors"), "2");
  assert.equal(stat(noCommand, "errors"), undefined);
  assert.equal(viewOf("ruff check .", "app/a.py:1:1: F401 x\n")?.stats?.[0]?.value, "1");
});

test("test_a_bare_found_line_with_no_known_cli_is_not_a_view", () => {
  assert.equal(viewOf("", "Found 2 errors.\n"), null);
});

test("test_eslint_problems_line", () => {
  const view = viewOf("npx eslint .", fixture("eslint.txt"));
  assert.equal(stat(view, "errors"), "2");
  assert.equal(stat(view, "warnings"), "1");
  assert.equal(viewOf("", fixture("eslint.txt"))?.stats?.length, 2);
});

test("test_vite_build_modules_and_built_in_glance", () => {
  const done = viewOf("npm run build", fixture("vite-done.txt"));
  assert.equal(stat(done, "modules"), "342");
  assert.equal(done?.glance, "built in 3.41s");
  assert.equal(done?.stage, "✓ built in 3.41s");
  const running = viewOf("vite build", fixture("vite-running.txt"));
  assert.equal(stat(running, "modules"), undefined);
  assert.equal(running?.stage, "transforming (12) src/office/city.ts");
  assert.equal(running?.glance, undefined);
});

test("test_a_combined_command_merges_into_one_view", () => {
  const command = "npm run check && npx --no-install biome check && npm test";
  const text = fixture("tsc-clean.txt") + fixture("biome-errors.txt") + fixture("node-done.txt");
  const view = viewOf(command, text);
  assert.deepEqual(
    view?.stats?.map((s) => `${s.label} ${s.value}`),
    ["TS errors 0", "files 1", "errors 1", "warnings 1", "fail 0"],
  );
  assert.deepEqual(view?.meter, { label: "tests passed", done: 15, total: 15 });
  assert.equal(view?.glance, "tests passed 15/15");
  // the same without the command: the output alone names every tool but tsc, which printed nothing
  const bare = viewOf("", fixture("biome-errors.txt") + fixture("node-done.txt"));
  assert.equal(stat(bare, "errors"), "1");
  assert.equal(stat(bare, "TS errors"), undefined);
});

test("test_a_combined_run_in_progress_shows_the_stage_of_the_latest_marking_tool", () => {
  const r = reader("npm run check && npx --no-install biome check && npm test");
  r.feed(fixture("tsc-clean.txt") + fixture("biome-clean.txt"));
  assert.match(r.view()?.stage ?? "", /^Checked 2 files/);
  assert.equal(r.view()?.meter, undefined);
  r.feed(fixture("node-running.txt"));
  const view = r.view();
  assert.equal(view?.meter?.done, 7);
  assert.equal(view?.meter?.total, null);
  assert.match(view?.stage ?? "", /^✔ /);
});

test("test_a_label_two_tools_share_is_prefixed_with_the_tool_and_a_label_used_once_is_not", () => {
  const view = viewOf(
    "npx --no-install biome check && npx eslint .",
    fixture("biome-errors.txt") + fixture("eslint.txt"),
  );
  assert.deepEqual(
    view?.stats?.map((s) => `${s.label} ${s.value}`),
    ["files 1", "biome errors 1", "biome warnings 1", "eslint errors 2", "eslint warnings 1"],
  );
  const alone = viewOf("npx eslint .", fixture("eslint.txt"));
  assert.deepEqual(
    alone?.stats?.map((s) => s.label),
    ["errors", "warnings"],
  );
});

test("test_stats_stop_at_six", () => {
  const text = [
    "a.ts(1,1): error TS2322: x",
    "Checked 4 files in 3ms.",
    "Found 1 error.",
    "Found 2 warnings.",
    "x.py:1:1: F401 y",
    "✖ 3 problems (2 errors, 1 warning)",
    "",
  ].join("\n");
  assert.equal(viewOf("", text)?.stats?.length, 6);
});

test("test_a_reader_gives_the_same_view_whatever_the_chunking", () => {
  const text = fixture("pytest-done.txt");
  const whole = reader("pytest");
  whole.feed(text);
  const bits = reader("pytest");
  for (let i = 0; i < text.length; i += 7) bits.feed(text.slice(i, i + 7));
  assert.deepEqual(bits.view(), whole.view());
});

test("test_a_reader_strips_colour_codes_and_carriage_returns", () => {
  const r = reader("npm test");
  r.feed("\u001b[32m✔ first (1ms)\u001b[0m\r\n✔ sec");
  r.feed("ond (2ms)\r\n");
  const view = r.view();
  assert.equal(view?.meter?.done, 2);
  assert.equal(view?.stage, "✔ second (2ms)");
  const progress = reader("vite build");
  progress.feed("transforming (3) a.ts\rtransforming (9) b.ts\r\n");
  assert.equal(progress.view()?.stage, "transforming (9) b.ts");
});

test("test_an_unknown_command_falls_back_to_a_line_count_and_the_last_line", () => {
  const r = reader("sleep 5 && echo hi");
  assert.deepEqual(r.view(), { stats: [{ label: "lines", value: "0" }], glance: "lines 0" });
  r.feed("one\ntwo\npart");
  assert.deepEqual(r.view(), {
    stats: [{ label: "lines", value: "3" }],
    glance: "lines 3",
    stage: "part",
  });
  r.feed("ial\n");
  assert.equal(r.view()?.stage, "partial");
  assert.equal(viewOf("sleep 5", "one\ntwo\n"), null);
});

test("test_the_module_is_pure", () => {
  const source = readFileSync(
    path.join(import.meta.dirname, "..", "src", "repo", "widgets.ts"),
    "utf8",
  );
  assert.doesNotMatch(source, /\bDate\b|\bperformance\b|from "node:|process\./);
});
