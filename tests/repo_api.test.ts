import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { ChangeDiffBody, GitAct, GitBody, GitCommitBody, GitRef } from "../src/core/wire.ts";
import { parseCommitFiles } from "../src/repo/history.ts";
import { type PersonalApp, personalApp, startServer, temporaryFolder } from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";
import { CHAT, ScriptedWriter } from "./support/writer.ts";

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", ["-c", "user.name=An", "-c", "user.email=an@x", ...args], {
    cwd,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();

interface ProjectWithRemote extends PersonalApp {
  dir: string;
  repo: string;
  origin: string;
  first: string;
  brain: ScriptedWriter;
  server: { url: string; close(): Promise<void> };
  put: (name: string, text: string | Buffer) => void;
  read: (name: string) => string;
  save: (name: string, text: string | Buffer, message: string) => string;
  get: <T>(query?: string) => Promise<{ status: number; body: T & { error?: string } }>;
  view: (query?: string) => Promise<NonNullable<GitBody["git"]>>;
  act: (action: GitAct) => Promise<string>;
}

async function projectWithRemote(): Promise<ProjectWithRemote> {
  freshHome();
  const dir = temporaryFolder();
  const repo = path.join(dir, "repo");
  const origin = path.join(dir, "origin.git");
  mkdirSync(repo);
  const put = (name: string, text: string | Buffer): void =>
    writeFileSync(path.join(repo, name), text);
  const read = (name: string): string => readFileSync(path.join(repo, name), "utf-8");
  const save = (name: string, text: string | Buffer, message: string): string => {
    put(name, text);
    git(repo, "add", "-A");
    git(repo, "commit", "-q", "-m", message);
    return git(repo, "rev-parse", "HEAD");
  };
  git(dir, "init", "-q", "--bare", "-b", "main", origin);
  git(repo, "init", "-q", "-b", "main");
  const first = save("a.txt", "one\ntwo\nthree\n", "first");
  git(repo, "remote", "add", "origin", origin);
  git(repo, "push", "-q", "-u", "origin", "main");
  const brain = new ScriptedWriter(repo);
  const made = personalApp(dir, brain, { repo });
  const server = await startServer(made.app);
  const get = async <T>(
    query: string = "",
  ): Promise<{ status: number; body: T & { error?: string } }> => {
    const reply = await fetch(`${server.url}/api/repo${query}`);
    return { status: reply.status, body: (await reply.json()) as T & { error?: string } };
  };
  const view = async (query: string = ""): Promise<NonNullable<GitBody["git"]>> => {
    const shown = (await get<GitBody>(query)).body.git;
    assert.ok(shown);
    return shown;
  };
  const noteOrRefusal = async (action: GitAct): Promise<string> => {
    const reply = await fetch(`${server.url}/api/repo`, {
      method: "POST",
      body: JSON.stringify(action),
    });
    const answer = (await reply.json()) as { note?: string; error?: string };
    assert.equal(reply.status, answer.error === undefined ? 200 : 409);
    return answer.note ?? `!${answer.error}`;
  };
  return {
    ...made,
    dir,
    repo,
    origin,
    put,
    read,
    save,
    first,
    brain,
    server,
    get,
    view,
    act: noteOrRefusal,
  };
}

