import assert from "node:assert/strict";
import { test } from "node:test";
import { fingerprint, git } from "../src/repo.ts";
import { tmpDir } from "./helpers.ts";

test("test_git_runs_in_cwd_and_is_null_outside_a_repository", async () => {
  const dir = tmpDir();
  assert.equal(await git(["rev-parse", "--git-dir"], dir), null);
  assert.equal(await fingerprint(dir), null);
});
