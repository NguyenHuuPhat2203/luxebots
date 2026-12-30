import assert from "node:assert/strict";
import { test } from "node:test";
import { InvalidValueError } from "../src/std/errors.ts";
import { parseToml } from "../src/std/toml.ts";

test("test_toml_reads_everything_the_checks_file_uses", () => {
  const text = `# a comment
auto_approve_change = true   # trailing
[checks.tests]
run = ".venv/Scripts/python -m pytest -q"
timeout = 300
[checks.lint]
run = ["npm", "test"]
[staging]
run = 'npm run dev'
url = "http://127.0.0.1:5173"
env = { APP_USER = "test", "B-1" = 'x' }
[flows.hotfix]
about = "an urgent small fix"
steps = ["plan", "code", "qa"]
gates = [
  "plan", # why
  "done",
]
[change_gate]
paths = ["auth/", "migrations/**", ".env*"]
max_files = 10
`;
  assert.deepEqual(parseToml(text), {
    auto_approve_change: true,
    checks: {
      tests: { run: ".venv/Scripts/python -m pytest -q", timeout: 300 },
      lint: { run: ["npm", "test"] },
    },
    staging: {
      run: "npm run dev",
      url: "http://127.0.0.1:5173",
      env: { APP_USER: "test", "B-1": "x" },
    },
    flows: {
      hotfix: {
        about: "an urgent small fix",
        steps: ["plan", "code", "qa"],
        gates: ["plan", "done"],
      },
    },
    change_gate: { paths: ["auth/", "migrations/**", ".env*"], max_files: 10 },
  });
});

test("test_toml_reads_strings_numbers_booleans_dotted_keys_and_array_tables", () => {
  const strings = parseToml(
    [
      String.raw`a = "q\"b\\n\t\u00e9\U0001F600"`,
      String.raw`b = 'C:\path\n'`,
      'c = """',
      "one",
      "two \\",
      "   three" + '"""',
      "d = '''",
      String.raw`raw\n''' `,
      'e = """a""""',
      'f = "tiếng Việt \\u1EC7"',
      'g = "a\\nb\\r"',
      "h = ''",
      'i = """"""',
    ].join("\r\n"),
  );
  assert.equal(strings.a, 'q"b\\n\té😀');
  assert.equal(strings.b, "C:\\path\\n");
  assert.equal(strings.c, "one\ntwo three");
  assert.equal(strings.d, "raw\\n");
  assert.equal(strings.e, 'a"');
  assert.equal(strings.f, "tiếng Việt ệ");
  assert.equal(strings.g, "a\nb\r");
  assert.equal(strings.h, "");
  assert.equal(strings.i, "");

  const numbers = parseToml(
    `i = 1_000\nn = -5\nh = 0xFF\nf = 1.5e2\nz = +inf\nok = false\na.b.c = 1\n"q k" = 2\n[[step]]\nname = "x"\n[[step]]\nname = "y"\n[t.u]\nv = 1\n[t]\nw = 2\n`,
  );
  assert.deepEqual(numbers, {
    i: 1000,
    n: -5,
    h: 255,
    f: 150,
    z: Infinity,
    ok: false,
    a: { b: { c: 1 } },
    "q k": 2,
    step: [{ name: "x" }, { name: "y" }],
    t: { u: { v: 1 }, w: 2 },
  });

  assert.deepEqual(parseToml(""), {});
  assert.deepEqual(parseToml("# only a comment\n\n  \n"), {});
  assert.deepEqual(parseToml("a = 1"), { a: 1 });
  assert.deepEqual(parseToml("a = 1\r\nb = 2\r\n"), { a: 1, b: 2 });
  assert.deepEqual(parseToml('t = { x = 1, y = "two", z = [3] }\n'), {
    t: { x: 1, y: "two", z: [3] },
  });
  assert.deepEqual(parseToml("a = { }\nb = []\nc = [ [1, 2], [] ]\n"), {
    a: {},
    b: [],
    c: [[1, 2], []],
  });
  assert.deepEqual(parseToml("a = [\n 1,\n 2, # two\n]\n"), { a: [1, 2] });
  assert.deepEqual(parseToml("[a]\nx = 1\n[a.b]\ny = 2\n"), { a: { x: 1, b: { y: 2 } } });

  const proto = parseToml("[__proto__]\nx = 1\n");
  assert.equal(Object.getPrototypeOf(proto), Object.prototype);
  assert.deepEqual(Object.keys(proto), ["__proto__"]);
});

test("test_toml_a_syntax_error_is_a_value_error_with_its_line", () => {
  for (const [bad, line] of [
    ["a = 1\nb = \n", 2],
    ["a = 1\na = 2\n", 2],
    ["x = 1\n\n[t\n", 3],
    ['s = "open\n', 1],
    ["a = 1 b = 2\n", 1],
    ["[t]\nx = 1\n[t]\n", 3],
    ["a = [1, 2\n", 2],
    ["a = {x = 1,}\n", 1],
    ["a = 12abc\n", 1],
  ] as const) {
    assert.throws(
      () => parseToml(bad),
      (error) => error instanceof InvalidValueError && error.message.includes(`line ${line}`),
      JSON.stringify(bad),
    );
  }
});
