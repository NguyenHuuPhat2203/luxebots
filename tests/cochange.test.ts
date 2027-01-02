import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { cochange, isCoupled } from "../src/repo/cochange.ts";
import { temporaryFolder } from "./support/helpers.ts";

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", ...args], {
    cwd,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
  });

function repoWith(commits: string[][]): string {
  const repo = temporaryFolder();
  git(repo, "init", "-q");
  for (const [index, files] of commits.entries()) commit(repo, files, index);
  return repo;
}

function commit(repo: string, files: string[], index: number): void {
  for (const file of files) {
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    writeFileSync(path.join(repo, file), `${index}index`);
  }
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", `c${index}`);
}

test("test_the_cochange_graph_couples_files_changed_together_often_enough_drops_wide_commits_follows_renames_and_is_read_again_only_once_head_moves", async () => {
  const repo = repoWith([
    ["src/a.ts", "src/b.ts"],
    ["src/a.ts", "src/b.ts", "x.ts", "y.ts"],
    ["src/a.ts", "src/b.ts", "x.ts", "y.ts"],
    ["src/a.ts"],
    ["c.ts"],
  ]);
  const graph = await cochange(repo);
  assert.ok(graph);
  assert.deepEqual(graph.pair("src/a.ts", "src/b.ts"), { shared: 3, union: 4 });
  assert.deepEqual(
    graph.pair("src/b.ts", "src/a.ts"),
    { shared: 3, union: 4 },
    "the order of the pair is no matter",
  );
  assert.ok(isCoupled(graph.pair("src/a.ts", "src/b.ts")));
  assert.ok(!isCoupled(graph.pair("x.ts", "y.ts")), "together every time, but twice is chance");
  assert.ok(!isCoupled(graph.pair("src/a.ts", "c.ts")));
  assert.deepEqual(
    graph.knownFiles("src").sort(),
    ["src/a.ts", "src/b.ts"],
    "a folder: what the history knows in it",
  );
  assert.deepEqual(graph.knownFiles("src/a.ts"), ["src/a.ts"]);

  assert.equal(await cochange(repo), graph, "read again only once HEAD moves");
  commit(repo, ["src/a.ts", "src/b.ts"], 5);
  const moved = await cochange(repo);
  assert.notEqual(moved, graph);
  assert.deepEqual(moved?.pair("src/a.ts", "src/b.ts"), { shared: 4, union: 5 });

  const wide = Array.from({ length: 31 }, (_, i) => `gen/f${i}.ts`);
  const renamed = repoWith([
    ["old.ts", "peer.ts"],
    ["old.ts", "peer.ts"],
    ["old.ts", "peer.ts"],
    wide,
  ]);
  git(renamed, "mv", "old.ts", "new.ts");
  git(renamed, "commit", "-q", "-m", "rename");
  const renamedGraph = await cochange(renamed);
  assert.ok(renamedGraph);
  assert.deepEqual(
    renamedGraph.pair("new.ts", "peer.ts"),
    { shared: 3, union: 4 },
    "the rename is a commit of new.ts too",
  );
  assert.deepEqual(renamedGraph.knownFiles("gen"), []);

  assert.equal(await cochange(temporaryFolder()), null, "outside git there is no graph");
});
