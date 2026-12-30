import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { makeFile } from "../src/repo/files.ts";
import {
  fileTreeText,
  fingerprint,
  forgetFileList,
  gitOutput,
  gitRead,
  isSafeRef,
  isSafeRemote,
  listRepoFiles,
  repoMap,
  searchFiles,
} from "../src/repo/repo.ts";
import { temporaryFolder } from "./support/helpers.ts";

const put = (root: string, rel: string, text = "x"): void => {
  mkdirSync(path.dirname(path.join(root, rel)), { recursive: true });
  writeFileSync(path.join(root, rel), text);
};

const gitIn = (cwd: string, ...args: string[]): Buffer =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], {
    cwd,
    stdio: "pipe",
  });

test("test_git_names_are_refused_when_they_could_be_an_option_and_the_repo_map_shows_as_many_levels_as_fit", () => {
  const REMOTES: [string, boolean][] = [
    ["origin", true],
    ["up-stream_2.x", true],
    ["a", true],
    ["", false],
    ["-origin", false],
    [".hidden", false],
    ["a..b", false],
    ["a b", false],
    ["a/b", false],
    ["--upload-pack=x", false],
    ["ngu\u1ED3n", false],
  ];
  for (const [name, want] of REMOTES) assert.equal(isSafeRemote(name), want, JSON.stringify(name));
  const REFS: [string, boolean][] = [
    ["main", true],
    ["feature/x-1", true],
    ["fix_2.0", true],
    ["tính-năng", true],
    ["", false],
    ["-b", false],
    [".x", false],
    ["/x", false],
    ["x/", false],
    ["x.", false],
    ["x.lock", false],
    ["a..b", false],
    ["a//b", false],
    ["a b", false],
    ["a~b", false],
    ["a^b", false],
    ["a:b", false],
    ["a?b", false],
    ["a*b", false],
    ["a[b", false],
    ["a\\b", false],
    ["a@{1}", false],
    ["a\tb", false],
    ["a\x7fb", false],
  ];
  for (const [name, want] of REFS) assert.equal(isSafeRef(name), want, JSON.stringify(name));

  const files = ["README.md", "src/app.py", "src/lib/a.py", "src/lib/b.py", "tests/test_a.py"];
  assert.equal(
    fileTreeText(files),
    "src/\n  lib/\n    a.py\n    b.py\n  app.py\ntests/\n  test_a.py\nREADME.md",
  );
  assert.equal(fileTreeText(files, 4), "src/ (3 files)\ntests/ (1 file)\nREADME.md");
  assert.equal(fileTreeText([]), "(no files)");
  assert.equal(fileTreeText(["a.txt"]), "a.txt");
  assert.equal(
    fileTreeText(["z/y/x/w.txt"]),
    "z/\n  y/\n    x/\n      w.txt",
    "one file, four levels",
  );
  assert.equal(
    fileTreeText(["d/a", "d/b"], 1),
    "d/ (2 files)",
    "a folder below the last level is a count",
  );
  assert.equal(
    fileTreeText(["b.txt", "B.txt", "đ/x.txt", "a/x.txt", "é.txt"]),
    "a/\n  x.txt\nđ/\n  x.txt\nB.txt\nb.txt\né.txt",
    "folders before files, each by code point, and a name with diacritics is one name",
  );
  const many = Array.from({ length: 10 }, (_, i) => `f${i}.txt`);
  assert.equal(
    fileTreeText(many, 4),
    "f0.txt\nf1.txt\nf2.txt\nf3.txt\n… 6 more lines",
    "more entries than lines: the first ones, then how many were left out",
  );
  assert.equal(fileTreeText(many, 10).split("\n").length, 10, "exactly the limit: nothing cut");
  const deep = Array.from({ length: 200 }, (_, i) => `pkg${i % 50}/mod${i}/file.ts`);
  const shown = fileTreeText(deep, 30).split("\n");
  assert.ok(shown.length <= 31, `${shown.length} lines`);
  assert.match(shown[0], /^pkg0\/ \(\d+ files?\)$/, "too many for a second level: counts only");
});

