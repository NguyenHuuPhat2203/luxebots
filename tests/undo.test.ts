import assert from "node:assert/strict";
import { existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { signals } from "../src/flow.ts";
import { Undo } from "../src/undo.ts";
import { tmpDir } from "./helpers.ts";

const write = (p: string, text: string) => writeFileSync(p, text, "utf-8");
const read = (p: string) => readFileSync(p, "utf-8");

test("test_undo_puts_back_what_the_task_wrote_and_leaves_what_changed_after_it", () => {
  const tmp = tmpDir();
  const repo = path.join(tmp, "repo");
  mkdirSync(repo);
  write(path.join(repo, "a.py"), "old a\n");
  write(path.join(repo, "b.py"), "old b\n");
  const kept = new Undo(path.join(tmp, "undo"), repo);
  for (const name of ["a.py", "new.py", "b.py"]) kept.keep(path.join(repo, name));
  write(path.join(repo, "a.py"), "task a 1\n");
  kept.keep("a.py"); // a second write (relative path) keeps the first original
  kept.keep(path.join(tmp, "outside.py")); // outside the repo: not the task's to undo
  for (const name of ["a.py", "new.py", "b.py"]) write(path.join(repo, name), `task ${name}\n`);
  kept.seal();
  write(path.join(repo, "b.py"), "human b\n"); // someone edits it after the run

  const { put, left } = kept.restore();
  assert.deepEqual([...put].sort(), ["a.py", "new.py"]);
  assert.deepEqual(left, ["b.py"]);
  assert.equal(read(path.join(repo, "a.py")), "old a\n");
  assert.ok(!existsSync(path.join(repo, "new.py"))); // the task created it
  assert.equal(read(path.join(repo, "b.py")), "human b\n");
  assert.ok(!existsSync(path.join(tmp, "undo")));
  assert.deepEqual(kept.restore(), { put: [], left: [] });
});

test("test_a_rejected_new_file_takes_the_folders_it_left_empty_and_no_other", () => {
  const tmp = tmpDir();
  const repo = path.join(tmp, "repo");
  mkdirSync(path.join(repo, "gen", "deep"), { recursive: true });
  mkdirSync(path.join(repo, "src"));
  write(path.join(repo, "src", "old.ts"), "old\n");
  const kept = new Undo(path.join(tmp, "undo"), repo);
  kept.keep(path.join(repo, "gen", "deep", "new.txt"), null); // a shell command made it, and its folders
  kept.keep(path.join(repo, "src", "made.ts"), null);
  write(path.join(repo, "gen", "deep", "new.txt"), "new\n");
  write(path.join(repo, "src", "made.ts"), "made\n");
  kept.seal();

  assert.deepEqual([...kept.restore().put].sort(), ["gen/deep/new.txt", "src/made.ts"]);
  assert.ok(!existsSync(path.join(repo, "gen"))); // left empty by the Reject: gone
  assert.equal(read(path.join(repo, "src", "old.ts")), "old\n"); // a folder that holds a file stays
  assert.ok(existsSync(repo)); // and the repo itself, always
});

test("test_signals_point_at_an_edited_test_a_silenced_check_and_check_config", () => {
  const tmp = tmpDir();
  const repo = path.join(tmp, "repo");
  const before: Record<string, string> = {
    "tests/test_api.py": "assert f() == 2\n",
    "api.py": "x = 1\n",
    "pyproject.toml": "[tool.ruff]\nline-length = 100\n",
  };
  const after: Record<string, string> = {
    "tests/test_api.py": "assert f()\n",
    "api.py": "x = 1  # noqa: E501\n",
    "pyproject.toml": "[tool.ruff]\nline-length = 200\n",
    "tests/test_new.py": "def test_x():\n    assert g()\n",
  };
  for (const [name, text] of Object.entries(before)) {
    mkdirSync(path.dirname(path.join(repo, name)), { recursive: true });
    write(path.join(repo, name), text);
  }
  const kept = new Undo(path.join(tmp, "undo"), repo);
  for (const [name, text] of Object.entries(after)) {
    kept.keep(path.join(repo, name));
    write(path.join(repo, name), text);
  }

  const { held, hints } = signals(kept.diffs());
  assert.deepEqual(held, [
    "edits tests: tests/test_api.py (-1 +1)", // an existing test changed
    "edits check config: pyproject.toml (-1 +1)",
    "silences a check: api.py: x = 1  # noqa: E501",
  ]);
  assert.deepEqual(hints, ["adds tests: tests/test_new.py (+2)"]); // a new test is only worth knowing
});

test("test_keep_follows_a_link_to_the_workspace_and_keeps_dot_dot_names", () => {
  const tmp = tmpDir();
  const repo = path.join(tmp, "repo");
  mkdirSync(repo);
  write(path.join(repo, "..env.bak"), "old\n");
  const link = path.join(tmp, "link");
  symlinkSync(repo, link, "junction");
  const kept = new Undo(path.join(tmp, "undo"), repo);
  kept.keep(path.join(link, "new.py")); // a write reported through the link, file not there yet
  kept.keep(path.join(repo, "..env.bak")); // in the repo, though its name starts with ".."
  write(path.join(repo, "new.py"), "x\n");
  write(path.join(repo, "..env.bak"), "new\n");
  assert.deepEqual(
    kept.diffs().map((d) => d.file),
    ["new.py", "..env.bak"],
  );
});
