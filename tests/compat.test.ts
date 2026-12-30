import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  statSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  compareCodePoints,
  comparePaths,
  dayMonthTime,
  decimals,
  errorText,
  hourMinute,
  InvalidValueError,
  isDir,
  isFile,
  isOSError,
  isoDate,
  isoSeconds,
  MissingKeyError,
  networkFailureText,
  OperatingSystemError,
  pyDumps,
  pyG,
  pyRepr,
  pyReprJson,
  pyType,
  readJson,
  readText,
  relativeTo,
  resolveReal,
  sha256Hex,
  splitForMessages,
  splitLines,
  textOf,
  toInteger,
  which,
  writeJson,
} from "../src/std/compat.ts";
import { tmpDir } from "./support/helpers.ts";

function thrown(fn: () => unknown): unknown {
  try {
    fn();
  } catch (e) {
    return e;
  }
  throw new Error("did not throw");
}

test("test_errors_know_a_system_error_from_an_abort_or_a_url_error_and_carry_their_name_and_text", async () => {
  const ac = new AbortController();
  const pending = delay(1000, undefined, { signal: ac.signal });
  ac.abort();
  const abort = await pending.catch((e) => e);
  assert.equal((abort as { code?: string }).code, "ABORT_ERR");
  assert.equal(isOSError(abort), false);
  const url = thrown(() => new URL("x"));
  assert.equal((url as { code?: string }).code, "ERR_INVALID_URL");
  assert.equal(isOSError(url), false);

  const enoent = thrown(() => statSync(path.join(tmpDir(), "x")));
  assert.equal((enoent as { code?: string }).code, "ENOENT");
  assert.equal(isOSError(enoent), true);
  assert.equal(isOSError(new OperatingSystemError("x")), true);
  assert.equal(isOSError(new Error("x")), false);
  assert.equal(isOSError("ENOENT"), false);
  assert.equal(isOSError(null), false);
  assert.equal(isOSError(undefined), false);

  const v = new InvalidValueError("bad");
  assert.ok(v instanceof Error);
  assert.equal(v.name, "ValueError");
  assert.equal(v.message, "bad");
  assert.equal(new MissingKeyError("k").name, "KeyError");
  assert.ok(new OperatingSystemError("x") instanceof Error);

  assert.equal(errorText(new Error("boom")), "boom");
  assert.equal(errorText(new InvalidValueError("")), "");
  assert.equal(errorText("plain"), "plain");
  assert.equal(errorText(7), "7");
  assert.equal(errorText(null), "null");
  assert.equal(errorText(undefined), "undefined");

  // a network error's reason is the cause's text and never the URL; no cause: the error's own
  assert.equal(
    networkFailureText({ message: "fetch failed", cause: { message: "ECONNREFUSED" } }),
    "ECONNREFUSED",
  );
  assert.equal(networkFailureText(new Error("plain")), "plain");
  assert.equal(networkFailureText({ message: "m", cause: {} }), "m");
});

