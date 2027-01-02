import assert from "node:assert/strict";
import { test } from "node:test";
import {
  CHECKS_FILE,
  checksFileIn,
  checksText,
  checkVerdict,
  Flow,
  fnmatch,
  GATES,
  gateKey,
  gateOfKey,
  HoldRules,
  STEPS,
  selfPass,
  signals,
} from "../src/core/flow.ts";
import type { FileDiff } from "../src/std/difflib.ts";
import { redactTokens, TOKEN_PREFIXES } from "../src/std/redact.ts";

test("test_fnmatch_follows_python_and_a_change_gate_path_works_by_name_or_by_path", () => {
  const FNMATCH: [string, string, boolean, boolean][] = [
    ["a.py", "[ab].py", false, true],
    ["c.py", "[ab].py", false, false],
    ["b.py", "[!a].py", false, true],
    ["a.py", "[!a].py", false, false],
    ["].py", "[]].py", false, true],
    ["a.py", "[]].py", false, false],
    ["README.MD", "readme.*", true, true],
    ["README.MD", "readme.*", false, false],
    ["a/b.py", "*.py", false, true],
    ["a.py", "?.py", false, true],
    ["ab.py", "?.py", false, false],
    ["", "*", false, true],
    ["", "?", false, false],
    ["a[b", "a[b", false, true],
    ["a.b", "a.b", false, true],
    ["axb", "a.b", false, false],
    ["a+b(1)", "a+b(1)", false, true],
    ["a\nb", "a*b", false, true],
    ["a^b", "a[^]b", false, true],
    ["tệp.ts", "t?p.ts", false, true],
    ["TỆP.TS", "tệp.ts", true, true],
    ["a-z", "[a-]-z", false, true],
    ["m", "[a-z]", false, true],
    ["5", "[a-z]", false, false],
    ["a\\b", "a\\b", false, true],
  ];
  for (const [name, pattern, ignoreCase, want] of FNMATCH) {
    assert.equal(
      fnmatch(name, pattern, { ignoreCase }),
      want,
      `${JSON.stringify(name)} ~ ${pattern}`,
    );
  }
  assert.throws(() => fnmatch("x", "[z-a]"), SyntaxError);

  const held = (patterns: string[], files: string[], max: number | null = null): string[] =>
    new HoldRules(patterns, max).reasonsToHold(files);
  assert.deepEqual(
    held(["*.env"], ["a/b/prod.env", "c.txt"]),
    ["touches a/b/prod.env (*.env)"],
    "no slash: the file's name, in any folder",
  );
  assert.deepEqual(held(["[ab].py"], ["x/a.py", "x/c.py"]), ["touches x/a.py ([ab].py)"]);
  assert.deepEqual(held(["a.py"], ["xa.py", "sub/a.py"]), ["touches sub/a.py (a.py)"]);
  assert.deepEqual(
    held(["auth/"], ["auth/x.ts", "src/auth/x.ts", "authx/y.ts"]),
    ["touches auth/x.ts (auth/)"],
    "a slash: the path from the root; a trailing slash is everything below",
  );
  assert.deepEqual(held(["migrations/**"], ["migrations/001/up.sql"]), [
    "touches migrations/001/up.sql (migrations/**)",
  ]);
  assert.deepEqual(held(["**/secrets/*"], ["secrets/a", "x/y/secrets/b"]), [
    "touches secrets/a (**/secrets/*)",
    "touches x/y/secrets/b (**/secrets/*)",
  ]);
  assert.deepEqual(held(["src/*.ts"], ["src/a.ts", "src/deep/b.ts", "other/src/c.ts"]), [
    "touches src/a.ts (src/*.ts)",
    "touches src/deep/b.ts (src/*.ts)",
  ]);
  assert.deepEqual(
    held(["auth/"], ["auth\\x.ts"]),
    ["touches auth\\x.ts (auth/)"],
    "a Windows separator",
  );
  assert.deepEqual(
    held(["a/", "*.env"], ["a/p.env"]),
    ["touches a/p.env (a/)"],
    "the first pattern that hits",
  );
  assert.deepEqual(held([], ["a", "b"], 2), [], "how many files, at the limit and one past it");
  assert.deepEqual(held([], ["a", "b", "c"], 2), ["changes 3 files (more than 2)"]);
  assert.deepEqual(held(["a"], ["a", "b", "c"], 2), [
    "touches a (a)",
    "changes 3 files (more than 2)",
  ]);
  assert.deepEqual(held([], [], 0), []);
  assert.deepEqual(held([], ["a"], 0), ["changes 1 files (more than 0)"]);
  assert.deepEqual(held([], ["a", "b", "c"]), [], "no limit");
  assert.deepEqual(new HoldRules().reasonsToHold(["a"]), []);
});

