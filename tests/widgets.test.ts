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

test("test_node_test_output_gives_a_meter_the_counts_and_the_summary_wins_over_the_counted_lines", () => {
  const running = viewOf("node --test tests/aio.test.ts", fixture("node-running.txt"));
  assert.deepEqual(running?.meter, { label: "tests passed", done: 7, total: null });
  assert.equal(running?.glance, "tests passed 7");
  assert.equal(stat(running, "fail"), "0");
  assert.match(running?.stage ?? "", /^✔ /);

  const done = viewOf("npm test", fixture("node-done.txt"));
  assert.deepEqual(done?.meter, { label: "tests passed", done: 15, total: 15 });
  assert.equal(done?.glance, "tests passed 15/15");
  assert.equal(stat(done, "fail"), "0");
  assert.equal(stat(done, "skipped"), undefined);

  const text = fixture("node-fail.txt");
  const midway = viewOf("npm test", text.split("ℹ tests")[0]);
  assert.deepEqual(
    midway?.meter,
    { label: "tests passed", done: 2, total: null },
    "fail and skip are counted; suites and the failing list are not tests",
  );
  assert.equal(stat(midway, "fail"), "1");
  assert.equal(stat(midway, "skipped"), "1");
  assert.match(midway?.stage ?? "", /^✔ a Queue hands items out in order/);
  const failed = viewOf("npm test", text);
  assert.deepEqual(failed?.meter, { label: "tests passed", done: 2, total: 4 });
  assert.equal(stat(failed, "fail"), "1");
  assert.equal(stat(failed, "skipped"), "1");

  const summary = viewOf(
    "",
    "ℹ tests 5\nℹ suites 0\nℹ pass 3\nℹ fail 1\nℹ cancelled 0\nℹ skipped 1\n",
  );
  assert.deepEqual(summary?.meter, { label: "tests passed", done: 3, total: 5 });
  assert.equal(stat(summary, "fail"), "1");
  assert.equal(stat(summary, "skipped"), "1");

  assert.equal(
    viewOf("", fixture("node-done.txt"))?.meter?.total,
    15,
    "recognised by its output alone, a suite that opens and closes is no test, a line with no time is no test",
  );
  assert.equal(viewOf("", fixture("node-running.txt"))?.meter?.done, 7);
  const suites = viewOf(
    "node --test",
    "▶ a suite\n  ✔ inside one (1.5ms)\n  ✖ inside two (2ms)\n▶ a suite (3ms)\n﹣ skipped one # SKIP\n✔ test_tiếng_Việt (0.2ms)\n✔ no time here\n",
  );
  assert.deepEqual(suites?.meter, { label: "tests passed", done: 2, total: null });
  assert.equal(stat(suites, "fail"), "1");
  assert.equal(stat(suites, "skipped"), "1");
  assert.equal(suites?.stage, "✔ test_tiếng_Việt (0.2ms)");
  const crlf = viewOf("npm test", "\u001b[32m✔ one (1ms)\u001b[0m\r\n✔ two (2ms)\r\n");
  assert.equal(crlf?.meter?.done, 2, "CRLF endings and colour codes read like plain lines");
  assert.equal(
    viewOf("npm run test", "x")?.meter,
    undefined,
    "a command that names node with no output yet is still a node view",
  );
});

test("test_pytest_output_gives_a_meter_the_counts_and_the_summary_not_the_short_summary_lines", () => {
  const running = viewOf("python -m pytest -v", fixture("pytest-running.txt"));
  assert.deepEqual(running?.meter, { label: "tests passed", done: 3, total: null });
  assert.equal(stat(running, "failed"), "1");
  assert.equal(stat(running, "skipped"), "1");
  assert.equal(stat(running, "progress"), "45%");
  assert.match(running?.stage ?? "", /test_stream PASSED/);

  const done = viewOf("pytest", fixture("pytest-done.txt"));
  assert.deepEqual(done?.meter, { label: "tests passed", done: 120, total: 125 });
  assert.equal(done?.glance, "tests passed 120/125");
  assert.equal(stat(done, "failed"), "3");
  assert.equal(stat(done, "skipped"), "2");
  assert.equal(stat(done, "progress"), undefined);

  const dots = fixture("pytest-dots.txt");
  const midway = viewOf("pytest", dots.split("\n\n=")[0]);
  assert.deepEqual(midway?.meter, { label: "tests passed", done: 8, total: null });
  assert.equal(stat(midway, "failed"), "1");
  assert.equal(stat(midway, "skipped"), "1");
  assert.deepEqual(viewOf("", dots)?.meter, { label: "tests passed", done: 8, total: 10 });

  const errors = viewOf(
    "pytest",
    "=== 2 passed, 1 failed, 3 errors, 1 skipped, 1 xfailed in 0.50s ===\n",
  );
  assert.deepEqual(
    errors?.meter,
    { label: "tests passed", done: 2, total: 8 },
    "errors are their own count and the total adds every word of the summary",
  );
  assert.equal(stat(errors, "errors"), "3");
  assert.equal(stat(viewOf("pytest", "= 1 error in 0.10s =\n"), "errors"), "1");
  assert.equal(
    viewOf("", "5 passed in 0.10s\n"),
    null,
    "a quiet summary with no `=` is only a summary when the output is already pytest's",
  );
  assert.deepEqual(viewOf("pytest -q", "5 passed in 0.10s\n")?.meter, {
    label: "tests passed",
    done: 5,
    total: 5,
  });
  assert.equal(viewOf("pytest", "no tests ran in 0.01s\n")?.meter, undefined);
  assert.deepEqual(viewOf("", "=== test session starts ===\ntests/test_a.py ..F [100%]\n")?.meter, {
    label: "tests passed",
    done: 2,
    total: null,
  });
});

