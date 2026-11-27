import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { realpathSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { fingerprint, git, mapOf, tree } from "../src/repo/repo.ts";
import { tmpDir } from "./support/helpers.ts";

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

test("test_the_repo_map_shows_as_many_levels_as_fit", () => {
  const files = ["README.md", "src/app.py", "src/lib/a.py", "src/lib/b.py", "tests/test_a.py"];
  assert.equal(
    tree(files),
    "src/\n  lib/\n    a.py\n    b.py\n  app.py\ntests/\n  test_a.py\nREADME.md",
  );
  assert.equal(tree(files, 4), "src/ (3 files)\ntests/ (1 file)\nREADME.md");
});

test("test_the_repo_map_of_a_missing_folder_is_no_files", async () => {
  assert.equal(await mapOf(path.join(tmpDir(), "missing")), "(no files)");
});