test("test_redactTokens_replaces_each_known_token_with_the_run_after_its_prefix_and_nothing_else", () => {
  for (const prefix of Object.values(TOKEN_PREFIXES).flat()) {
    assert.equal(redactTokens(`key ${prefix}ab_C-9 here`), "key [redacted] here", prefix);
    assert.equal(redactTokens(prefix), "[redacted]", prefix);
  }
  const CASES: [string, string][] = [
    ["a ghp_x1, b glpat-y2.", "a [redacted], b [redacted]."],
    ["fix the login (sk is short) and gh_pages", "fix the login (sk is short) and gh_pages"],
    ["", ""],
    ["AKIAIOSFODNN7EXAMPLE and AKIAIOSFODNN7EXAMPLE", "[redacted] and [redacted]"],
    ["ghp_one ghp_two", "[redacted] [redacted]"],
    ["Authorization: sk-ant-api03-abc_DEF-123\nnext line", "Authorization: [redacted]\nnext line"],
    ["xoxb-1-2-abc", "[redacted]"],
    ["tiếng Việt AIzaSyA-b_c1 xong", "tiếng Việt [redacted] xong"],
    ["SK-ANT-x", "SK-ANT-x"],
    ["AIza", "[redacted]"],
  ];
  for (const [input, want] of CASES) assert.equal(redactTokens(input), want, JSON.stringify(input));
});

test("test_a_flow_its_check_results_and_a_changes_self_pass_are_said_and_judged_as_documented", () => {
  assert.equal(new Flow().toString(), `${STEPS.join(" → ")}; a human signs at ${GATES.join(", ")}`);
  assert.equal(
    new Flow(["plan", "code"], ["plan"], "an urgent small fix").toString(),
    "plan → code; a human signs at plan (an urgent small fix)",
  );
  assert.deepEqual(new Flow().steps, ["spec", "plan", "code", "qa", "security"]);
  assert.deepEqual(new Flow().gates, ["spec", "plan", "change", "bugs", "done"]);

  assert.deepEqual([true, false, null].map(checkVerdict), ["passed", "FAILED", "not run"]);
  assert.equal(
    checksText([
      { name: "tests", ok: true, output: "ignored when it passed" },
      { name: "lint", ok: false, output: "a.ts:1 bad\r\nb.ts:2 worse\n" },
      { name: "build", ok: null, output: "no such program" },
      { name: "types", ok: false, output: "" },
    ]),
    "- tests: passed\n- lint: FAILED\n  a.ts:1 bad\n  b.ts:2 worse\n- build: not run\n  no such program\n- types: FAILED",
  );
  assert.equal(checksText([]), "");

  const green = [
    { name: "tests", ok: true, output: "" },
    { name: "lint", ok: true, output: "" },
  ];
  const red = [...green, { name: "types", ok: false, output: "" }];
  const unrun = [...green, { name: "build", ok: null, output: "" }];
  const judged = (o: Partial<Parameters<typeof selfPass>[0]>): ReturnType<typeof selfPass> =>
    selfPass({ changed: true, results: green, autoApprove: true, keepsGate: true, held: [], ...o });
  const SELF: [Partial<Parameters<typeof selfPass>[0]>, ReturnType<typeof selfPass>][] = [
    [{}, { ground: "checks", reason: "checks passed: tests, lint", pass: true }],
    [
      { held: ["touches a"] },
      { ground: "checks", reason: "checks passed: tests, lint", pass: false },
    ],
    [{ autoApprove: false }, { ground: null, reason: "", pass: false }],
    [{ results: red }, { ground: null, reason: "", pass: false }],
    [{ results: unrun }, { ground: null, reason: "", pass: false }],
    [{ changed: false }, { ground: null, reason: "", pass: false }],
    [
      { changed: false, keepsGate: false },
      { ground: null, reason: "", pass: false },
    ],
    [
      { keepsGate: false, autoApprove: false },
      { ground: "flow", reason: "", pass: true },
    ],
    [
      { keepsGate: false, results: [] },
      { ground: "flow", reason: "", pass: true },
    ],
    [
      { keepsGate: false, results: red },
      { ground: null, reason: "", pass: false },
    ],
    [
      { keepsGate: false, results: unrun },
      { ground: null, reason: "", pass: false },
    ],
    [
      { keepsGate: false, held: ["x"] },
      { ground: "checks", reason: "checks passed: tests, lint", pass: false },
    ],
    [
      { keepsGate: false, autoApprove: false, held: ["x"] },
      { ground: "flow", reason: "", pass: false },
    ],
    [{ results: [] }, { ground: null, reason: "", pass: false }],
  ];
  for (const [over, want] of SELF) assert.deepEqual(judged(over), want, JSON.stringify(over));

  assert.equal(gateKey("spec", null), "gate:spec:", "the keys of a gate slip and the checks file");
  assert.equal(gateKey("change", "t1"), "gate:change:t1");
  const KEYS: [string, [string, string | null] | null][] = [
    ["gate:spec:", ["spec", null]],
    ["gate:change:t1", ["change", "t1"]],
    ["gate:bugs:a:b", ["bugs", "a:b"]],
    ["gate:bugs:a\nb", ["bugs", "a\nb"]],
    ["change:7", null],
    ["tool:c1", null],
    ["gate:", null],
    ["", null],
    ["xgate:spec:", null],
  ];
  for (const [key, want] of KEYS)
    assert.deepEqual(
      gateOfKey(key),
      want && { gate: want[0], taskId: want[1] },
      JSON.stringify(key),
    );
  for (const [gate, id] of [
    ["done", null],
    ["plan", "x:y"],
  ] as const) {
    assert.deepEqual(
      gateOfKey(gateKey(gate, id)),
      { gate, taskId: id },
      "a key reads back as made",
    );
  }

  assert.equal(CHECKS_FILE, ".luxebots/checks.toml");
  assert.equal(checksFileIn(["a.ts", ".luxebots/checks.toml"]), CHECKS_FILE);
  assert.equal(checksFileIn([".LuxeBots\\Checks.toml"]), CHECKS_FILE, "any case, either separator");
  assert.equal(
    checksFileIn([
      "sub/.luxebots/checks.toml",
      "luxebots/checks.toml",
      ".luxebots/checks.toml.bak",
    ]),
    null,
  );
  assert.equal(checksFileIn([]), null);
});

