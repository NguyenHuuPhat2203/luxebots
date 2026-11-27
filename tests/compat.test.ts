import assert from "node:assert/strict";
import {
  mkdirSync,
  mkdtempSync,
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
  byCodePoint,
  comparePaths,
  dayMonthTime,
  errorText,
  fixed,
  hourMinute,
  isDir,
  isFile,
  isOSError,
  isoDate,
  isoSeconds,
  KeyError,
  OSError,
  pyG,
  pyInt,
  pyRepr,
  readJson,
  readText,
  relativeTo,
  resolveReal,
  sha256Hex,
  splitLines,
  ValueError,
  which,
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

test("test_is_os_error_is_false_for_abort_and_url_errors", async () => {
  const ac = new AbortController();
  const pending = delay(1000, undefined, { signal: ac.signal });
  ac.abort();
  const abort = await pending.catch((e) => e);
  assert.equal((abort as { code?: string }).code, "ABORT_ERR");
  assert.equal(isOSError(abort), false);
  const url = thrown(() => new URL("x"));
  assert.equal((url as { code?: string }).code, "ERR_INVALID_URL");
  assert.equal(isOSError(url), false);
});

test("test_is_os_error_is_true_for_system_errors_and_os_error", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "compat-"));
  try {
    const enoent = thrown(() => statSync(path.join(dir, "x")));
    assert.equal((enoent as { code?: string }).code, "ENOENT");
    assert.equal(isOSError(enoent), true);
    assert.equal(isOSError(new OSError("x")), true);
    assert.equal(isOSError(new Error("x")), false);
    assert.equal(isOSError("ENOENT"), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("test_split_lines_follows_python_splitlines", () => {
  assert.deepEqual(splitLines("a\r\nb\rc\u2028d\ne\n"), ["a", "b", "c", "d", "e"]);
  assert.deepEqual(splitLines("a\n\n"), ["a", ""]);
  assert.deepEqual(splitLines(""), []);
  assert.deepEqual(splitLines("a\x85b\x1cc\fd\ve"), ["a", "b", "c", "d", "e"]);
});

test("test_py_repr_quotes_like_python", () => {
  assert.equal(pyRepr("abc"), "'abc'");
  assert.equal(pyRepr("it's"), `"it's"`);
  assert.equal(pyRepr(`say "hi"`), `'say "hi"'`);
  assert.equal(pyRepr(`it's "x"`), `'it\\'s "x"'`);
  assert.equal(pyRepr("a\nb\\c"), "'a\\nb\\\\c'");
});

test("test_resolve_real_keeps_missing_tail", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "compat-"));
  try {
    const real = resolveReal(dir);
    mkdirSync(path.join(dir, "d"));
    assert.equal(
      resolveReal(path.join(dir, "d", "no", "such")),
      path.join(real, "d", "no", "such"),
    );
    let linked = true;
    try {
      symlinkSync(path.join(dir, "d"), path.join(dir, "ln"), "junction");
    } catch {
      linked = false;
    }
    if (linked) assert.equal(resolveReal(path.join(dir, "ln", "x")), path.join(real, "d", "x"));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("test_is_file_and_is_dir_tell_a_file_from_a_folder", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "compat-"));
  try {
    const file = path.join(dir, "f.txt");
    writeFileSync(file, "x");
    assert.deepEqual([isFile(file), isDir(file)], [true, false]);
    assert.deepEqual([isFile(dir), isDir(dir)], [false, true]);
    assert.deepEqual([isFile(path.join(dir, "no")), isDir(path.join(dir, "no"))], [false, false]);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("test_error_text_is_message_or_string", () => {
  assert.equal(errorText(new Error("boom")), "boom");
  assert.equal(errorText("plain"), "plain");
  assert.equal(errorText(7), "7");
});

test("test_date_helpers_format_a_fixed_moment", () => {
  const d = new Date(2026, 0, 5, 7, 3, 9); // local time: 5 Jan 2026 07:03:09
  assert.equal(isoDate(d), "2026-01-05");
  assert.equal(hourMinute(d), "07:03");
  assert.equal(dayMonthTime(d), "05/01 07:03");
});

test("test_py_int_reads_integers_as_python_does_and_refuses_the_rest", () => {
  assert.equal(pyInt(" 12 "), 12);
  assert.equal(pyInt(3.9), 3);
  assert.equal(pyInt(true), 1);
  assert.ok(thrown(() => pyInt("1.5")) instanceof ValueError);
  assert.ok(thrown(() => pyInt("")) instanceof ValueError);
  assert.ok(thrown(() => pyInt(null)) instanceof TypeError);
});

test("test_by_code_point_orders_by_code_point_not_locale", () => {
  assert.deepEqual(["b", "B", "a"].sort(byCodePoint), ["B", "a", "b"]);
});

test("test_by_code_point_puts_an_astral_character_after_one_in_the_top_of_the_bmp", () => {
  assert.ok(byCodePoint("\uFF5E", "😀") < 0); // U+FF5E < U+1F600, though UTF-16 units say otherwise
  assert.ok(byCodePoint("😀", "\uFF5E") > 0);
  assert.ok(byCodePoint("a", "b") < 0);
  assert.equal(byCodePoint("same", "same"), 0);
});

test("test_read_text_turns_crlf_and_lone_cr_into_lf", () => {
  const dir = mkdtempSync(path.join(tmpdir(), "luxebots-"));
  try {
    const file = path.join(dir, "a.md");
    writeFileSync(file, "a\r\nb\rc\n");
    assert.equal(readText(file), "a\nb\nc\n");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("test_isoSeconds_formats_local_time_as_YYYY_MM_DDTHH_MM_SS_with_no_zone", () => {
  assert.equal(isoSeconds(new Date(2026, 10, 20, 11, 55, 47)), "2026-11-20T11:55:47");
  assert.equal(isoSeconds(new Date(2026, 0, 2, 3, 4, 5, 999)), "2026-01-02T03:04:05");
  assert.match(isoSeconds(), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/);
});

test("test_sha256Hex_hashes_strings_UTF_8_and_bytes", () => {
  const abc = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
  assert.equal(sha256Hex("abc"), abc);
  assert.equal(sha256Hex(new TextEncoder().encode("abc")), abc);
});

test("test_which_finds_node_on_PATH_and_returns_null_for_a_missing_command", () => {
  const found = which("node");
  assert.notEqual(found, null);
  assert.equal(which("no-such-command-luxebots"), null);
});

test("test_fixed_rounds_half_to_even_like_Pythons_round_on_the_exact_binary_value", () => {
  assert.equal(fixed(2.5, 0), "2");
  assert.equal(fixed(3.5, 0), "4");
  assert.equal(fixed(0.5, 0), "0");
  assert.equal(fixed(1.5, 0), "2");
  assert.equal(fixed(-1.5, 0), "-2");
  assert.equal(fixed(2.4, 0), "2");
  assert.equal(fixed(2.6, 0), "3");
  assert.equal(fixed(0.125, 2), "0.12");
  assert.equal(fixed(0.375, 2), "0.38");
  assert.equal(fixed(2.675, 2), "2.67");
  assert.equal(fixed(0.165, 2), "0.17");
  assert.equal(fixed(1.2345, 3), "1.234");
  assert.equal(fixed(0.0625, 3), "0.062");
});

test("test_ValueError_and_KeyError_are_Errors_that_carry_their_own_name", () => {
  const v = new ValueError("bad");
  assert.ok(v instanceof Error);
  assert.equal(v.name, "ValueError");
  assert.equal(v.message, "bad");
  assert.equal(new KeyError("k").name, "KeyError");
});

test("test_isOSError_is_true_for_OSError_and_Node_system_errors_false_for_a_plain_Error", () => {
  assert.equal(isOSError(new OSError("x")), true);
  let fsError: unknown;
  try {
    readFileSync("D:/no/such/file/here");
  } catch (e) {
    fsError = e;
  }
  assert.equal(isOSError(fsError), true);
  assert.equal(isOSError(new Error("x")), false);
  assert.equal(isOSError("ENOENT"), false);
});

test("test_comparePaths_orders_like_sorted_paths_on_windows", () => {
  const names = ["b", "A", "a2", "C", "_x"];
  const want =
    process.platform === "win32" ? ["_x", "A", "a2", "b", "C"] : ["A", "C", "_x", "a2", "b"];
  assert.deepEqual([...names].sort(comparePaths), want);
});

test("test_fixed_is_Pythons_f_string_an_exact_binary_tie_goes_to_the_even_digit", () => {
  assert.equal(fixed(0.0625, 3), "0.062");
  assert.equal(fixed(0.125, 2), "0.12");
  assert.equal(fixed(2.5, 0), "2");
  assert.equal(fixed(-0.0625, 3), "-0.062");
  assert.equal(fixed(1.5, 0), "2");
});

test("test_pyG_is_Pythons_g_format_exponent_included", () => {
  assert.equal(pyG(2.5), "2.5");
  assert.equal(pyG(150), "150");
  assert.equal(pyG(1234567), "1.23457e+06");
  assert.equal(pyG(0.00001), "1e-05");
});

test("test_readJson_gives_the_fallback_for_no_file_and_names_the_file_when_it_is_broken", () => {
  const dir = tmpDir();
  assert.deepEqual(readJson(path.join(dir, "none.json"), { a: 1 }), { a: 1 });
  const file = path.join(dir, "inbox.json");
  writeFileSync(file, '{"a": 1,}');
  assert.throws(
    () => readJson(file, {}),
    (e) => e instanceof ValueError && e.message.startsWith(`${file}: `),
  );
  writeFileSync(file, '{"a": 2}');
  assert.deepEqual(readJson(file, {}), { a: 2 });
});

test("test_relativeTo_is_the_posix_path_inside_the_root_dot_for_the_root_null_outside", () => {
  const root = path.resolve("a", "repo");
  assert.equal(relativeTo(root, path.join(root, "x", "y.ts")), "x/y.ts");
  assert.equal(relativeTo(root, root), ".");
  assert.equal(relativeTo(root, path.resolve("a", "other")), null);
});

test("test_fixed_keeps_the_sign_of_a_negative_that_rounds_to_zero_pyG_rounds_an_exact_tie_to_even", () => {
  assert.equal(fixed(-0.0001, 2), "-0.00");
  assert.equal(pyG(-187.3125), "-187.312");
  assert.equal(pyG(187.3125), "187.312");
});