test("test_python_text_helpers_follow_python_on_lines_repr_str_int_and_order", () => {
  const LINES: [string, string[]][] = [
    ["a\r\nb\rc\u2028d\ne\n", ["a", "b", "c", "d", "e"]],
    ["a\n\n", ["a", ""]],
    ["", []],
    ["a\x85b\x1cc\fd\ve", ["a", "b", "c", "d", "e"]],
    ["\n", [""]],
    ["a", ["a"]],
    ["a\r\n\r\nb", ["a", "", "b"]],
    ["a\r\r\nb", ["a", "", "b"]],
    ["a\u2029b\x1dc\x1ed", ["a", "b", "c", "d"]],
    ["dòng một\r\ndòng hai", ["dòng một", "dòng hai"]],
  ];
  for (const [text, want] of LINES) assert.deepEqual(splitLines(text), want, JSON.stringify(text));

  const REPR: [string, string][] = [
    ["abc", "'abc'"],
    ["it's", `"it's"`],
    [`say "hi"`, `'say "hi"'`],
    [`it's "x"`, `'it\\'s "x"'`],
    ["a\nb\\c", "'a\\nb\\\\c'"],
    ["", "''"],
    ["a\tb\rc", "'a\\tb\\rc'"],
    ["tiếng Việt", "'tiếng Việt'"],
    ["😀", "'😀'"],
  ];
  for (const [s, want] of REPR) assert.equal(pyRepr(s), want, JSON.stringify(s));

  const JSONS: [unknown, string][] = [
    [null, "None"],
    [undefined, "None"],
    [true, "True"],
    [false, "False"],
    ["it's", `"it's"`],
    [3, "3"],
    [1.5, "1.5"],
    [[1, "a", null, [true]], "[1, 'a', None, [True]]"],
    [{ a: [], b: { c: "d" } }, "{'a': [], 'b': {'c': 'd'}}"],
    [[], "[]"],
    [{}, "{}"],
  ];
  for (const [v, want] of JSONS) assert.equal(pyReprJson(v), want, JSON.stringify(v));
  assert.equal(textOf("as is 'quoted'"), "as is 'quoted'");
  assert.equal(textOf(null), "None");
  assert.equal(textOf(["a"]), "['a']");
  const TYPES: [unknown, string][] = [
    [null, "NoneType"],
    [undefined, "NoneType"],
    [[], "list"],
    [{}, "dict"],
    [true, "bool"],
    [3, "int"],
    [3.5, "float"],
    ["x", "str"],
  ];
  for (const [v, want] of TYPES) assert.equal(pyType(v), want, JSON.stringify(v));

  const INTS: [unknown, number][] = [
    [" 12 ", 12],
    [3.9, 3],
    [-3.9, -3],
    [true, 1],
    [false, 0],
    ["+7", 7],
    ["-0", -0],
    ["\n42\t", 42],
    ["007", 7],
    [0, 0],
  ];
  for (const [v, want] of INTS) assert.equal(toInteger(v), want, JSON.stringify(v));
  for (const bad of ["1.5", "", " ", "1e3", "0x10", "1 2", "abc", "٣"]) {
    assert.ok(thrown(() => toInteger(bad)) instanceof InvalidValueError, JSON.stringify(bad));
  }
  assert.match(
    (thrown(() => toInteger("x")) as Error).message,
    /invalid literal for int\(\) with base 10: 'x'/,
  );
  for (const bad of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
    assert.ok(thrown(() => toInteger(bad)) instanceof InvalidValueError, String(bad));
  }
  for (const bad of [null, undefined, [], {}]) {
    assert.ok(thrown(() => toInteger(bad)) instanceof TypeError, JSON.stringify(bad));
  }
  assert.match((thrown(() => toInteger(null)) as Error).message, /not 'NoneType'/);

  assert.deepEqual(["b", "B", "a"].sort(compareCodePoints), ["B", "a", "b"]);
  assert.deepEqual(["é", "e", "z", "Z"].sort(compareCodePoints), ["Z", "e", "z", "é"]);
  assert.ok(compareCodePoints("\uFF5E", "😀") < 0); // U+FF5E < U+1F600, though UTF-16 units say otherwise
  assert.ok(compareCodePoints("😀", "\uFF5E") > 0);
  assert.ok(compareCodePoints("a", "b") < 0);
  assert.ok(compareCodePoints("a", "ab") < 0); // a prefix sorts first
  assert.equal(compareCodePoints("same", "same"), 0);
  assert.equal(compareCodePoints("", ""), 0);

  const abc = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
  assert.equal(sha256Hex("abc"), abc);
  assert.equal(sha256Hex(new TextEncoder().encode("abc")), abc);
  assert.equal(sha256Hex(""), "e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855");
  assert.notEqual(sha256Hex("é"), sha256Hex("e\u0301")); // bytes, not looks

  const names = ["b", "A", "a2", "C", "_x"];
  const want =
    process.platform === "win32" ? ["_x", "A", "a2", "b", "C"] : ["A", "C", "_x", "a2", "b"];
  assert.deepEqual([...names].sort(comparePaths), want);
  assert.equal(comparePaths("a", "a"), 0);
  assert.notEqual(comparePaths("A", "a"), 0); // a tie of the lower-cased falls back to the strings
});

