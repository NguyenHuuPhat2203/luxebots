import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { ChangeDiffBody, GitAct, GitBody, GitCommitBody } from "../src/core/wire.ts";
import { parseCommitFiles } from "../src/repo/history.ts";
import { personalApp, startServer, tmpDir } from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";
import { CHAT, ScriptedWriter } from "./support/writer.ts";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=An", "-c", "user.email=an@x", ...args], {
    cwd,
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "ignore"],
  }).trim();

/** A project with one commit on `main`, pushed to a bare `origin` beside it, and the app over it. */
async function project() {
  freshHome();
  const dir = tmpDir();
  const repo = path.join(dir, "repo");
  const origin = path.join(dir, "origin.git");
  mkdirSync(repo);
  const put = (name: string, text: string | Buffer) => writeFileSync(path.join(repo, name), text);
  const read = (name: string) => readFileSync(path.join(repo, name), "utf-8");
  const save = (name: string, text: string | Buffer, message: string) => {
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
  const get = async <T>(query = "") => {
    const r = await fetch(`${server.url}/api/repo${query}`);
    return { status: r.status, body: (await r.json()) as T & { error?: string } };
  };
  const view = async (query = "") => {
    const g = (await get<GitBody>(query)).body.git;
    assert.ok(g);
    return g;
  };
  /** what the act said, or `!` and why it was refused */
  const act = async (a: GitAct) => {
    const r = await fetch(`${server.url}/api/repo`, { method: "POST", body: JSON.stringify(a) });
    const b = (await r.json()) as { note?: string; error?: string };
    assert.equal(r.status, b.error === undefined ? 200 : 409);
    return b.note ?? `!${b.error}`;
  };
  return { ...made, dir, repo, origin, put, read, save, first, brain, server, get, view, act };
}

test("test_the_graph_has_every_branch_and_tag_and_a_commit_shows_what_it_changed", async () => {
  const p = await project();
  try {
    git(p.repo, "switch", "-q", "-c", "tính-năng");
    p.save("b c.txt", "x\r\ny\r\n", "add b\n\nwhy it is there\nand more");
    const side = p.save("logo.png", Buffer.from([0x89, 0, 0xff]), "a picture");
    git(p.repo, "switch", "-q", "main");
    git(p.repo, "mv", "a.txt", "z.txt");
    const moved = p.save("z.txt", "one\n2\nthree\n", "rename");
    git(p.repo, "merge", "-q", "--no-ff", "-m", "bring it in", "tính-năng");
    git(p.repo, "tag", "-a", "v1", "-m", "one", side);
    git(p.repo, "tag", "tree", "HEAD^{tree}"); // a tag of no commit
    p.put("z.txt", "not committed\n");
    git(p.repo, "stash");
    p.put("new.txt", "?");

    const g = await p.view();
    assert.equal(g.branch, "main");
    assert.equal(g.head, g.commits[0].id);
    assert.deepEqual(g.left, [{ file: "new.txt", status: "added" }]);
    assert.deepEqual([g.remote, g.busy, g.more], [true, false, false]);
    assert.deepEqual(
      g.commits.map((c) => c.subject).toSorted(),
      ["a picture", "add b", "bring it in", "first", "rename"], // no stash
    );
    assert.deepEqual(g.commits[0].parents, [moved, side]);
    assert.equal(g.commits[0].author, "An");
    const refs = Object.fromEntries(g.refs.map((r) => [r.ref, r]));
    assert.deepEqual(Object.keys(refs).toSorted(), [
      "refs/heads/main",
      "refs/heads/tính-năng",
      "refs/remotes/origin/main",
      "refs/tags/v1",
    ]);
    assert.equal(refs["refs/tags/v1"].id, side); // the commit, not the tag's own object
    assert.deepEqual(refs["refs/heads/main"].follows, { name: "origin/main", ahead: 4, behind: 0 });
    assert.equal(refs["refs/heads/tính-năng"].follows, undefined);

    // one branch, and page by page
    const only = await p.view(`?ref=${encodeURIComponent("refs/remotes/origin/main")}`);
    assert.deepEqual(
      only.commits.map((c) => c.id),
      [p.first],
    );
    const page = await p.view("?limit=2");
    assert.deepEqual([page.commits.length, page.more], [2, true]);
    for (const bad of ["--all", "main", "refs/heads/--x..y"])
      assert.equal((await p.get(`?ref=${encodeURIComponent(bad)}`)).status, 400, bad);

    const show = async (id: string) =>
      (await p.get<GitCommitBody>(`/commit?id=${encodeURIComponent(id)}`)).body;
    const diff = async (id: string, file: string) =>
      await p.get<ChangeDiffBody>(`/diff?id=${id}&file=${encodeURIComponent(file)}`);
    const b = await show(g.commits.find((c) => c.subject === "add b")?.id ?? "");
    assert.equal(b.body, "why it is there\nand more");
    assert.deepEqual([b.email, b.total], ["an@x", 1]);
    const plain = { removed: 0, binary: false };
    assert.deepEqual(b.files, [{ file: "b c.txt", status: "added", added: 2, ...plain }]);
    assert.equal((await diff(b.id, "b c.txt")).body.diff, "@@ -0,0 +1,2 @@\n+x\n+y");
    // a merge shows what it brought in; a first commit all of it
    assert.deepEqual(
      (await show(g.head ?? "")).files.map((f) => [f.file, f.binary]),
      [
        ["b c.txt", false],
        ["logo.png", true],
      ],
    );
    assert.equal((await show(p.first)).files[0].added, 3);
    assert.equal((await diff(side, "logo.png")).body.binary, true);
    const r = (await show(moved)).files;
    assert.deepEqual(r, [
      { file: "z.txt", was: "a.txt", status: "renamed", added: 1, removed: 1, binary: false },
    ]);
    assert.match((await diff(moved, "z.txt")).body.diff, /^@@ .*\n one\n-two\n\+2\n three$/);
    assert.equal((await diff(moved, "a.txt")).status, 404);
    for (const bad of ["HEAD", "", "--help", "0".repeat(40)])
      assert.equal((await p.get(`/commit?id=${bad}`)).status, 404, bad);
  } finally {
    await p.server.close();
  }
});

test("test_branches_are_made_switched_merged_and_deleted_and_nothing_not_committed_is_lost", async () => {
  const p = await project();
  const on = () => git(p.repo, "branch", "--show-current");
  try {
    assert.match(
      await p.act({ do: "create", name: "work", from: "refs/heads/main", go: true }),
      /made work/,
    );
    assert.equal(on(), "work");
    const second = p.save("a.txt", "ONE\ntwo\nthree\n", "loud");
    const extra = p.save("b.txt", "b\n", "extra");

    // what is not committed goes along when it can, and stops the switch when it would be written over
    p.put("free.txt", "mine");
    assert.match(await p.act({ do: "switch", ref: "refs/heads/main" }), /on main/);
    assert.equal(p.read("free.txt"), "mine");
    p.put("a.txt", "one\ntwo\nmine\n");
    assert.match(
      await p.act({ do: "switch", ref: "refs/heads/work" }),
      /^!a\.txt has changes you have not committed/,
    );
    p.put("a.txt", "one\ntwo\nthree\n");
    p.put("b.txt", "mine too");
    assert.match(await p.act({ do: "switch", ref: "refs/heads/work" }), /^!b\.txt has changes/);
    assert.equal(p.read("b.txt"), "mine too");
    assert.equal(on(), "main");
    git(p.repo, "clean", "-fdq");

    // one commit over, and back again
    assert.match(await p.act({ do: "pick", id: extra }), /copied .* onto main/);
    assert.equal(p.read("b.txt"), "b\n");
    assert.match(await p.act({ do: "pick", id: extra }), /^!main would not change/);
    const picked = git(p.repo, "rev-parse", "HEAD");
    assert.match(await p.act({ do: "revert", id: picked }), /main takes .* back/);
    assert.ok(!existsSync(path.join(p.repo, "b.txt")));

    // both sides changed one line: the folder is as it was
    p.save("a.txt", "one!\ntwo\nthree\n", "other");
    const before = git(p.repo, "rev-parse", "HEAD");
    for (const a of [
      { do: "merge", ref: "refs/heads/work" },
      { do: "pick", id: second },
    ] as const) {
      assert.match(await p.act(a), /^!your branch and .* changed the same lines of a\.txt/);
      assert.equal(git(p.repo, "status", "--porcelain"), "");
      assert.equal(git(p.repo, "rev-parse", "HEAD"), before);
    }

    // a delete asks when commits would be lost with it
    const del = { do: "delete", ref: "refs/heads/work" } as const;
    const r = await fetch(`${p.server.url}/api/repo`, {
      method: "POST",
      body: JSON.stringify(del),
    });
    assert.deepEqual(await r.json(), { ok: false, only: 2 });
    assert.match(await p.act({ ...del, sure: true }), /^deleted work \(it was at [0-9a-f]+\)$/);
    assert.match(await p.act(del), /^!there is no branch work any more/);
    assert.match(await p.act({ do: "delete", ref: "refs/heads/main" }), /^!/);
    await p.act({ do: "create", name: "spare", from: before, go: false });
    assert.equal(on(), "main");
    assert.match(await p.act({ do: "delete", ref: "refs/heads/spare" }), /^deleted spare/);

    for (const name of ["", "-x", "a b", "HEAD", "refs/heads/x", "a..b", "main"])
      assert.match(
        await p.act({ do: "create", name, from: "refs/heads/main", go: true }),
        /^!/,
        name,
      );
    for (const bad of [
      { do: "gc" },
      { do: "switch" },
      { do: "commit", message: "x", files: "a.txt" },
      { do: "create", name: "x", from: "refs/heads/main" },
    ]) {
      const refused = await fetch(`${p.server.url}/api/repo`, {
        method: "POST",
        body: JSON.stringify(bad),
      });
      assert.equal(refused.status, 400);
    }

    // a merge the human began is theirs to finish
    git(p.repo, "switch", "-q", "-c", "left", "HEAD~1");
    p.save("a.txt", "zzz\ntwo\nthree\n", "left");
    assert.throws(() => git(p.repo, "merge", "main"));
    assert.match(await p.act({ do: "merge", ref: "refs/heads/main" }), /^!a merge or a rebase/);
    assert.match(git(p.repo, "status", "--porcelain"), /^UU a\.txt/);
  } finally {
    await p.server.close();
  }
});

test("test_the_files_chosen_are_committed_and_no_other_and_what_is_not_committed_can_be_read", async () => {
  const p = await project();
  const commit = (message: string, ...files: string[]) => p.act({ do: "commit", message, files });
  const diff = async (file: string) =>
    (await p.get<ChangeDiffBody>(`/diff?id=&file=${encodeURIComponent(file)}`)).body;
  try {
    p.save("gone.txt", "x\n", "second");
    p.put("a.txt", "one\n2\nthree\n");
    git(p.repo, "rm", "-q", "gone.txt");
    p.put("[mới] b.txt", "new\n"); // git's own pattern letters are only letters here
    p.put("m.txt", "not this one\n");
    p.put("logo.png", Buffer.from([0x89, 0, 0xff]));
    git(p.repo, "add", "m.txt"); // staged by hand: still not chosen
    const files = Object.fromEntries((await p.view()).left.map((f) => [f.file, f.status]));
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
    assert.equal((await p.get("/diff?id=&file=../origin.git/config")).status, 404);

    assert.match(await commit("  ", "a.txt"), /^!say in a few words/);
    assert.match(await commit("none"), /^!choose at least one/);
    assert.match(await commit("other", "a.txt", "../x"), /^!\.\.\/x: nothing to commit/);
    assert.match(
      await commit("Sửa số\n\n# kept\nwhy", "a.txt", "gone.txt", "[mới] b.txt"),
      /^committed 3 files on main/,
    );
    const g = await p.view();
    assert.deepEqual(g.left.map((f) => f.file).toSorted(), ["logo.png", "m.txt"]);
    const made = (await p.get<GitCommitBody>(`/commit?id=${g.head}`)).body;
    assert.deepEqual([made.subject, made.body], ["Sửa số", "# kept\nwhy"]);
    assert.deepEqual(made.files.map((f) => f.file).toSorted(), [
      "[mới] b.txt",
      "a.txt",
      "gone.txt",
    ]);
  } finally {
    await p.server.close();
  }
});

test("test_fetch_pull_and_push_keep_the_branch_and_its_remote_together_and_replace_nothing", async () => {
  const p = await project();
  const other = path.join(p.dir, "other");
  const theirs = (name: string, text: string) => {
    writeFileSync(path.join(other, name), text);
    git(other, "add", "-A");
    git(other, "commit", "-q", "-m", name);
    git(other, "push", "-q", "origin", "HEAD");
  };
  try {
    git(p.dir, "clone", "-q", p.origin, other);
    theirs("t.txt", "1");
    assert.equal((await p.view()).refs[0].follows?.behind ?? 0, 0); // nothing is fetched unasked
    assert.match(await p.act({ do: "fetch" }), /up to date with origin/);
    const main = async () => (await p.view()).refs.find((r) => r.ref === "refs/heads/main");
    assert.equal((await main())?.follows?.behind, 1);
    assert.match(await p.act({ do: "pull" }), /main took 1 commit from origin\/main/);
    assert.match(await p.act({ do: "pull" }), /main has everything/);

    theirs("u.txt", "2");
    p.save("m.txt", "mine", "mine");
    assert.match(await p.act({ do: "push" }), /^!the remote has commits you do not have/);
    assert.match(await p.act({ do: "pull" }), /^!main and origin\/main both have new commits/);
    assert.match(await p.act({ do: "merge", ref: "refs/remotes/origin/main" }), /merged origin/);
    assert.equal((await p.view()).commits[0].subject, "Merge branch 'origin/main' into main");
    assert.match(await p.act({ do: "push" }), /pushed main to origin\/main/);
    assert.deepEqual((await main())?.follows, { name: "origin/main", ahead: 0, behind: 0 });

    // a branch of one's own is published; one of the others is taken from the remote by its name
    await p.act({ do: "create", name: "own", from: "refs/heads/main", go: true });
    assert.match(await p.act({ do: "pull" }), /^!own follows no remote branch/);
    assert.match(await p.act({ do: "push" }), /pushed own to origin\/own/);
    git(other, "switch", "-q", "-c", "team");
    theirs("v.txt", "3");
    await p.act({ do: "fetch" });
    assert.match(await p.act({ do: "switch", ref: "refs/remotes/origin/team" }), /on team/);
    assert.equal(p.read("v.txt"), "3");
    assert.match(await p.act({ do: "pull" }), /team has everything/);
    assert.match(await p.act({ do: "switch", ref: "refs/remotes/origin/main" }), /on main/);
    git(other, "push", "-q", "origin", "--delete", "team");
    await p.act({ do: "fetch" });
    assert.ok(!(await p.view()).refs.some((r) => r.name === "origin/team"));

    // a repo whose own config runs a program for git gets no git from here
    git(p.repo, "config", "core.sshCommand", "evil");
    assert.match(await p.act({ do: "fetch" }), /^!.*core\.sshcommand/);
  } finally {
    await p.server.close();
  }
});

test("test_the_folder_stays_as_it_is_while_a_change_in_it_waits_and_a_tasks_branch_names_its_task", async () => {
  const p = await project();
  try {
    await p.act({ do: "create", name: "next", from: "refs/heads/main", go: false });
    p.brain.script = { "a.txt": "agent\n" };
    await p.project.lobby.say("go", { chat: CHAT }).promise;
    await p.project.orch.waitIdle();
    assert.equal((await p.view()).busy, true);
    assert.match(await p.act({ do: "switch", ref: "refs/heads/next" }), /^!an agent is working/);
    assert.match(
      await p.act({ do: "create", name: "aside", from: "refs/heads/main", go: false }),
      /made aside/,
    );
    const key = p.project.changes.asking(CHAT) ?? "";
    p.project.lobby.answerSlip(CHAT, key, { approved: false, reason: "", scope: "once" });
    assert.equal((await p.view()).busy, false);
    assert.match(await p.act({ do: "switch", ref: "refs/heads/next" }), /on next/);

    // a task in a copy of its own leaves the folder free
    p.project.copies?.choose("web:copy", "a task");
    await p.project.lobby.say("go", { chat: "web:copy" }).promise;
    await p.project.orch.waitIdle();
    const g = await p.view();
    assert.equal(g.busy, false);
    const mine = g.refs.find((r) => r.task !== undefined);
    assert.equal(mine?.task, "web:copy");
    assert.match(mine?.ref ?? "", /^refs\/heads\/luxebots\/task-/);
    assert.ok(mine?.elsewhere);
    assert.match(await p.act({ do: "switch", ref: mine?.ref ?? "" }), /^!/);
    assert.match(await p.act({ do: "delete", ref: mine?.ref ?? "", sure: true }), /^!/);

    // a folder in somebody else's repository has none of its own
    const inner = path.join(p.repo, "inner");
    mkdirSync(inner);
    const { app } = personalApp(p.dir, p.brain, { repo: inner });
    const server = await startServer(app);
    try {
      assert.deepEqual(await (await fetch(`${server.url}/api/repo`)).json(), { git: null });
      const body = JSON.stringify({ do: "switch", ref: "refs/heads/main" });
      assert.equal((await fetch(`${server.url}/api/repo`, { method: "POST", body })).status, 409);
    } finally {
      await server.close();
    }
  } finally {
    await p.server.close();
  }
});

test("test_what_git_says_of_a_commits_files_is_read_whatever_their_names_are", () => {
  const raw = (status: string, ...names: string[]) =>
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
