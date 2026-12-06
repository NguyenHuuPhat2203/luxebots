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

test("test_the_cochange_graph_couples_files_changed_together_often_enough_drops_wide_commits_follows_renames_and_is_read_again_only_once_head_moves", async () => {
  // files changed together often enough are coupled, a chance pair is not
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
  assert.deepEqual(g.pair("src/b.ts", "src/a.ts"), { shared: 3, union: 4 }); // the order of the pair is no matter
  assert.ok(coupled(g.pair("src/a.ts", "src/b.ts")));
  assert.ok(!coupled(g.pair("x.ts", "y.ts"))); // together every time, but twice is chance
  assert.ok(!coupled(g.pair("src/a.ts", "c.ts")));
  assert.deepEqual(g.files("src").sort(), ["src/a.ts", "src/b.ts"]); // a folder: what the history knows in it
  assert.deepEqual(g.files("src/a.ts"), ["src/a.ts"]);

  // read again only once HEAD moves
  assert.equal(await cochange(repo), g);
  commit(repo, ["src/a.ts", "src/b.ts"], 5);
  const moved = await cochange(repo);
  assert.notEqual(moved, g);
  assert.deepEqual(moved?.pair("src/a.ts", "src/b.ts"), { shared: 4, union: 5 });

  // a commit of 31 files says nothing, and a renamed file keeps its history
  const wide = Array.from({ length: 31 }, (_, i) => `gen/f${i}.ts`);
  const renamed = repoWith([
    ["old.ts", "peer.ts"],
    ["old.ts", "peer.ts"],
    ["old.ts", "peer.ts"],
    wide,
  ]);
  git(renamed, "mv", "old.ts", "new.ts");
  git(renamed, "commit", "-q", "-m", "rename");
  const r = await cochange(renamed);
  assert.ok(r);
  assert.deepEqual(r.pair("new.ts", "peer.ts"), { shared: 3, union: 4 }); // the rename is a commit of new.ts too
  assert.deepEqual(r.files("gen"), []);

  // outside git there is no graph
  assert.equal(await cochange(tmpDir()), null);
});
