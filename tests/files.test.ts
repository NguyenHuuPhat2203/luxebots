import assert from "node:assert/strict";
import { mkdirSync, readdirSync, realpathSync, symlinkSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { resolveReal, writeTextAtomic } from "../src/std/files.ts";
import { temporaryFolder } from "./support/helpers.ts";

function linkOrSkip(target: string, link: string, skip: (reason: string) => void): boolean {
  try {
    symlinkSync(target, link, process.platform === "win32" ? "junction" : "dir");
    return true;
  } catch {
    skip("this platform cannot make a link here");
    return false;
  }
}

test("test_a_link_to_what_does_not_exist_resolves_to_where_it_points", (context) => {
  const root = realpathSync.native(temporaryFolder());
  const outside = path.join(realpathSync.native(temporaryFolder()), "not-there-yet");
  const inside = path.join(root, "notes");
  if (!linkOrSkip(outside, inside, (reason) => context.skip(reason))) return;
  assert.equal(resolveReal(inside), outside);
  assert.equal(resolveReal(path.join(inside, "new.txt")), path.join(outside, "new.txt"));
});

test("test_links_that_point_at_each_other_are_refused", (context) => {
  const root = temporaryFolder();
  const [first, second] = [path.join(root, "first"), path.join(root, "second")];
  if (!linkOrSkip(second, first, (reason) => context.skip(reason))) return;
  symlinkSync(first, second, process.platform === "win32" ? "junction" : "dir");
  assert.throws(() => resolveReal(first), /too many symbolic links/);
});

test("test_a_write_whose_rename_fails_leaves_no_temporary_file", () => {
  const root = temporaryFolder();
  const taken = path.join(root, "secrets.json");
  mkdirSync(path.join(taken, "in-the-way"), { recursive: true });
  assert.throws(() => writeTextAtomic(taken, "{}"));
  assert.deepEqual(readdirSync(root), ["secrets.json"]);
});