test("test_type_checkers_linters_and_builds_read_their_own_counts_and_a_bare_found_line_is_not_a_view", () => {
  assert.equal(
    stat(viewOf("npx tsc --noEmit", fixture("tsc-errors.txt")), "TS errors"),
    "2",
    "tsc: error lines counted, `Found N errors in` is the last word",
  );
  const pretty = viewOf("tsc --pretty", fixture("tsc-pretty.txt"));
  assert.equal(stat(pretty, "TS errors"), "2");
  assert.match(pretty?.stage ?? "", /error TS7006/);
  const over = "a.ts(1,1): error TS2322: x\nFound 3 errors in 2 files.\n";
  assert.equal(stat(viewOf("tsc", over), "TS errors"), "3");
  assert.equal(stat(viewOf("", over), "TS errors"), "3");
  assert.equal(
    stat(viewOf("tsc", "a.ts(1,1): error TS2322: x\nFound 1 error in a.ts:1\n"), "TS errors"),
    "1",
  );
  assert.equal(
    stat(viewOf("tsc", "a.ts(1,1): warning TS1: x\n"), "TS errors"),
    "0",
    "not an error line",
  );
  const clean = viewOf("npm run check", fixture("tsc-clean.txt"));
  assert.equal(stat(clean, "TS errors"), "0");
  assert.equal(clean?.glance, "TS errors 0");
  assert.equal(clean?.meter, undefined);

  const biomeClean = viewOf("npx --no-install biome check", fixture("biome-clean.txt"));
  assert.equal(stat(biomeClean, "files"), "2", "biome");
  assert.equal(stat(biomeClean, "errors"), undefined);
  assert.match(biomeClean?.stage ?? "", /^Checked 2 files/);
  const biomeBad = viewOf("npx --no-install biome check", fixture("biome-errors.txt"));
  assert.equal(stat(biomeBad, "files"), "1");
  assert.equal(stat(biomeBad, "errors"), "1");
  assert.equal(stat(biomeBad, "warnings"), "1");
  assert.equal(viewOf("", fixture("biome-errors.txt"))?.stats?.length, 3);
  assert.equal(
    stat(viewOf("npm run lint", "Checked 1 file in 3ms. No fixes applied.\n"), "files"),
    "1",
  );

  assert.equal(stat(viewOf("ruff check .", fixture("ruff-clean.txt")), "ruff errors"), "0", "ruff");
  assert.equal(stat(viewOf("", fixture("ruff-clean.txt")), "ruff errors"), "0");
  assert.equal(stat(viewOf("ruff check .", fixture("ruff-errors.txt")), "ruff errors"), "2");
  const noCommand = viewOf("", fixture("ruff-errors.txt"));
  assert.equal(stat(noCommand, "ruff errors"), "2");
  assert.equal(stat(noCommand, "errors"), undefined);
  assert.equal(viewOf("ruff check .", "app/a.py:1:1: F401 x\n")?.stats?.[0]?.value, "1");
  assert.equal(
    stat(
      viewOf("ruff check .", "a.py:1:1: F401 x\n[*] 3 fixable with the `--fix` option.\n"),
      "ruff errors",
    ),
    "1",
  );

  assert.equal(
    viewOf("", "Found 2 errors.\n"),
    null,
    "a bare `Found N errors.` with no known CLI says nothing",
  );

  const lint = viewOf("npx eslint .", fixture("eslint.txt"));
  assert.equal(stat(lint, "errors"), "2", "eslint");
  assert.equal(stat(lint, "warnings"), "1");
  assert.equal(viewOf("", fixture("eslint.txt"))?.stats?.length, 2);
  assert.equal(stat(viewOf("eslint .", "✖ 1 problem (1 error, 0 warnings)\n"), "errors"), "1");

  const built = viewOf("npm run build", fixture("vite-done.txt"));
  assert.equal(stat(built, "modules"), "342", "vite");
  assert.equal(built?.glance, "built in 3.41s");
  assert.equal(built?.stage, "✓ built in 3.41s");
  const building = viewOf("vite build", fixture("vite-running.txt"));
  assert.equal(stat(building, "modules"), undefined);
  assert.equal(building?.stage, "transforming (12) src/office/city.ts");
  assert.equal(building?.glance, undefined);
});