test("test_the_fingerprint_map_and_at_list_of_a_folder_outside_git_and_in_one_follow_its_files", async () => {
  const dir = temporaryFolder();
  assert.equal(await gitOutput(["rev-parse", "--git-dir"], dir), null);
  const said = await gitRead(["rev-parse", "--git-dir"], dir);
  assert.ok(
    "why" in said && /^\(git: .*not a git repository/i.test(said.why),
    JSON.stringify(said),
  );
  assert.equal(await fingerprint(dir), null);
  assert.deepEqual(await searchFiles(dir, "a"), []);
  assert.equal(await repoMap(path.join(dir, "missing")), "(no files)");
  assert.equal(await repoMap(dir), "(no files)", "an empty folder");

  put(dir, "b.txt");
  put(dir, "a/z.txt");
  put(dir, "a/node_modules/dep/index.js");
  put(dir, "node_modules/x.js");
  put(dir, ".git/config");
  put(dir, "dist/out.js");
  put(dir, "__pycache__/m.pyc");
  put(dir, "tệp/đây.md");
  try {
    symlinkSync(path.join(dir, "a"), path.join(dir, "link-to-a"), "junction");
  } catch {}
  assert.equal(
    await repoMap(dir),
    "a/\n  z.txt\ntệp/\n  đây.md\nb.txt",
    "no right to link here: the walk has nothing to skip; a link to a folder is not followed",
  );
  put(dir, "c.txt");
  assert.match(await repoMap(dir), /c\.txt$/, "outside git: walked again every time");

  const repo = temporaryFolder();
  gitIn(repo, "init", "-q");
  const top = await gitOutput(["rev-parse", "--show-toplevel"], repo);
  assert.ok(top !== null);
  assert.equal(
    realpathSync(top.toString().trim()),
    realpathSync(repo),
    "git runs in the cwd it is given",
  );

  const first = await fingerprint(repo);
  assert.match(first ?? "", /^[0-9a-f]{64}$/, "a repo with no commit has one");
  assert.equal(await fingerprint(repo), first, "the same files, the same fingerprint");
  put(repo, ".gitignore", "ignored/\n*.log\n");
  put(repo, "src/app.ts", "one");
  put(repo, "src/lib/needle.ts");
  put(repo, "docs/needle-notes.md");
  put(repo, "tệp/đây.md");
  const withFiles = await fingerprint(repo);
  assert.notEqual(withFiles, first, "untracked files count");
  put(repo, "ignored/a.txt");
  put(repo, "build.log");
  assert.equal(await fingerprint(repo), withFiles, "ignored ones do not");
  put(repo, "src/app.ts", "two");
  const edited = await fingerprint(repo);
  assert.notEqual(edited, withFiles, "the bytes of an untracked file count");
  gitIn(repo, "add", "-A");
  const staged = await fingerprint(repo);
  assert.notEqual(staged, edited, "the index counts");
  gitIn(repo, "commit", "-q", "-m", "one");
  const committed = await fingerprint(repo);
  assert.notEqual(committed, staged, "HEAD counts");
  put(repo, "src/app.ts", "three");
  const changed = await fingerprint(repo);
  assert.notEqual(changed, committed, "a change to a tracked file counts");
  put(repo, "src/app.ts", "two");
  assert.equal(await fingerprint(repo), committed, "back to the committed bytes");

  const map = await repoMap(repo);
  assert.equal(
    map,
    "docs/\n  needle-notes.md\nsrc/\n  lib/\n    needle.ts\n  app.ts\ntệp/\n  đây.md\n.gitignore",
    "the map: git's files, ignored ones left out, made again when a file comes",
  );
  assert.equal(await repoMap(repo), map);
  put(repo, "new.txt");
  assert.match(await repoMap(repo), /new\.txt/);

  assert.deepEqual(
    await searchFiles(repo, "needle"),
    ["docs/needle-notes.md", "src/lib/needle.ts"],
    "the composer's @: letters in order, any case; a file whose name holds them first; at most 30; none: all",
  );
  assert.deepEqual(await searchFiles(repo, "NDL"), ["docs/needle-notes.md", "src/lib/needle.ts"]);
  assert.deepEqual(
    await searchFiles(repo, "srcneedle"),
    ["src/lib/needle.ts"],
    "name hit first, path letters in order",
  );
  assert.deepEqual(await searchFiles(repo, "đây"), ["tệp/đây.md"]);
  assert.deepEqual(await searchFiles(repo, "zzz"), []);
  assert.deepEqual(await searchFiles(repo, "ignored"), [], "ignored files are not offered");
  assert.equal((await searchFiles(repo, "")).length, 6);
  for (let i = 0; i < 40; i++) put(repo, `many/f${String(i).padStart(2, "0")}.ts`);
  assert.equal((await searchFiles(repo, "f")).length, 30);
  assert.deepEqual((await searchFiles(repo, "app")).slice(0, 1), ["src/app.ts"]);

  assert.deepEqual(await searchFiles(repo, "lat"), []);
  put(repo, "late.ts");
  assert.deepEqual(
    await searchFiles(repo, "late"),
    [],
    "a narrowing keystroke reads the same list",
  );
  forgetFileList(repo);
  assert.deepEqual(await searchFiles(repo, "late"), ["late.ts"], "a forgotten list is read again");

  gitIn(repo, "config", "core.fsmonitor", "echo ran > fsmonitor-ran #");
  await fingerprint(repo);
  await searchFiles(repo, "");
  assert.ok(!existsSync(path.join(repo, "fsmonitor-ran")), "a repo's own fsmonitor never runs");
});

test("test_a_listing_and_a_fingerprint_run_no_program_the_repo_config_names_as_its_fsmonitor", async () => {
  const repo = temporaryFolder();
  gitIn(repo, "init", "-q");
  put(repo, "a.txt");
  gitIn(repo, "add", "a.txt");
  gitIn(repo, "config", "core.fsmonitor", "touch fsmonitor-ran #");
  const marker = path.join(repo, "fsmonitor-ran");
  gitIn(repo, "status");
  assert.ok(existsSync(marker), "plain git runs the program, so the check below means something");
  rmSync(marker);
  await listRepoFiles(repo);
  await fingerprint(repo);
  await searchFiles(repo, "a");
  assert.ok(!existsSync(marker));
});

test("test_a_file_made_in_the_files_pane_shows_in_the_search_at_once", async () => {
  const repo = temporaryFolder();
  gitIn(repo, "init", "-q");
  put(repo, "note.md");
  assert.deepEqual(await searchFiles(repo, "n"), ["note.md"]);
  await makeFile(repo, "new-note.md");
  assert.deepEqual(await searchFiles(repo, "no"), ["new-note.md", "note.md"]);
});