test("test_the_graph_has_every_branch_and_tag_and_a_commit_shows_what_it_changed", async () => {
  const world = await projectWithRemote();
  try {
    git(world.repo, "switch", "-q", "-c", "tính-năng");
    world.save("b c.txt", "x\r\ny\r\n", "add b\n\nwhy it is there\nand more");
    const side = world.save("logo.png", Buffer.from([0x89, 0, 0xff]), "a picture");
    git(world.repo, "switch", "-q", "main");
    git(world.repo, "mv", "a.txt", "z.txt");
    const moved = world.save("z.txt", "one\n2\nthree\n", "rename");
    git(world.repo, "merge", "-q", "--no-ff", "-m", "bring it in", "tính-năng");
    git(world.repo, "tag", "-a", "v1", "-m", "one", side);
    const treeTag = "tree";
    git(world.repo, "tag", treeTag, "HEAD^{tree}");
    world.put("z.txt", "not committed\n");
    git(world.repo, "stash");
    world.put("new.txt", "?");

    const shown = await world.view();
    assert.equal(shown.branch, "main");
    assert.equal(shown.head, shown.commits[0].id);
    assert.deepEqual(shown.left, [{ file: "new.txt", status: "added" }]);
    assert.deepEqual([shown.remote, shown.busy, shown.more], [true, false, false]);
    assert.deepEqual(
      shown.commits.map((c) => c.subject).toSorted(),
      ["a picture", "add b", "bring it in", "first", "rename"],
      "a stash is not in the graph",
    );
    assert.deepEqual(shown.commits[0].parents, [moved, side]);
    assert.equal(shown.commits[0].author, "An");
    const refs = Object.fromEntries(shown.refs.map((r) => [r.ref, r]));
    assert.deepEqual(Object.keys(refs).toSorted(), [
      "refs/heads/main",
      "refs/heads/tính-năng",
      "refs/remotes/origin/main",
      "refs/tags/v1",
    ]);
    assert.equal(refs["refs/tags/v1"].id, side, "the commit, not the tag's own object");
    assert.deepEqual(refs["refs/heads/main"].follows, { name: "origin/main", ahead: 4, behind: 0 });
    assert.equal(refs["refs/heads/tính-năng"].follows, undefined);

    const only = await world.view(`?ref=${encodeURIComponent("refs/remotes/origin/main")}`);
    assert.deepEqual(
      only.commits.map((c) => c.id),
      [world.first],
    );
    const page = await world.view("?limit=2");
    assert.deepEqual([page.commits.length, page.more], [2, true]);
    for (const bad of ["--all", "main", "refs/heads/--x..y"])
      assert.equal((await world.get(`?ref=${encodeURIComponent(bad)}`)).status, 400, bad);

    const show = async (id: string): Promise<GitCommitBody> =>
      (await world.get<GitCommitBody>(`/commit?id=${encodeURIComponent(id)}`)).body;
    const diff = async (
      id: string,
      file: string,
    ): Promise<{ status: number; body: ChangeDiffBody }> =>
      await world.get<ChangeDiffBody>(`/diff?id=${id}&file=${encodeURIComponent(file)}`);
    const added = await show(shown.commits.find((c) => c.subject === "add b")?.id ?? "");
    assert.equal(added.body, "why it is there\nand more");
    assert.deepEqual([added.email, added.total], ["an@x", 1]);
    const plain = { removed: 0, binary: false };
    assert.deepEqual(added.files, [{ file: "b c.txt", status: "added", added: 2, ...plain }]);
    assert.equal((await diff(added.id, "b c.txt")).body.diff, "@@ -0,0 +1,2 @@\n+x\n+y");
    assert.deepEqual(
      (await show(shown.head ?? "")).files.map((f) => [f.file, f.binary]),
      [
        ["b c.txt", false],
        ["logo.png", true],
      ],
      "a merge shows what it brought in",
    );
    assert.equal((await show(world.first)).files[0].added, 3, "a first commit shows all of it");
    assert.equal((await diff(side, "logo.png")).body.binary, true);
    const renamed = (await show(moved)).files;
    assert.deepEqual(renamed, [
      { file: "z.txt", was: "a.txt", status: "renamed", added: 1, removed: 1, binary: false },
    ]);
    assert.match((await diff(moved, "z.txt")).body.diff, /^@@ .*\n one\n-two\n\+2\n three$/);
    assert.equal((await diff(moved, "a.txt")).status, 404);
    for (const bad of ["HEAD", "", "--help", "0".repeat(40)])
      assert.equal((await world.get(`/commit?id=${bad}`)).status, 404, bad);
  } finally {
    await world.server.close();
  }
});

