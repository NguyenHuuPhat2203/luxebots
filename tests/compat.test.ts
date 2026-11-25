import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  comparePaths,
  fixed,
  isOSError,
  isoSeconds,
  KeyError,
  OSError,
  pyG,
  readJson,
  relativeTo,
  sha256Hex,
  ValueError,
  which,
} from "../src/compat.ts";
import { tmpDir } from "./helpers.ts";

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