test("test_fixed_and_pyG_round_like_python_an_exact_binary_tie_to_the_even_digit", () => {
  const FIXED: [number, number, string][] = [
    [2.5, 0, "2"],
    [3.5, 0, "4"],
    [0.5, 0, "0"],
    [1.5, 0, "2"],
    [-1.5, 0, "-2"],
    [2.4, 0, "2"],
    [2.6, 0, "3"],
    [0.125, 2, "0.12"],
    [0.375, 2, "0.38"],
    [2.675, 2, "2.67"], // not a tie in binary: below
    [0.165, 2, "0.17"],
    [1.2345, 3, "1.234"],
    [0.0625, 3, "0.062"],
    [-0.0625, 3, "-0.062"],
    [-0.0001, 2, "-0.00"], // the sign of a negative that rounds to zero stays
    [-0, 1, "-0.0"],
    [0, 2, "0.00"],
    [1234.5678, 2, "1234.57"],
    [-2.5, 0, "-2"],
    [5, 3, "5.000"],
    [1e-7, 3, "0.000"],
    [123456789.125, 2, "123456789.12"],
    [0.1, 25, "0.1000000000000000055511151"], // past 22 digits: the binary value as it is
  ];
  for (const [x, n, want] of FIXED) assert.equal(decimals(x, n), want, `fixed(${x}, ${n})`);
  assert.equal(decimals(Number.POSITIVE_INFINITY, 2), "Infinity");
  assert.equal(decimals(Number.NaN, 2), "NaN");
  assert.equal(decimals(2 ** 53, 1), "9007199254740992.0");

  const G: [number, string][] = [
    [2.5, "2.5"],
    [150, "150"],
    [1234567, "1.23457e+06"],
    [0.00001, "1e-05"],
    [-187.3125, "-187.312"], // an exact tie in plain notation goes to even
    [187.3125, "187.312"],
    [0, "0"],
    [100000, "100000"],
    [999999.5, "1e+06"],
    [0.0001, "0.0001"],
    [123456, "123456"],
    [1.5e-10, "1.5e-10"],
    [1e100, "1e+100"],
    [-0.5, "-0.5"],
  ];
  for (const [x, want] of G) assert.equal(pyG(x), want, `pyG(${x})`);
});

test("test_date_helpers_format_a_fixed_moment_in_local_time", () => {
  const d = new Date(2026, 0, 5, 7, 3, 9); // local time: 5 Jan 2026 07:03:09
  assert.equal(isoDate(d), "2026-01-05");
  assert.equal(hourMinute(d), "07:03");
  assert.equal(dayMonthTime(d), "05/01 07:03");
  const late = new Date(2026, 11, 31, 23, 59, 59, 999);
  assert.equal(isoDate(late), "2026-12-31");
  assert.equal(hourMinute(late), "23:59");
  assert.equal(dayMonthTime(late), "31/12 23:59");
  assert.equal(isoSeconds(new Date(2026, 10, 20, 11, 55, 47)), "2026-11-20T11:55:47");
  assert.equal(isoSeconds(new Date(2026, 0, 2, 3, 4, 5, 999)), "2026-01-02T03:04:05");
  assert.equal(isoSeconds(new Date(2026, 0, 1, 0, 0, 0)), "2026-01-01T00:00:00"); // midnight
  assert.match(isoSeconds(), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/);
});

test("test_json_dumps_and_pieces_write_what_python_and_the_chat_apps_expect", () => {
  assert.equal(
    pyDumps({ a: 1, b: [1, 2], c: { d: null } }),
    '{"a": 1, "b": [1, 2], "c": {"d": null}}',
  );
  assert.equal(pyDumps([]), "[]");
  assert.equal(pyDumps({}), "{}");
  assert.equal(pyDumps("tiếng Việt é"), '"tiếng Việt é"'); // not ASCII-escaped
  assert.equal(pyDumps({ a: undefined, b: 1 }), '{"b": 1}'); // undefined is left out
  assert.equal(pyDumps(undefined), "null");
  assert.equal(
    pyDumps({ a: [1, { b: 2 }], c: [] }, 2),
    '{\n  "a": [\n    1,\n    {\n      "b": 2\n    }\n  ],\n  "c": []\n}',
  );
  // a Map keeps its insertion order even when the keys look like numbers
  assert.equal(
    pyDumps(
      new Map<unknown, unknown>([
        ["2", 1],
        ["1", 2],
      ]),
    ),
    '{"2": 1, "1": 2}',
  );
  assert.equal(pyDumps(new Map()), "{}");

  assert.deepEqual(splitForMessages("short", 10), ["short"]);
  assert.deepEqual(splitForMessages("", 10), []);
  assert.deepEqual(splitForMessages("   ", 5), []); // only blanks: nothing to send
  assert.deepEqual(splitForMessages("   \n  ", 3), ["   "]); // blanks cut off a longer text are kept, the blank tail is not
  assert.deepEqual(splitForMessages("abcdefghij", 5), ["abcde", "fghij"]);
  assert.deepEqual(splitForMessages("abcde", 5), ["abcde"]); // exactly the limit: one piece
  assert.deepEqual(splitForMessages("abcdef", 5), ["abcde", "f"]);
  assert.deepEqual(splitForMessages("aaaa\nbbbb\ncccc", 10), ["aaaa\nbbbb\n", "cccc"]); // cut at a line end
  assert.deepEqual(splitForMessages("a\nbbbbbbbbbbbb", 8), ["a\nbbbbbb", "bbbbbb"]); // the line end is too early: cut at the limit
  assert.deepEqual(splitForMessages("ab😀cd", 3), ["ab", "😀c", "d"]); // never inside a surrogate pair
  assert.equal(splitForMessages("x".repeat(25), 10).join(""), "x".repeat(25));
});