test("test_branches_are_made_switched_merged_and_deleted_and_nothing_not_committed_is_lost", async () => {
  const world = await projectWithRemote();
  const currentBranch = (): string => git(world.repo, "branch", "--show-current");
  try {
    assert.match(
      await world.act({ do: "create", name: "work", from: "refs/heads/main", go: true }),
      /made work/,
    );
    assert.equal(currentBranch(), "work");
    const second = world.save("a.txt", "ONE\ntwo\nthree\n", "loud");
    const extra = world.save("b.txt", "b\n", "extra");

    world.put("free.txt", "mine");
    assert.match(await world.act({ do: "switch", ref: "refs/heads/main" }), /on main/);
    assert.equal(world.read("free.txt"), "mine", "what is not committed goes along when it can");
    world.put("a.txt", "one\ntwo\nmine\n");
    assert.match(
      await world.act({ do: "switch", ref: "refs/heads/work" }),
      /^!a\.txt has changes you have not committed/,
    );
    world.put("a.txt", "one\ntwo\nthree\n");
    world.put("b.txt", "mine too");
    assert.match(await world.act({ do: "switch", ref: "refs/heads/work" }), /^!b\.txt has changes/);
    assert.equal(world.read("b.txt"), "mine too", "a switch never writes over it");
    assert.equal(currentBranch(), "main");
    git(world.repo, "clean", "-fdq");
    assert.match(await world.act({ do: "pick", id: extra }), /copied .* onto main/);
    assert.equal(world.read("b.txt"), "b\n");
    assert.match(await world.act({ do: "pick", id: extra }), /^!main would not change/);
    const picked = git(world.repo, "rev-parse", "HEAD");
    assert.match(await world.act({ do: "revert", id: picked }), /main takes .* back/);
    assert.ok(!existsSync(path.join(world.repo, "b.txt")));

    world.save("a.txt", "one!\ntwo\nthree\n", "other");
    const before = git(world.repo, "rev-parse", "HEAD");
    for (const action of [
      { do: "merge", ref: "refs/heads/work" },
      { do: "pick", id: second },
    ] as const) {
      assert.match(
        await world.act(action),
        /^!your branch and .* changed the same lines of a\.txt/,
      );
      const asItWas = "both sides changed one line: the folder is as it was";
      assert.equal(git(world.repo, "status", "--porcelain"), "", asItWas);
      assert.equal(git(world.repo, "rev-parse", "HEAD"), before, asItWas);
    }

    const deleteWork = { do: "delete", ref: "refs/heads/work" } as const;
    const unsure = await fetch(`${world.server.url}/api/repo`, {
      method: "POST",
      body: JSON.stringify(deleteWork),
    });
    assert.deepEqual(
      await unsure.json(),
      { ok: false, only: 2 },
      "a delete asks when commits would be lost with it",
    );
    const sureDelete = await world.act({ ...deleteWork, sure: true });
    assert.match(sureDelete, /^deleted work \(it was at [0-9a-f]+\)$/);
    assert.match(await world.act(deleteWork), /^!there is no branch work any more/);
    assert.match(await world.act({ do: "delete", ref: "refs/heads/main" }), /^!/);
    await world.act({ do: "create", name: "spare", from: before, go: false });
    assert.equal(currentBranch(), "main");
    assert.match(await world.act({ do: "delete", ref: "refs/heads/spare" }), /^deleted spare/);

    for (const name of ["", "-x", "a b", "HEAD", "refs/heads/x", "a..b", "main"])
      assert.match(
        await world.act({ do: "create", name, from: "refs/heads/main", go: true }),
        /^!/,
        name,
      );
    for (const bad of [
      { do: "gc" },
      { do: "switch" },
      { do: "commit", message: "x", files: "a.txt" },
      { do: "create", name: "x", from: "refs/heads/main" },
    ]) {
      const refused = await fetch(`${world.server.url}/api/repo`, {
        method: "POST",
        body: JSON.stringify(bad),
      });
      assert.equal(refused.status, 400);
    }

    git(world.repo, "switch", "-q", "-c", "left", "HEAD~1");
    world.save("a.txt", "zzz\ntwo\nthree\n", "left");
    assert.throws(() => git(world.repo, "merge", "main"));
    assert.match(await world.act({ do: "merge", ref: "refs/heads/main" }), /^!a merge or a rebase/);
    assert.match(
      git(world.repo, "status", "--porcelain"),
      /^UU a\.txt/,
      "a merge the human began is theirs to finish",
    );
  } finally {
    await world.server.close();
  }
});

