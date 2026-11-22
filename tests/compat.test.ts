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
  pyRound,
  readJson,
  relativeTo,
  sha256Hex,
  ValueError,
  which,
} from "../src/compat.ts";
import { tmpDir } from "./helpers.ts";

test("isoSeconds formats local time as YYYY-MM-DDTHH:MM:SS with no zone", () => {
  assert.equal(isoSeconds(new Date(2026, 10, 20, 11, 55, 47)), "2026-11-20T11:55:47");
  assert.equal(isoSeconds(new Date(2026, 0, 2, 3, 4, 5, 999)), "2026-01-02T03:04:05");
  assert.match(isoSeconds(), /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d$/);
});

test("sha256Hex hashes strings (UTF-8) and bytes", () => {
  const abc = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
  assert.equal(sha256Hex("abc"), abc);
  assert.equal(sha256Hex(new TextEncoder().encode("abc")), abc);
});

test("which finds node on PATH and returns null for a missing command", () => {
  const found = which("node");
  assert.notEqual(found, null);
  assert.equal(which("no-such-command-luxebots"), null);
});

test("pyRound rounds half to even like Python's round()", () => {
  assert.equal(pyRound(2.5), 2);
  assert.equal(pyRound(3.5), 4);
  assert.equal(pyRound(0.5), 0);
  assert.equal(pyRound(1.5), 2);
  assert.equal(pyRound(-0.5), -0);
  assert.equal(pyRound(-1.5), -2);
  assert.equal(pyRound(2.4), 2);
  assert.equal(pyRound(2.6), 3);
});

test("pyRound with digits rounds the exact binary value, half to even on exact ties", () => {
  assert.equal(pyRound(0.125, 2), 0.12);
  assert.equal(pyRound(0.375, 2), 0.38);
  assert.equal(pyRound(2.675, 2), 2.67);
  assert.equal(pyRound(0.165, 2), 0.17);
  assert.equal(pyRound(1.2345, 3), 1.234);
  assert.equal(pyRound(1250, -2), 1200);
  assert.equal(pyRound(1350, -2), 1400);
});

test("ValueError and KeyError are Errors that carry their own name", () => {
  const v = new ValueError("bad");
  assert.ok(v instanceof Error);
  assert.equal(v.name, "ValueError");
  assert.equal(v.message, "bad");
  assert.equal(new KeyError("k").name, "KeyError");
});

test("isOSError is true for OSError and Node system errors, false for a plain Error", () => {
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

test("comparePaths_orders_like_sorted_paths_on_windows", () => {
  const names = ["b", "A", "a2", "C", "_x"];
  const want =
    process.platform === "win32" ? ["_x", "A", "a2", "b", "C"] : ["A", "C", "_x", "a2", "b"];
  assert.deepEqual([...names].sort(comparePaths), want);
});

test("fixed is Python's f-string: an exact binary tie goes to the even digit", () => {
  assert.equal(fixed(0.0625, 3), "0.062");
  assert.equal(fixed(0.125, 2), "0.12");
  assert.equal(fixed(2.5, 0), "2");
  assert.equal(fixed(-0.0625, 3), "-0.062");
  assert.equal(fixed(1.5, 0), "2");
});

test("pyG is Python's :g, exponent included", () => {
  assert.equal(pyG(2.5), "2.5");
  assert.equal(pyG(150), "150");
  assert.equal(pyG(1234567), "1.23457e+06");
  assert.equal(pyG(0.00001), "1e-05");
});

test("readJson gives the fallback for no file and names the file when it is broken", () => {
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

test("relativeTo is the posix path inside the root, '.' for the root, null outside", () => {
  const root = path.resolve("a", "repo");
  assert.equal(relativeTo(root, path.join(root, "x", "y.ts")), "x/y.ts");
  assert.equal(relativeTo(root, root), ".");
  assert.equal(relativeTo(root, path.resolve("a", "other")), null);
});

test("fixed keeps the sign of a negative that rounds to zero; pyG rounds an exact tie to even", () => {
  assert.equal(fixed(-0.0001, 2), "-0.00");
  assert.equal(pyG(-187.3125), "-187.312");
  assert.equal(pyG(187.3125), "187.312");
});
