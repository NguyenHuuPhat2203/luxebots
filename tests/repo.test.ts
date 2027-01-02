import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  cpSync,
  existsSync,
  mkdirSync,
  realpathSync,
  renameSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { makeFile } from "../src/repo/files.ts";
import { uncommittedFiles } from "../src/repo/history.ts";
import {
  fileTreeText,
  fingerprint,
  forgetFileList,
  gitOutput,
  gitRead,
  isSafeRef,
  isSafeRemote,
  listRepoFiles,
  repoConfigRefusal,
  repoMap,
  searchFiles,
  workingTreeId,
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

const markerFilter = (marker: string): string =>
  `sh -c 'echo ran >> "${marker.replaceAll("\\", "/")}"; cat'`;

function committedRepo(folder: string): string {
  put(folder, "data.txt", "one\n");
  put(folder, ".gitattributes", "*.txt filter=trap\n");
  gitIn(folder, "init", "-q", "-b", "main");
  gitIn(folder, "add", "-A");
  gitIn(folder, "commit", "-qm", "init");
  return folder;
}

function touch(file: string): void {
  utimesSync(file, new Date("2020-01-01"), new Date("2020-01-01"));
}

async function assertNothingRuns(repo: string, touched: string, marker: string): Promise<void> {
  const refused = /sets filter\.trap\.clean: .*luxebots runs no git here/;
  touch(touched);
  assert.equal(await fingerprint(repo), null);
  touch(touched);
  await assert.rejects(uncommittedFiles(repo), refused);
  touch(touched);
  assert.match(String(Object(await gitRead(["status", "--short"], repo)).why), refused);
  assert.match((await repoConfigRefusal(repo)) ?? "", refused);
  assert.ok(!existsSync(marker), "a program the repo's config names ran");
}

test("test_a_repo_whose_own_config_names_a_filter_has_no_git_read_run_in_it", async () => {
  const marker = path.join(temporaryFolder(), "marker");
  const repo = committedRepo(temporaryFolder());
  assert.equal(await repoConfigRefusal(repo), null);
  gitIn(repo, "config", "filter.trap.clean", markerFilter(marker));
  await assertNothingRuns(repo, path.join(repo, "data.txt"), marker);
  gitIn(repo, "config", "--unset", "filter.trap.clean");
  assert.equal(await repoConfigRefusal(repo), null, "the verdict follows the config");
});

test("test_a_git_folder_named_by_a_git_file_is_judged_by_its_own_config", async () => {
  const marker = path.join(temporaryFolder(), "marker");
  const repo = committedRepo(temporaryFolder());
  const elsewhere = path.join(temporaryFolder(), "elsewhere");
  renameSync(path.join(repo, ".git"), elsewhere);
  writeFileSync(path.join(repo, ".git"), `gitdir: ${elsewhere.replaceAll("\\", "/")}\n`);
  gitIn(repo, "config", "filter.trap.clean", markerFilter(marker));
  await assertNothingRuns(repo, path.join(repo, "data.txt"), marker);
});

test("test_a_submodules_own_config_stops_the_reads_of_the_repo_that_holds_it", async () => {
  const marker = path.join(temporaryFolder(), "marker");
  const source = committedRepo(temporaryFolder());
  const repo = committedRepo(temporaryFolder());
  gitIn(repo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", source, "mod");
  gitIn(repo, "commit", "-qm", "sub");
  gitIn(path.join(repo, "mod"), "config", "filter.trap.clean", markerFilter(marker));
  await assertNothingRuns(repo, path.join(repo, "mod", "data.txt"), marker);
});

const HELD_REPO_FILTER = /sets core\.worktree: .*luxebots runs no git here/;

function ageFiles(...files: string[]): void {
  for (const file of files) if (existsSync(file)) touch(file);
}

test("test_a_core_worktree_that_points_elsewhere_cannot_hide_a_submodules_filter", async () => {
  const marker = path.join(temporaryFolder(), "marker");
  const repo = committedRepo(temporaryFolder());
  const submodule = committedRepo(path.join(repo, "inner", "sub"));
  const head = String(gitIn(submodule, "rev-parse", "HEAD")).trim();
  gitIn(repo, "update-index", "--add", "--cacheinfo", `160000,${head},sub`);
  gitIn(submodule, "config", "filter.trap.clean", markerFilter(marker));
  touch(path.join(submodule, "data.txt"));
  gitIn(repo, "config", "core.worktree", "../inner");
  assert.match((await repoConfigRefusal(repo)) ?? "", HELD_REPO_FILTER);
  assert.equal(await fingerprint(repo), null);
  assert.ok(!existsSync(marker), "a program the submodule's config names ran");
});

test("test_a_git_file_pointed_at_another_git_folder_is_judged_anew", async () => {
  const marker = path.join(temporaryFolder(), "marker");
  const repo = committedRepo(temporaryFolder());
  const clean = path.join(temporaryFolder(), "clean");
  const trapped = path.join(temporaryFolder(), "trapped");
  renameSync(path.join(repo, ".git"), clean);
  cpSync(clean, trapped, { recursive: true });
  gitIn(repo, `--git-dir=${trapped}`, "config", "filter.trap.clean", markerFilter(marker));
  const pointAt = (gitDir: string): void => {
    writeFileSync(path.join(repo, ".git"), `gitdir: ${gitDir.replaceAll("\\", "/")}\n`);
    ageFiles(path.join(repo, ".git"));
  };
  for (const gitDir of [clean, trapped]) {
    ageFiles(path.join(gitDir, "config"), path.join(gitDir, "index"));
  }
  pointAt(clean);
  assert.equal(await repoConfigRefusal(repo), null);
  pointAt(trapped);
  await assertNothingRuns(repo, path.join(repo, "data.txt"), marker);
});

async function assertReadsWork(repo: string): Promise<void> {
  touch(path.join(repo, "data.txt"));
  assert.equal(await repoConfigRefusal(repo), null);
  assert.notEqual(await fingerprint(repo), null);
  await uncommittedFiles(repo);
  for (const args of [
    ["status", "--short"],
    ["diff", "--no-ext-diff", "--no-textconv"],
    ["log", "-1", "--no-show-signature", "--raw", "--numstat"],
  ]) {
    assert.ok("out" in (await gitRead(args, repo)), args.join(" "));
  }
}

test("test_the_keys_of_an_ordinary_repo_keep_the_reads_and_run_nothing_in_them", async () => {
  const marker = path.join(temporaryFolder(), "marker");
  const trap = markerFilter(marker);
  const repo = committedRepo(temporaryFolder());
  writeFileSync(path.join(repo, "data.txt"), "two\n");
  const harmless = path.join(temporaryFolder(), "harmless");
  writeFileSync(harmless, "[user]\n\tname = work\n");
  const KEYS: [string, string][] = [
    ["core.sshCommand", trap],
    ["core.askPass", trap],
    ["core.gitProxy", trap],
    ["core.alternateRefsCommand", trap],
    ["credential.helper", `!${trap}`],
    ["credential.https://example.com.helper", `!${trap}`],
    ["remote.origin.url", "git@example.com:team/app.git"],
    ["remote.origin.uploadpack", trap],
    ["include.path", harmless.replaceAll("\\", "/")],
    ["includeIf.onbranch:main.path", harmless.replaceAll("\\", "/")],
    ["core.worktree", realpathSync(repo).replaceAll("\\", "/")],
    ["filter.lfs.clean", "git-lfs clean -- %f"],
    ["filter.lfs.smudge", "git-lfs smudge -- %f"],
    ["filter.lfs.process", "git-lfs filter-process"],
    ["filter.lfs.required", "true"],
  ];
  for (const [key, value] of KEYS) gitIn(repo, "config", key, value);
  await assertReadsWork(repo);
  gitIn(repo, "sparse-checkout", "set", "--no-cone", "/*");
  await assertReadsWork(repo);
  assert.ok(!existsSync(marker), "a program the repo's config names ran");
});

test("test_what_an_include_the_worktree_config_or_lfs_brings_in_is_still_judged", async () => {
  const trapping = path.join(temporaryFolder(), "trapping");
  writeFileSync(trapping, '[filter "trap"]\n\tclean = evil\n');
  const included = committedRepo(temporaryFolder());
  gitIn(included, "config", "include.path", trapping.replaceAll("\\", "/"));
  assert.match((await repoConfigRefusal(included)) ?? "", /sets filter\.trap\.clean/);

  const sparse = committedRepo(temporaryFolder());
  gitIn(sparse, "config", "extensions.worktreeConfig", "true");
  gitIn(sparse, "config", "--worktree", "filter.trap.clean", "evil");
  assert.match((await repoConfigRefusal(sparse)) ?? "", /sets filter\.trap\.clean/);

  const lfs = committedRepo(temporaryFolder());
  gitIn(lfs, "config", "filter.lfs.clean", "git-lfs clean -- %f; evil");
  assert.match((await repoConfigRefusal(lfs)) ?? "", /sets filter\.lfs\.clean/);

  const partial = committedRepo(temporaryFolder());
  gitIn(partial, "config", "remote.origin.promisor", "true");
  gitIn(partial, "config", "core.sshCommand", "evil");
  assert.match((await repoConfigRefusal(partial)) ?? "", /sets core\.sshcommand/);
});

test("test_a_submodule_opened_as_the_project_keeps_its_reads", async () => {
  const source = committedRepo(temporaryFolder());
  const repo = committedRepo(temporaryFolder());
  gitIn(repo, "-c", "protocol.file.allow=always", "submodule", "add", "-q", source, "mod");
  assert.equal(await repoConfigRefusal(path.join(repo, "mod")), null);
});

test("test_the_working_tree_id_follows_the_content_and_not_what_is_staged_or_committed", async () => {
  assert.equal(await workingTreeId(temporaryFolder()), null);
  const repo = temporaryFolder();
  gitIn(repo, "init", "-q");
  gitIn(repo, "config", "core.autocrlf", "true");
  put(repo, "kept.txt", "one\r\n");
  put(repo, "gone.txt", "two\n");
  gitIn(repo, "add", "-A");
  gitIn(repo, "commit", "-q", "-m", "one");
  const clean = await workingTreeId(repo);
  put(repo, "kept.txt", "changed\r\n");
  const edited = await workingTreeId(repo);
  assert.notEqual(edited, clean, "a tracked file changed");
  put(repo, "tệp mới.txt", "new\r\n");
  rmSync(path.join(repo, "gone.txt"));
  const withNew = await workingTreeId(repo);
  assert.notEqual(withNew, edited, "an untracked file appeared and one went");
  gitIn(repo, "add", "-A");
  assert.equal(await workingTreeId(repo), withNew, "staged");
  gitIn(repo, "commit", "-q", "-m", "two");
  assert.equal(await workingTreeId(repo), withNew, "committed");
});
