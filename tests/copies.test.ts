import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { BrainRequest } from "../src/core/domain.ts";
import { CHECKS_FILE } from "../src/core/flow.ts";
import { GitConfig } from "../src/core/git_config.ts";
import { memoryDir } from "../src/core/home.ts";
import type { ChangeData, Chat, StatusBody } from "../src/core/wire.ts";
import { FakeGitHost } from "../src/integrations/git_host.ts";
import { personalApp, startServer, tmpDir } from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";
import { AUTO, ScriptedWriter } from "./support/writer.ts";

const CHAT = "web:0000000a";

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trimEnd();
}

const LONG = `and ${"every other button ".repeat(12)}too`; // more than a chat's title keeps

/** A developer that keeps what each of its runs was asked and where. */
class Watched extends ScriptedWriter {
  readonly runs: BrainRequest[] = [];

  override async run(
    ...args: Parameters<ScriptedWriter["run"]>
  ): ReturnType<ScriptedWriter["run"]> {
    if (args[0].claudeCode) this.runs.push(args[0]);
    const done = await super.run(...args);
    return { ...done, tail: `t${this.runs.length}` }; // where a fork continues from
  }
}

/** A repo on a (fake) GitHub, its bare remote beside it, and the server of a personal install over it. */
async function setUp() {
  freshHome();
  const dir = tmpDir();
  const repo = path.join(dir, "repo");
  const bare = path.join(dir, "remote.git");
  mkdirSync(path.join(repo, ".luxebots"), { recursive: true });
  git(dir, "init", "-q", "--bare", bare);
  git(repo, "init", "-q");
  git(repo, "config", "core.autocrlf", "true"); // as Git for Windows sets it: the folder has CRLF, the commits LF
  git(repo, "remote", "add", "origin", "https://github.com/acme/app.git");
  const put = (file: string, text: string | Buffer) => {
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    writeFileSync(path.join(repo, file), text);
  };
  put(CHECKS_FILE, AUTO);
  put("a.txt", "one\r\ntwo\r\nthree\r\nfour\r\nfive\r\nsix\r\nseven\r\n");
  put("gone.txt", "bye\r\n");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
  git(repo, "push", "-q", bare, "main");
  git(repo, "update-ref", "refs/remotes/origin/main", "main");
  const host = new FakeGitHost("github", { gitUrl: bare });
  const hosts = new GitConfig(path.join(dir, "git.json"), { hosts: host.hosts() });
  await hosts.connect("github", "ghp_test");
  const brain = new Watched(repo);
  const open = async () => {
    const { app, project } = personalApp(dir, brain, { repo, git: hosts });
    const server = await startServer(app);
    const get = async <T>(url: string) => (await (await fetch(`${server.url}${url}`)).json()) as T;
    const post = async (url: string, body: object) => {
      const r = await fetch(`${server.url}${url}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: r.status, body: (await r.json()) as Record<string, string> };
    };
    /** The human types `text`; the developer writes `files`; over when its work is. */
    const turn = async (files: Record<string, string>, text = "đổi màu nút", more: object = {}) => {
      brain.script = files;
      const r = await post("/api/lobby", { text, chat: CHAT, ...more });
      await project.orch.waitIdle();
      return r;
    };
    const slip = () => project.changes.slips().find((s) => s.channel === CHAT);
    const answer = (approved: boolean, more: object = {}) =>
      post("/api/slips/answer", { channel: CHAT, key: slip()?.key ?? "none", approved, ...more });
    /** What the slip up says of its change. */
    const change = () => (slip()?.data ?? {}) as ChangeData;
    const row = async () => (await get<Chat[]>("/api/chats")).find((c) => c.id === CHAT);
    return { project, server, get, post, turn, slip, change, answer, row };
  };
  const read = (file: string) => readFileSync(path.join(repo, file), "utf-8");
  return { dir, repo, bare, host, hosts, brain, put, read, open };
}

test("test_a_task_in_its_own_copy_leaves_the_folder_alone_until_its_human_brings_it_in_beside_their_own_edits", async () => {
  const e = await setUp();
  const s = await e.open();
  try {
    assert.equal((await s.get<StatusBody>("/api/status")).copies, true);
    assert.equal((await s.turn({}, "x", { place: "moon" })).status, 400);
    assert.equal((await s.post("/api/copy", { chat: CHAT, to: "folder" })).status, 409); // it has none
    e.put("mine.txt", "not committed\r\n");
    e.put("staged.txt", "staged\r\n");
    git(e.repo, "add", "staged.txt");
    const head = git(e.repo, "rev-parse", "HEAD");
    const before = git(e.repo, "status", "--porcelain");

    // the developer works in the copy, which the folder does not see; the change waits though the repo lets green ones pass
    await s.turn(
      { "a.txt": "one\r\nTWO\r\nthree\r\nfour\r\nfive\r\nsix\r\nseven\r\n", "new/b.txt": "b\r\n" },
      undefined,
      {
        mode: "one",
        place: "copy",
      },
    );
    const copy = (await s.row())?.copy;
    assert.ok(copy);
    assert.match(copy.branch, /^luxebots\/task-[0-9a-f]{4}-doi-mau-nut$/);
    const [run] = e.brain.runs;
    assert.equal(run.cwd, copy.dir);
    assert.ok(run.systemPrompt.includes(e.repo)); // told whose folder the other one is
    assert.equal(memoryDir(copy.dir), memoryDir(e.repo)); // one memory for the project
    assert.equal(git(e.repo, "status", "--porcelain"), before);
    assert.ok(!existsSync(path.join(copy.dir, "mine.txt")));
    const said = s.project.log.load(CHAT).flatMap((m) => (m.type === "notify" ? [m.text] : []));
    assert.match(
      said[0],
      /own copy of the code, on branch .*the 2 files you have not committed are not in it/,
    );
    const data = s.change();
    assert.deepEqual(
      data.files.map((f) => f.file),
      ["a.txt", "new/b.txt"],
    );
    assert.deepEqual(
      [data.copy?.branch, data.copy?.host, data.copy?.pr],
      [copy.branch, true, null],
    );

    // brought in beside what the human changed in the same file meanwhile: nothing committed, their index as it was
    e.put("a.txt", "one\r\ntwo\r\nthree\r\nfour\r\nfive\r\nsix\r\nSEVEN\r\n");
    const done = await s.answer(true);
    assert.equal(done.status, 200, JSON.stringify(done));
    assert.match(
      done.body.note,
      /approved; brought 2 files into your folder, not committed: a\.txt, new\/b\.txt/,
    );
    assert.equal(e.read("a.txt"), "one\r\nTWO\r\nthree\r\nfour\r\nfive\r\nsix\r\nSEVEN\r\n");
    assert.equal(e.read("new/b.txt"), "b\r\n");
    assert.equal(e.read("mine.txt"), "not committed\r\n");
    assert.equal(git(e.repo, "rev-parse", "HEAD"), head);
    assert.equal(git(e.repo, "diff", "--cached", "--name-only"), "staged.txt");
    assert.equal(s.slip(), undefined);
    assert.match(
      (await s.post("/api/copy", { chat: CHAT, to: "folder" })).body.note,
      /has all of it already/,
    );

    // the next turn goes on in the same copy; only what is new is brought, a deleted file too
    e.brain.shells = [{ run: () => rmSync(path.join(copy.dir, "gone.txt")) }];
    await s.turn({ "new/b.txt": "b2\r\n" }, "more");
    assert.equal(e.brain.runs[1].cwd, copy.dir);
    assert.ok(e.read("gone.txt"));
    assert.match((await s.answer(true)).body.note, /brought 2 files/);
    assert.equal(e.read("new/b.txt"), "b2\r\n");
    assert.ok(!existsSync(path.join(e.repo, "gone.txt")));

    // sent back: put right in the copy, and the developer is asked again there
    await s.turn({ "new/b.txt": "wrong\r\n" }, "again");
    await s.answer(false, { reason: "not that" });
    await s.project.orch.waitIdle();
    assert.equal(readFileSync(path.join(copy.dir, "new/b.txt"), "utf-8"), "b2\r\n");
    assert.match(e.brain.asked.at(-1) ?? "", /sent your change back: not that/);
    assert.equal(e.brain.runs.at(-1)?.cwd, copy.dir);

    // a chat that asks for no copy works in the folder
    e.brain.script = { "direct.txt": "x\r\n" };
    await s.post("/api/lobby", {
      text: "here",
      chat: "web:0000000b",
      mode: "one",
      place: "folder",
    });
    await s.project.orch.waitIdle();
    assert.equal(e.read("direct.txt"), "x\r\n");
  } finally {
    await s.server.close();
  }
});

test("test_a_clash_with_the_folder_writes_nothing_and_the_agent_puts_both_sides_together_in_the_copy", async () => {
  const e = await setUp();
  const s = await e.open();
  try {
    await s.turn({ "a.txt": "one\r\nagent\r\nthree\r\n", "b.txt": "b\r\n" }, undefined, {
      place: "copy",
    });
    e.put("a.txt", "one\r\nhuman\r\nthree\r\n");
    const no = await s.answer(true);
    assert.equal(no.status, 409);
    assert.match(no.body.error, /you and this task both changed a\.txt, so nothing was brought/);
    assert.equal(e.read("a.txt"), "one\r\nhuman\r\nthree\r\n");
    assert.ok(!existsSync(path.join(e.repo, "b.txt"))); // all or nothing
    assert.deepEqual(s.change().copy?.clash, ["a.txt"]); // the slip stays and says so

    // the agent gets both sides; until it has resolved them nothing goes out
    const dir = (await s.row())?.copy?.dir ?? "";
    const mixed = await s.answer(true, { to: "mix" });
    assert.match(mixed.body.note, /puts your changes and its own together/);
    await s.project.orch.waitIdle();
    assert.match(e.brain.asked.at(-1) ?? "", /conflict markers in: a\.txt/);
    const text = readFileSync(path.join(dir, "a.txt"), "utf-8");
    assert.ok(/<<<<<<< /.test(text) && text.includes("human") && text.includes("agent"));
    for (const to of ["folder", "pr"]) {
      const early = await s.post("/api/copy", { chat: CHAT, to });
      assert.deepEqual(
        [early.status, /markers are left in a\.txt/.test(early.body.error)],
        [409, true],
      );
    }
    await s.turn({ "a.txt": "one\r\nhuman and agent\r\nthree\r\n" }, "finish it");
    assert.equal((await s.answer(true)).status, 200);
    assert.equal(e.read("a.txt"), "one\r\nhuman and agent\r\nthree\r\n");
    assert.equal(e.read("b.txt"), "b\r\n");
  } finally {
    await s.server.close();
  }
});

test("test_a_copy_becomes_one_request_to_merge_outlives_a_restart_is_shared_by_a_fork_and_goes_when_discarded", async () => {
  const e = await setUp();
  let s = await e.open();
  try {
    // no host connected: it says where to connect one, and the change goes on waiting
    e.hosts.disconnect("github");
    await s.turn({ "a.txt": "changed\r\n" }, `đổi màu nút\n\n${LONG}`, { place: "copy" });
    assert.equal(s.change().copy?.host, false);
    const none = await s.answer(true, { to: "pr" });
    assert.deepEqual([none.status, /connect GitHub or GitLab/.test(none.body.error)], [409, true]);
    assert.ok(s.slip());
    await e.hosts.connect("github", "ghp_test");
    const pr = await s.answer(true, { to: "pr" });
    assert.equal(pr.status, 200, JSON.stringify(pr));
    assert.match(
      pr.body.note,
      /change #1 approved; opened #1: https:\/\/github\.com\/acme\/app\/pull\/1/,
    );
    const [asked] = e.host.created;
    const branch = (await s.row())?.copy?.branch ?? "";
    assert.deepEqual([asked.branch, asked.base, asked.title], [branch, "main", "đổi màu nút"]);
    assert.equal(asked.body, `Asked for in luxebots:\n\n> đổi màu nút\n> \n> ${LONG}`);
    assert.equal(git(e.bare, "show", `${branch}:a.txt`), "changed");
    assert.notEqual(e.read("a.txt"), "changed\r\n"); // the folder is not touched
    await s.turn({ "a.txt": "changed twice\r\n" }, "more");
    assert.match((await s.answer(true, { to: "pr" })).body.note, /pushed to #1/);
    assert.equal(e.host.createCalls, 1);
    assert.equal(git(e.bare, "show", `${branch}:a.txt`), "changed twice");
    // each commit is named after what was asked for it
    assert.equal(git(e.bare, "log", "--format=%s", `main..${branch}`), "more\nđổi màu nút");

    // a restart finds the copy, its request and the change that waited
    await s.turn({ "c.txt": "c\r\n" }, "and this");
    await s.server.close();
    s = await e.open();
    const copy = (await s.row())?.copy;
    assert.deepEqual([copy?.branch, copy?.pr?.ref], [branch, "#1"]);
    assert.deepEqual(
      s.change().files.map((f) => f.file),
      ["c.txt"],
    );

    // a fork continues a session bound to the folder: it works in the same copy, and neither may take it while the other writes
    const row = s.project.log.load(CHAT).find((m) => m.type === "human" && m.text === "more")?.id;
    const fork = (await s.post("/api/chats/fork", { channel: CHAT, message: row })).body.channel;
    assert.equal(s.project.copies?.where(fork), copy?.dir);
    e.brain.hang = true;
    const running = s.project.lobby.say("go", { chat: fork });
    await e.brain.hanging.promise;
    assert.match((await s.answer(true)).body.error, /still at work in this copy/);
    assert.match(
      (await s.post("/api/copy", { chat: CHAT, to: "discard" })).body.error,
      /still at work/,
    );
    s.project.lobby.stop(fork);
    await running.promise.catch(() => {});
    e.brain.hang = false;

    // discarded: the folder, the branch and the waiting change go; the next message starts anew at the same path
    assert.equal((await s.post("/api/copy", { chat: CHAT, to: "discard" })).status, 200);
    assert.ok(!existsSync(copy?.dir ?? ""));
    assert.equal(git(e.repo, "branch", "--list", "luxebots/*"), "");
    assert.equal(s.slip(), undefined);
    await s.turn({ "d.txt": "d\r\n" }, "start over");
    const anew = (await s.row())?.copy;
    assert.equal(anew?.dir, copy?.dir);
    assert.notEqual(anew?.branch, branch);
    assert.ok(!existsSync(path.join(anew?.dir ?? "", "c.txt")));
  } finally {
    await s.server.close();
  }
});

test("test_a_copy_that_cannot_be_made_stops_the_task_before_it_touches_the_folder", async () => {
  const e = await setUp();
  const s = await e.open();
  try {
    // the repo's own config would have git run a program: no git here, so no copy
    git(e.repo, "config", "filter.x.smudge", "evil");
    await s.turn({ "a.txt": "changed\r\n" }, undefined, { place: "copy" });
    assert.equal(e.brain.runs.length, 0);
    assert.notEqual(e.read("a.txt"), "changed\r\n");
    const said = s.project.log.load(CHAT).flatMap((m) => (m.type === "notify" ? [m.text] : []));
    assert.match(said.at(-1) ?? "", /own copy of the code could not be made: .*filter\.x\.smudge/);
    // put right, the same chat goes on in a copy
    git(e.repo, "config", "--unset", "filter.x.smudge");
    await s.turn({ "a.txt": "changed\r\n" }, "try again");
    assert.notEqual(e.brain.runs[0].cwd, e.repo);
    // a folder that is no repository has none to give
    rmSync(path.join(e.repo, ".git"), { recursive: true, force: true });
    assert.equal((await s.get<StatusBody>("/api/status")).copies, false);
    const r = await s.post("/api/lobby", { text: "hi", chat: "web:0000000c", place: "copy" });
    assert.deepEqual([r.status, /no git repository/.test(r.body.error)], [409, true]);
  } finally {
    await s.server.close();
  }
});

test("test_a_deleted_task_takes_its_own_copy_along_and_leaves_what_others_share_or_its_human_has_not_decided", async () => {
  const e = await setUp();
  let s = await e.open();
  const remove = (chat: unknown = CHAT) => s.post("/api/chats/delete", { chat });
  try {
    assert.equal((await remove("")).status, 200); // the web's first chat, with nothing in it
    for (const bad of [null, "0f3a9c", "nobody:1"]) assert.equal((await remove(bad)).status, 400);

    await s.turn({ "a.txt": "changed\r\n" }, "first", { place: "copy" });
    await s.answer(true);
    await s.turn({ "b.txt": "b\r\n" }, "second");
    const dir = (await s.row())?.copy?.dir ?? "";
    const row = s.project.log.load(CHAT).find((m) => m.type === "human" && m.text === "second")?.id;
    const fork = (await s.post("/api/chats/fork", { channel: CHAT, message: row })).body.channel;

    // at work, or with a change in a copy that a fork shares: it stays, whole
    e.brain.hang = true;
    const running = s.project.lobby.say("go", { chat: fork });
    await e.brain.hanging.promise;
    assert.match((await remove(fork)).body.error, /still at work/);
    s.project.lobby.stop(fork);
    await running.promise.catch(() => {});
    e.brain.hang = false;
    const undecided = await remove();
    assert.deepEqual([undecided.status, /not decided/.test(undecided.body.error)], [409, true]);
    assert.ok((await s.row()) && s.slip());

    // the fork goes, the copy stays; then nobody shares it, and the task goes with its copy and its waiting change
    assert.equal((await remove(fork)).status, 200);
    assert.ok(existsSync(dir));
    assert.deepEqual(s.project.copies?.sharing(CHAT), [CHAT]);
    assert.equal((await remove()).status, 200);
    const left = async () => {
      assert.deepEqual(await s.get("/api/chats"), []);
      assert.deepEqual(await s.get(`/api/log?channel=${CHAT}`), []);
      assert.deepEqual((await s.get<{ slips: unknown[] }>("/api/slips")).slips, []);
      assert.equal(s.project.copies?.view(CHAT), null);
      assert.deepEqual(s.project.copies?.branches(), []);
    };
    await left();
    assert.ok(!existsSync(dir));
    assert.equal(git(e.repo, "branch", "--list", "luxebots/*"), "");
    assert.equal(e.read("a.txt"), "changed\r\n"); // what was brought into the folder is the folder's
    await s.server.close();
    s = await e.open();
    await left();

    // a task in the folder itself: its files are the folder's
    await s.turn({ "a.txt": "again\r\n" }, "in the folder");
    assert.equal((await remove()).status, 200);
    await left();
    assert.equal(e.read("a.txt"), "again\r\n");
  } finally {
    await s.server.close();
  }
});
