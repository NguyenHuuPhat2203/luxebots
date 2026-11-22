import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import { test } from "node:test";
import { fingerprint, git } from "../src/repo.ts";
import { tmpDir } from "./helpers.ts";

test("test_git_runs_in_cwd_and_is_null_outside_a_repository", async () => {
  const dir = tmpDir();
  assert.equal(await git(["rev-parse", "--git-dir"], dir), null);
  assert.equal(await fingerprint(dir), null);
});

test("test_git_runs_in_the_cwd_it_is_given", async () => {
  const dir = tmpDir();
  execFileSync("git", ["init", "-q", dir]);
  const out = await git(["rev-parse", "--show-toplevel"], dir);
  assert.ok(out !== null);
  assert.equal(realpathSync(out.toString().trim()), realpathSync(dir));
});
