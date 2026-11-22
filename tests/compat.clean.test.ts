import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { test } from "node:test";
import { setTimeout as delay } from "node:timers/promises";
import {
  byCodePoint,
  dayMonthTime,
  errorText,
  hourMinute,
  isDir,
  isFile,
  isOSError,
  isoDate,
  OSError,
  pyInt,
  pyRepr,
  readText,
  resolveReal,
  splitLines,
  ValueError,
} from "../src/compat.ts";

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
