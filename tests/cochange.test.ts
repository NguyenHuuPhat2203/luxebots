import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { cochange, coupled } from "../src/repo/cochange.ts";
import { tmpDir } from "./support/helpers.ts";

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", ...args], {
    cwd,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
  });

/** A git repo whose history is `commits`, oldest first: each one writes its files anew. */
function repoWith(commits: string[][]): string {
  const repo = tmpDir();
  git(repo, "init", "-q");
  for (const [n, files] of commits.entries()) commit(repo, files, n);
  return repo;
}

function commit(repo: string, files: string[], n: number): void {
  for (const f of files) {
    mkdirSync(path.dirname(path.join(repo, f)), { recursive: true });
    writeFileSync(path.join(repo, f), `${n}\n`);
  }
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", `c${n}`);
}

test("test_files_changed_together_often_enough_are_coupled_and_a_chance_pair_is_not", async () => {
  const repo = repoWith([
    ["src/a.ts", "src/b.ts"],
    ["src/a.ts", "src/b.ts", "x.ts", "y.ts"],
    ["src/a.ts", "src/b.ts", "x.ts", "y.ts"],
    ["src/a.ts"],
    ["c.ts"],
  ]);
  const g = await cochange(repo);
  assert.ok(g);
  assert.deepEqual(g.pair("src/a.ts", "src/b.ts"), { shared: 3, union: 4 });
  assert.ok(coupled(g.pair("src/a.ts", "src/b.ts")));
  assert.ok(!coupled(g.pair("x.ts", "y.ts"))); // together every time, but twice is chance
  assert.ok(!coupled(g.pair("src/a.ts", "c.ts")));
  assert.deepEqual(g.files("src").sort(), ["src/a.ts", "src/b.ts"]); // a folder: what the history knows in it
  assert.deepEqual(g.files("src/a.ts"), ["src/a.ts"]);
});

test("test_a_wide_commit_says_nothing_and_a_renamed_file_keeps_its_history", async () => {
  const wide = Array.from({ length: 31 }, (_, i) => `gen/f${i}.ts`);
  const repo = repoWith([
    ["old.ts", "peer.ts"],
    ["old.ts", "peer.ts"],
    ["old.ts", "peer.ts"],
    wide,
  ]);
  git(repo, "mv", "old.ts", "new.ts");
  git(repo, "commit", "-q", "-m", "rename");
  const g = await cochange(repo);
  assert.ok(g);
  assert.deepEqual(g.pair("new.ts", "peer.ts"), { shared: 3, union: 4 }); // the rename is a commit of new.ts too
  assert.deepEqual(g.files("gen"), []); // a commit of 31 files is left out
});

test("test_the_graph_is_read_again_only_once_head_moves_and_outside_git_there_is_none", async () => {
  const repo = repoWith([["a.ts", "b.ts"]]);
  const first = await cochange(repo);
  assert.equal(await cochange(repo), first);
  commit(repo, ["a.ts", "b.ts"], 1);
  const second = await cochange(repo);
  assert.notEqual(second, first);
  assert.deepEqual(second?.pair("a.ts", "b.ts"), { shared: 2, union: 2 });
  assert.equal(await cochange(tmpDir()), null);
});