test("test_the_files_chosen_are_committed_and_no_other_and_what_is_not_committed_can_be_read", async () => {
  const world = await projectWithRemote();
  const commit = (message: string, ...files: string[]): Promise<string> =>
    world.act({ do: "commit", message, files });
  const diff = async (file: string): Promise<ChangeDiffBody> =>
    (await world.get<ChangeDiffBody>(`/diff?id=&file=${encodeURIComponent(file)}`)).body;
  try {
    world.save("gone.txt", "x\n", "second");
    world.put("a.txt", "one\n2\nthree\n");
    git(world.repo, "rm", "-q", "gone.txt");
    const nameWithPatternLetters = "[mới] b.txt";
    world.put(nameWithPatternLetters, "new\n");
    world.put("m.txt", "not this one\n");
    world.put("logo.png", Buffer.from([0x89, 0, 0xff]));
    const stagedByHandButNeverChosen = "m.txt";
    git(world.repo, "add", stagedByHandButNeverChosen);
    const files = Object.fromEntries((await world.view()).left.map((f) => [f.file, f.status]));
    assert.deepEqual(files, {
      "a.txt": "changed",
      "gone.txt": "deleted",
      "m.txt": "added",
      "[mới] b.txt": "added",
      "logo.png": "added",
    });
    assert.match((await diff("a.txt")).diff, /-two\n\+2\n/);
    assert.equal((await diff("[mới] b.txt")).diff, "@@ -0,0 +1 @@\n+new");
    assert.equal((await diff("gone.txt")).diff, "@@ -1 +0,0 @@\n-x");
    assert.equal((await diff("logo.png")).binary, true);
    assert.equal((await world.get("/diff?id=&file=../origin.git/config")).status, 404);

    assert.match(await commit("  ", "a.txt"), /^!say in a few words/);
    assert.match(await commit("none"), /^!choose at least one/);
    assert.match(await commit("other", "a.txt", "../x"), /^!\.\.\/x: nothing to commit/);
    assert.match(
      await commit("Sửa số\n\n# kept\nwhy", "a.txt", "gone.txt", "[mới] b.txt"),
      /^committed 3 files on main/,
    );
    const after = await world.view();
    assert.deepEqual(after.left.map((f) => f.file).toSorted(), ["logo.png", "m.txt"]);
    const made = (await world.get<GitCommitBody>(`/commit?id=${after.head}`)).body;
    assert.deepEqual([made.subject, made.body], ["Sửa số", "# kept\nwhy"]);
    assert.deepEqual(made.files.map((f) => f.file).toSorted(), [
      "[mới] b.txt",
      "a.txt",
      "gone.txt",
    ]);
  } finally {
    await world.server.close();
  }
});

test("test_fetch_pull_and_push_keep_the_branch_and_its_remote_together_and_replace_nothing", async () => {
  const world = await projectWithRemote();
  const other = path.join(world.dir, "other");
  const theirs = (name: string, text: string): void => {
    writeFileSync(path.join(other, name), text);
    git(other, "add", "-A");
    git(other, "commit", "-q", "-m", name);
    git(other, "push", "-q", "origin", "HEAD");
  };
  try {
    git(world.dir, "clone", "-q", world.origin, other);
    theirs("t.txt", "1");
    const unfetched = (await world.view()).refs[0].follows?.behind ?? 0;
    assert.equal(unfetched, 0, "nothing is fetched unasked");
    assert.match(await world.act({ do: "fetch" }), /up to date with origin/);
    const main = async (): Promise<GitRef | undefined> =>
      (await world.view()).refs.find((r) => r.ref === "refs/heads/main");
    assert.equal((await main())?.follows?.behind, 1);
    assert.match(await world.act({ do: "pull" }), /main took 1 commit from origin\/main/);
    assert.match(await world.act({ do: "pull" }), /main has everything/);

    theirs("u.txt", "2");
    world.save("m.txt", "mine", "mine");
    assert.match(await world.act({ do: "push" }), /^!the remote has commits you do not have/);
    assert.match(await world.act({ do: "pull" }), /^!main and origin\/main both have new commits/);
    assert.match(
      await world.act({ do: "merge", ref: "refs/remotes/origin/main" }),
      /merged origin/,
    );
    assert.equal((await world.view()).commits[0].subject, "Merge branch 'origin/main' into main");
    assert.match(await world.act({ do: "push" }), /pushed main to origin\/main/);
    assert.deepEqual((await main())?.follows, { name: "origin/main", ahead: 0, behind: 0 });

    await world.act({ do: "create", name: "own", from: "refs/heads/main", go: true });
    assert.match(await world.act({ do: "pull" }), /^!own follows no remote branch/);
    assert.match(await world.act({ do: "push" }), /pushed own to origin\/own/);
    git(other, "switch", "-q", "-c", "team");
    theirs("v.txt", "3");
    await world.act({ do: "fetch" });
    assert.match(await world.act({ do: "switch", ref: "refs/remotes/origin/team" }), /on team/);
    assert.equal(world.read("v.txt"), "3");
    assert.match(await world.act({ do: "pull" }), /team has everything/);
    assert.match(await world.act({ do: "switch", ref: "refs/remotes/origin/main" }), /on main/);
    git(other, "push", "-q", "origin", "--delete", "team");
    await world.act({ do: "fetch" });
    assert.ok(!(await world.view()).refs.some((r) => r.name === "origin/team"));

    git(world.repo, "config", "core.sshCommand", "evil");
    const refused = await world.act({ do: "fetch" });
    assert.match(refused, /^!.*core\.sshcommand/, "a config that runs a program stops git here");
  } finally {
    await world.server.close();
  }
});