test("test_file_helpers_resolve_classify_read_and_write_paths_as_python_does", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "compat-"));
  try {
    const real = resolveReal(dir);
    mkdirSync(path.join(dir, "d"));
    assert.equal(
      resolveReal(path.join(dir, "d", "no", "such")),
      path.join(real, "d", "no", "such"),
    );
    assert.equal(resolveReal(path.join(dir, "d", "..", "d")), path.join(real, "d")); // dots folded
    let linked = true;
    try {
      symlinkSync(path.join(dir, "d"), path.join(dir, "ln"), "junction");
    } catch {
      linked = false;
    }
    if (linked) assert.equal(resolveReal(path.join(dir, "ln", "x")), path.join(real, "d", "x"));

    const file = path.join(dir, "f.txt");
    writeFileSync(file, "x");
    assert.deepEqual([isFile(file), isDir(file)], [true, false]);
    assert.deepEqual([isFile(dir), isDir(dir)], [false, true]);
    assert.deepEqual([isFile(path.join(dir, "no")), isDir(path.join(dir, "no"))], [false, false]);
    assert.deepEqual([isFile(path.join(file, "x")), isDir(path.join(file, "x"))], [false, false]); // under a file

    const md = path.join(dir, "a.md");
    writeFileSync(md, "a\r\nb\rc\n\r\nd");
    assert.equal(readText(md), "a\nb\nc\n\nd");
    writeFileSync(md, "");
    assert.equal(readText(md), "");

    // JSON: a fallback for no file, the file's name in the error of a broken one
    const json = path.join(dir, "inbox.json");
    assert.deepEqual(readJson(json, { a: 1 }), { a: 1 });
    writeFileSync(json, '{"a": 1,}');
    assert.throws(
      () => readJson(json, {}),
      (e) => e instanceof InvalidValueError && e.message.startsWith(`${json}: `),
    );
    writeFileSync(json, "");
    assert.throws(() => readJson(json, {}), InvalidValueError); // an empty file is broken, not absent
    writeFileSync(json, '{"a": 2}');
    assert.deepEqual(readJson(json, {}), { a: 2 });
    assert.throws(() => readJson(dir, {}), /EISDIR|EPERM|EACCES/); // another failure is not the fallback

    // writeJson: folders made, two-space indent and a final newline, no temp file left behind
    const out = path.join(dir, "n", "m", "out.json");
    writeJson(out, { a: [1], tiếng: "Việt" });
    assert.equal(readFileSync(out, "utf-8"), '{\n  "a": [\n    1\n  ],\n  "tiếng": "Việt"\n}\n');
    writeJson(out, { b: 2 });
    assert.deepEqual(readJson(out, null), { b: 2 });
    assert.deepEqual(readdirSync(path.dirname(out)), ["out.json"]);
    if (process.platform !== "win32") {
      writeJson(out, {}, { mode: 0o600 });
      assert.equal(statSync(out).mode & 0o777, 0o600);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }

  const root = path.resolve("a", "repo");
  assert.equal(relativeTo(root, path.join(root, "x", "y.ts")), "x/y.ts");
  assert.equal(relativeTo(root, root), ".");
  assert.equal(relativeTo(root, path.resolve("a", "other")), null);
  assert.equal(relativeTo(root, path.resolve("a", "repo-sibling", "x")), null); // a prefix is not inside
  assert.equal(relativeTo(root, path.resolve("a")), null); // the parent
  assert.equal(relativeTo(root, path.join(root, "..", "repo", "z")), "z");

  assert.notEqual(which("node"), null);
  assert.equal(which("no-such-command-luxebots"), null);
  assert.equal(which(path.join(tmpDir(), "no-such-file")), null); // a path: looked at as it is
  assert.equal(which(process.execPath), process.execPath); // a path to a real file
});