test("test_a_combined_command_merges_into_one_view_labels_shared_by_two_tools_carry_the_tool_and_stats_stop_at_six", () => {
  const command = "npm run check && npx --no-install biome check && npm test";
  const text = fixture("tsc-clean.txt") + fixture("biome-errors.txt") + fixture("node-done.txt");
  const view = viewOf(command, text);
  assert.deepEqual(
    view?.stats?.map((s) => `${s.label} ${s.value}`),
    ["TS errors 0", "files 1", "errors 1", "warnings 1", "fail 0"],
  );
  assert.deepEqual(view?.meter, { label: "tests passed", done: 15, total: 15 });
  assert.equal(view?.glance, "tests passed 15/15");
  const bare = viewOf("", fixture("biome-errors.txt") + fixture("node-done.txt"));
  assert.equal(
    stat(bare, "errors"),
    "1",
    "the same without the command: the output alone names every tool but tsc, which printed nothing",
  );
  assert.equal(stat(bare, "TS errors"), undefined);

  const combined = reader("npm run check && npx --no-install biome check && npm test");
  combined.feed(fixture("tsc-clean.txt") + fixture("biome-clean.txt"));
  assert.match(
    combined.view()?.stage ?? "",
    /^Checked 2 files/,
    "a run in progress shows the stage of the latest tool that marked one",
  );
  assert.equal(combined.view()?.meter, undefined);
  combined.feed(fixture("node-running.txt"));
  const running = combined.view();
  assert.equal(running?.meter?.done, 7);
  assert.equal(running?.meter?.total, null);
  assert.match(running?.stage ?? "", /^✔ /);

  const shared = viewOf(
    "npx --no-install biome check && npx eslint .",
    fixture("biome-errors.txt") + fixture("eslint.txt"),
  );
  assert.deepEqual(
    shared?.stats?.map((s) => `${s.label} ${s.value}`),
    ["files 1", "biome errors 1", "biome warnings 1", "eslint errors 2", "eslint warnings 1"],
  );
  assert.deepEqual(
    viewOf("npx eslint .", fixture("eslint.txt"))?.stats?.map((s) => s.label),
    ["errors", "warnings"],
  );

  const six = [
    "a.ts(1,1): error TS2322: x",
    "Checked 4 files in 3ms.",
    "Found 1 error.",
    "Found 2 warnings.",
    "x.py:1:1: F401 y",
    "✖ 3 problems (2 errors, 1 warning)",
    "",
  ].join("\n");
  assert.equal(viewOf("", six)?.stats?.length, 6);
});

test("test_a_reader_gives_the_same_view_whatever_the_chunking_cleans_the_terminal_and_falls_back_to_a_line_count", () => {
  const text = fixture("pytest-done.txt");
  const whole = reader("pytest");
  whole.feed(text);
  for (const size of [1, 3, 7, 64]) {
    const bits = reader("pytest");
    for (let i = 0; i < text.length; i += size) bits.feed(text.slice(i, i + size));
    assert.deepEqual(bits.view(), whole.view(), `chunks of ${size}`);
  }

  const chunked = reader("npm test");
  chunked.feed("\u001b[32m✔ first (1ms)\u001b[0m\r\n✔ sec");
  chunked.feed("ond (2ms)\r\n");
  assert.equal(chunked.view()?.meter?.done, 2);
  assert.equal(chunked.view()?.stage, "✔ second (2ms)");
  const progress = reader("vite build");
  progress.feed("transforming (3) a.ts\rtransforming (9) b.ts\r\n");
  assert.equal(progress.view()?.stage, "transforming (9) b.ts");

  const unknown = reader("sleep 5 && echo hi");
  assert.deepEqual(
    unknown.view(),
    { stats: [{ label: "lines", value: "0" }], glance: "lines 0" },
    "an unknown command: how many lines, and the last one (an unfinished line included)",
  );
  unknown.feed("one\ntwo\npart");
  assert.deepEqual(unknown.view(), {
    stats: [{ label: "lines", value: "3" }],
    glance: "lines 3",
    stage: "part",
  });
  unknown.feed("ial\n");
  assert.equal(unknown.view()?.stage, "partial");
  unknown.feed("\n   \n");
  assert.equal(unknown.view()?.stage, "partial", "blank lines do not replace the last line");
  assert.equal(unknown.view()?.stats?.[0]?.value, "5", "but each blank line is counted");
  assert.equal(viewOf("sleep 5", "one\ntwo\n"), null);
  assert.equal(viewOf("", ""), null);
  assert.equal(viewOf("", "  \n\n"), null);
  assert.equal(viewOf("npm test", "")?.meter, undefined);

  assert.equal(
    reader("x").view()?.stage,
    undefined,
    "a stage is cut at 200 characters, in code points of the text as written",
  );
  const long = reader("x");
  long.feed(`${"é".repeat(300)}\n`);
  assert.equal(long.view()?.stage?.length, 200);
  const big = reader("npm test");
  big.feed(Array.from({ length: 5000 }, (_, i) => `✔ t${i} (1ms)\n`).join(""));
  assert.equal(big.view()?.meter?.done, 5000, "a long run is read to its end");
});