test("test_the_folder_stays_as_it_is_while_a_change_in_it_waits_and_a_tasks_branch_names_its_task", async () => {
  const world = await projectWithRemote();
  try {
    await world.act({ do: "create", name: "next", from: "refs/heads/main", go: false });
    world.brain.script = { "a.txt": "agent\n" };
    await world.project.lobby.say("go", { chat: CHAT }).promise;
    await world.project.orch.waitIdle();
    assert.equal((await world.view()).busy, true);
    assert.match(
      await world.act({ do: "switch", ref: "refs/heads/next" }),
      /^!an agent is working/,
    );
    assert.match(
      await world.act({ do: "create", name: "aside", from: "refs/heads/main", go: false }),
      /made aside/,
    );
    const key = world.project.changes.slipKeyOf(CHAT) ?? "";
    world.project.lobby.answerSlip(CHAT, key, { approved: false, reason: "", scope: "once" });
    assert.equal((await world.view()).busy, false);
    assert.match(await world.act({ do: "switch", ref: "refs/heads/next" }), /on next/);

    world.project.copies?.choose("web:copy", "a task");
    await world.project.lobby.say("go", { chat: "web:copy" }).promise;
    await world.project.orch.waitIdle();
    const withCopy = await world.view();
    assert.equal(withCopy.busy, false, "a task in a copy of its own leaves the folder free");
    const mine = withCopy.refs.find((r) => r.channel !== undefined);
    assert.equal(mine?.channel, "web:copy");
    assert.match(mine?.ref ?? "", /^refs\/heads\/luxebots\/task-/);
    assert.ok(mine?.elsewhere);
    assert.match(await world.act({ do: "switch", ref: mine?.ref ?? "" }), /^!/);
    assert.match(await world.act({ do: "delete", ref: mine?.ref ?? "", sure: true }), /^!/);

    const inner = path.join(world.repo, "inner");
    mkdirSync(inner);
    const { app } = personalApp(world.dir, world.brain, { repo: inner });
    const server = await startServer(app);
    try {
      const ofInner = await (await fetch(`${server.url}/api/repo`)).json();
      assert.deepEqual(ofInner, { git: null }, "a folder inside another repository has none");
      const body = JSON.stringify({ do: "switch", ref: "refs/heads/main" });
      assert.equal((await fetch(`${server.url}/api/repo`, { method: "POST", body })).status, 409);
    } finally {
      await server.close();
    }
  } finally {
    await world.server.close();
  }
});

test("test_what_git_says_of_a_commits_files_is_read_whatever_their_names_are", () => {
  const raw = (status: string, ...names: string[]): string =>
    `:100644 100644 abc def ${status}\0${names.join("\0")}\0`;
  assert.deepEqual(parseCommitFiles(""), []);
  assert.deepEqual(
    parseCommitFiles(
      `${raw("M", "a\tb")}${raw("R090", "old", "new")}${raw("D", "1\t2\tx")}1\t2\ta\tb\0${"3\t0\t\0old\0new\0"}-\t-\t1\t2\tx\0`,
    ).map((f) => [f.file, f.was, f.status, f.added, f.removed, f.binary]),
    [
      ["a\tb", undefined, "changed", 1, 2, false],
      ["new", "old", "renamed", 3, 0, false],
      ["1\t2\tx", undefined, "deleted", 0, 0, true],
    ],
  );
});