test("test_signals_hold_a_change_that_edits_tests_or_config_or_silences_a_check_and_hint_at_added_tests", () => {
  const fileDiff = (file: string, added: string[] = [], removed: string[] = []): FileDiff => ({
    file,
    added,
    removed,
  });
  assert.deepEqual(
    signals([fileDiff("tests/a.test.ts", ["x"], ["y"])]),
    {
      held: ["edits tests: tests/a.test.ts (-1 +1)"],
      hints: [],
    },
    "an existing test changed (a line removed) is held; only added lines is a hint",
  );
  assert.deepEqual(signals([fileDiff("tests/a.test.ts", ["x", "y"])]), {
    held: [],
    hints: ["adds tests: tests/a.test.ts (+2)"],
  });
  assert.deepEqual(signals([fileDiff("tests/a.test.ts")]), { held: [], hints: [] });
  for (const file of [
    "test/a.py",
    "pkg/tests/a.py",
    "src/__tests__/a.ts",
    "spec/a.rb",
    "test_a.py",
    "pkg/conftest.py",
    "a_test.go",
    "web/src/a.spec.ts",
    "x/ép.test.ts",
  ]) {
    assert.equal(signals([fileDiff(file, ["x"], ["y"])]).held.length, 1, file);
  }
  for (const file of ["src/attest.ts", "src/contest/a.ts", "src/latest.py", "testing.md"]) {
    assert.deepEqual(signals([fileDiff(file, ["x"], ["y"])]), { held: [], hints: [] }, file);
  }

  assert.deepEqual(
    signals([fileDiff("web/tsconfig.app.json", ["x"])]).held,
    ["edits check config: web/tsconfig.app.json (-0 +1)"],
    "check config, by name and in any folder; case-sensitive",
  );
  assert.equal(signals([fileDiff("biome.jsonc", [], ["x"])]).held.length, 1);
  assert.equal(signals([fileDiff(".eslintrc.cjs", ["x"])]).held.length, 1);
  assert.equal(signals([fileDiff("Pyproject.toml", ["x"])]).held.length, 0);
  assert.equal(signals([fileDiff("pyproject.toml")]).held.length, 0, "nothing changed in it");

  const SILENCERS = [
    "x = 1  # noqa",
    "y: int = f()  # type: ignore",
    "// eslint-disable-next-line",
    "// biome-ignore lint/suspicious/noExplicitAny: x",
    "// oxlint-disable-next-line",
    "// @ts-ignore",
    "// @ts-expect-error",
    "it.skip('a', () => {})",
    "describe.skip('a', () => {})",
    "xit('a')",
    "xdescribe('a')",
    "@pytest.mark.skip",
    "@pytest.mark.xfail",
    "#[allow(dead_code)]",
    "@SuppressWarnings",
    "@Disabled",
    "// nolint",
    "# pragma: no cover",
  ];
  for (const line of SILENCERS) {
    assert.deepEqual(
      signals([fileDiff("src/a.ts", [line])]).held,
      [`silences a check: src/a.ts: ${line}`],
      line,
    );
  }
  for (const line of [
    "const skip = true",
    "this.skipped()",
    "exit('a')",
    "@DisabledX",
    "it.skipper()",
    "// a note",
  ]) {
    assert.deepEqual(signals([fileDiff("src/a.ts", [line])]).held, [], line);
  }
  const many = signals([
    fileDiff(
      "src/a.ts",
      [..."abcdefgh"].map((c) => `// @ts-ignore ${c}`),
    ),
  ]);
  assert.equal(many.held.length, 6);
  assert.equal(many.held.at(-1), "...and 3 more silenced");
  assert.equal(
    signals([fileDiff("a.ts", [`// noqa ${"x".repeat(200)}`])]).held[0]?.length,
    "silences a check: a.ts: ".length + 120,
  );
  assert.deepEqual(signals([]), { held: [], hints: [] });
});
