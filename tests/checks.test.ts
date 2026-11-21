import assert from "node:assert/strict";
import { test } from "node:test";
import { tree } from "../src/repo.ts";

test("test_the_repo_map_shows_as_many_levels_as_fit", () => {
  const files = ["README.md", "src/app.py", "src/lib/a.py", "src/lib/b.py", "tests/test_a.py"];
  assert.equal(
    tree(files),
    "src/\n  lib/\n    a.py\n    b.py\n  app.py\ntests/\n  test_a.py\nREADME.md",
  );
  assert.equal(tree(files, 4), "src/ (3 files)\ntests/ (1 file)\nREADME.md");
});
