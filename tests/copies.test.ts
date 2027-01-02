import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Copies } from "../src/chat/copies.ts";
import type { BrainRequest } from "../src/core/domain.ts";
import { CHECKS_FILE } from "../src/core/flow.ts";
import { GitConfig } from "../src/core/git_config.ts";
import { memoryDir } from "../src/core/home.ts";
import type { Secrets } from "../src/core/secrets.ts";
import type { ChangeData, ChatListing, SlipMessage, StatusBody } from "../src/core/wire.ts";
import { FakeGitHost } from "../src/integrations/fake_git_host.ts";
import {
  freshHome,
  personalApp,
  startServer,
  temporaryFolder,
  tmpSecrets,
} from "./support/helpers.ts";
import { AUTO_APPROVE_TOML, ScriptedWriter } from "./support/writer.ts";

const CHAT = "web:0000000a";

function git(cwd: string, ...args: string[]): string {
  return execFileSync("git", ["-C", cwd, ...args], {
    encoding: "utf-8",
    stdio: ["ignore", "pipe", "pipe"],
  }).trimEnd();
}

const LONG = `and ${"every other button ".repeat(12)}too`;

interface Reply {
  status: number;
  body: Record<string, string>;
}

interface Session {
  project: ReturnType<typeof personalApp>["project"];
  server: Awaited<ReturnType<typeof startServer>>;
  get<T>(url: string): Promise<T>;
  post(url: string, body: object): Promise<Reply>;
  turn(files: Record<string, string>, text?: string, more?: object): Promise<Reply>;
  slip(): SlipMessage | undefined;
  change(): ChangeData;
  answer(approved: boolean, more?: object): Promise<Reply>;
  row(): Promise<ChatListing | undefined>;
}

interface RepoKit {
  dir: string;
  repo: string;
  bare: string;
  host: FakeGitHost;
  hosts: GitConfig;
  brain: Watched;
  put(file: string, text: string | Buffer): void;
  read(file: string): string;
  open(secrets?: Secrets): Promise<Session>;
}

class Watched extends ScriptedWriter {
  readonly runs: BrainRequest[] = [];

  override async run(
    ...args: Parameters<ScriptedWriter["run"]>
  ): ReturnType<ScriptedWriter["run"]> {
    if (args[0].claudeCode) this.runs.push(args[0]);
    const done = await super.run(...args);
    return { ...done, tail: `t${this.runs.length}` };
  }
}

async function setUp(): Promise<RepoKit> {
  freshHome();
  const dir = temporaryFolder();
  const repo = path.join(dir, "repo");
  const bare = path.join(dir, "remote.git");
  mkdirSync(path.join(repo, ".luxebots"), { recursive: true });
  git(dir, "init", "-q", "--bare", bare);
  git(repo, "init", "-q");
  git(repo, "config", "core.autocrlf", "true");
  git(repo, "remote", "add", "origin", "https://github.com/acme/app.git");
  const put = (file: string, text: string | Buffer): void => {
    mkdirSync(path.dirname(path.join(repo, file)), { recursive: true });
    writeFileSync(path.join(repo, file), text);
  };
  put(CHECKS_FILE, AUTO_APPROVE_TOML);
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
  const open = async (secrets?: Secrets): Promise<Session> => {
    const { app, project } = personalApp(dir, brain, { repo, git: hosts, secrets });
    const server = await startServer(app);
    const get = async <T>(url: string): Promise<T> =>
      (await (await fetch(`${server.url}${url}`)).json()) as T;
    const post = async (url: string, body: object): Promise<Reply> => {
      const response = await fetch(`${server.url}${url}`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      });
      return { status: response.status, body: (await response.json()) as Record<string, string> };
    };
    const turn = async (
      files: Record<string, string>,
      text: string = "đổi màu nút",
      more: object = {},
    ): Promise<Reply> => {
      brain.script = files;
      const response = await post("/api/lobby", { text, chat: CHAT, ...more });
      await project.orch.waitIdle();
      return response;
    };
    const slip = (): SlipMessage | undefined =>
      project.changes.slips().find((slipUp) => slipUp.channel === CHAT);
    const answer = (approved: boolean, more: object = {}): Promise<Reply> =>
      post("/api/slips/answer", { channel: CHAT, key: slip()?.key ?? "none", approved, ...more });
    const change = (): ChangeData => (slip()?.data ?? {}) as ChangeData;
    const row = async (): Promise<ChatListing | undefined> =>
      (await get<ChatListing[]>("/api/chats")).find((chat) => chat.id === CHAT);
    return { project, server, get, post, turn, slip, change, answer, row };
  };
  const read = (file: string): string => readFileSync(path.join(repo, file), "utf-8");
  return { dir, repo, bare, host, hosts, brain, put, read, open };
}

test("test_a_task_in_its_own_copy_leaves_the_folder_alone_until_its_human_brings_it_in_beside_their_own_edits", async () => {
  const world = await setUp();
  const session = await world.open();
  try {
    assert.equal((await session.get<StatusBody>("/api/status")).canUseCopies, true);
    assert.equal((await session.turn({}, "x", { place: "moon" })).status, 400);
    assert.equal(
      (await session.post("/api/copy", { chat: CHAT, to: "folder" })).status,
      409,
      "it has none",
    );
    world.put("mine.txt", "not committed\r\n");
    world.put("staged.txt", "staged\r\n");
    git(world.repo, "add", "staged.txt");
    const head = git(world.repo, "rev-parse", "HEAD");
    const before = git(world.repo, "status", "--porcelain");

    await session.turn(
      { "a.txt": "one\r\nTWO\r\nthree\r\nfour\r\nfive\r\nsix\r\nseven\r\n", "new/b.txt": "b\r\n" },
      undefined,
      {
        mode: "one",
        place: "copy",
      },
    );
    const copy = (await session.row())?.copy;
    assert.ok(copy);
    assert.match(copy.branch, /^luxebots\/task-[0-9a-f]{4}-doi-mau-nut$/);
    const [run] = world.brain.runs;
    assert.equal(run.cwd, copy.dir);
    assert.ok(run.systemPrompt.includes(world.repo), "told whose folder the other one is");
    assert.equal(memoryDir(copy.dir), memoryDir(world.repo), "one memory for the project");
    assert.equal(git(world.repo, "status", "--porcelain"), before);
    assert.ok(!existsSync(path.join(copy.dir, "mine.txt")));
    const said = session.project.log
      .load(CHAT)
      .flatMap((message) => (message.type === "notify" ? [message.text] : []));
    assert.match(
      said[0],
      /own copy of the code, on branch .*the 2 files you have not committed are not in it/,
    );
    const data = session.change();
    assert.deepEqual(
      data.files.map((changed) => changed.file),
      ["a.txt", "new/b.txt"],
    );
    assert.deepEqual(
      [data.copy?.branch, data.copy?.canRequestMerge, data.copy?.pr],
      [copy.branch, true, null],
    );

    world.put("a.txt", "one\r\ntwo\r\nthree\r\nfour\r\nfive\r\nsix\r\nSEVEN\r\n");
    const done = await session.answer(true);
    assert.equal(done.status, 200, JSON.stringify(done));
    assert.match(
      done.body.note,
      /approved; brought 2 files into your folder, not committed: a\.txt, new\/b\.txt/,
    );
    assert.equal(world.read("a.txt"), "one\r\nTWO\r\nthree\r\nfour\r\nfive\r\nsix\r\nSEVEN\r\n");
    assert.equal(world.read("new/b.txt"), "b\r\n");
    assert.equal(world.read("mine.txt"), "not committed\r\n");
    assert.equal(git(world.repo, "rev-parse", "HEAD"), head);
    assert.equal(git(world.repo, "diff", "--cached", "--name-only"), "staged.txt");
    assert.equal(session.slip(), undefined);
    assert.match(
      (await session.post("/api/copy", { chat: CHAT, to: "folder" })).body.note,
      /has all of it already/,
    );

    world.brain.shells = [{ run: () => rmSync(path.join(copy.dir, "gone.txt")) }];
    await session.turn({ "new/b.txt": "b2\r\n" }, "more");
    assert.equal(world.brain.runs[1].cwd, copy.dir);
    assert.ok(world.read("gone.txt"));
    assert.match((await session.answer(true)).body.note, /brought 2 files/);
    assert.equal(world.read("new/b.txt"), "b2\r\n");
    assert.ok(!existsSync(path.join(world.repo, "gone.txt")));

    await session.turn({ "new/b.txt": "wrong\r\n" }, "again");
    await session.answer(false, { reason: "not that" });
    await session.project.orch.waitIdle();
    assert.equal(readFileSync(path.join(copy.dir, "new/b.txt"), "utf-8"), "b2\r\n");
    assert.match(world.brain.asked.at(-1) ?? "", /sent your change back: not that/);
    assert.equal(world.brain.runs.at(-1)?.cwd, copy.dir);

    world.brain.script = { "direct.txt": "x\r\n" };
    await session.post("/api/lobby", {
      text: "here",
      chat: "web:0000000b",
      mode: "one",
      place: "folder",
    });
    await session.project.orch.waitIdle();
    assert.equal(world.read("direct.txt"), "x\r\n");
  } finally {
    await session.server.close();
  }
});

test("test_a_clash_with_the_folder_writes_nothing_and_the_agent_puts_both_sides_together_in_the_copy", async () => {
  const world = await setUp();
  const session = await world.open();
  try {
    await session.turn({ "a.txt": "one\r\nagent\r\nthree\r\n", "b.txt": "b\r\n" }, undefined, {
      place: "copy",
    });
    world.put("a.txt", "one\r\nhuman\r\nthree\r\n");
    const refused = await session.answer(true);
    assert.equal(refused.status, 409);
    assert.match(
      refused.body.error,
      /you and this task both changed a\.txt, so nothing was brought/,
    );
    assert.equal(world.read("a.txt"), "one\r\nhuman\r\nthree\r\n");
    assert.ok(!existsSync(path.join(world.repo, "b.txt")), "all or nothing");
    assert.deepEqual(session.change().copy?.clash, ["a.txt"], "the slip stays and says so");

    const dir = (await session.row())?.copy?.dir ?? "";
    const mixed = await session.answer(true, { to: "mix" });
    assert.match(mixed.body.note, /puts your changes and its own together/);
    await session.project.orch.waitIdle();
    assert.match(world.brain.asked.at(-1) ?? "", /conflict markers in: a\.txt/);
    const text = readFileSync(path.join(dir, "a.txt"), "utf-8");
    assert.ok(/<<<<<<< /.test(text) && text.includes("human") && text.includes("agent"));
    for (const destination of ["folder", "pr"]) {
      const early = await session.post("/api/copy", { chat: CHAT, to: destination });
      assert.deepEqual(
        [early.status, /markers are left in a\.txt/.test(early.body.error)],
        [409, true],
      );
    }
    await session.turn({ "a.txt": "one\r\nhuman and agent\r\nthree\r\n" }, "finish it");
    assert.equal((await session.answer(true)).status, 200);
    assert.equal(world.read("a.txt"), "one\r\nhuman and agent\r\nthree\r\n");
    assert.equal(world.read("b.txt"), "b\r\n");
  } finally {
    await session.server.close();
  }
});

test("test_a_copy_becomes_one_request_to_merge_outlives_a_restart_is_shared_by_a_fork_and_goes_when_discarded", async () => {
  const world = await setUp();
  let session = await world.open();
  try {
    world.hosts.disconnect("github");
    await session.turn({ "a.txt": "changed\r\n" }, `đổi màu nút\n\n${LONG}`, { place: "copy" });
    assert.equal(session.change().copy?.canRequestMerge, false);
    const none = await session.answer(true, { to: "pr" });
    assert.deepEqual([none.status, /connect GitHub or GitLab/.test(none.body.error)], [409, true]);
    assert.ok(session.slip());
    await world.hosts.connect("github", "ghp_test");
    const opened = await session.answer(true, { to: "pr" });
    assert.equal(opened.status, 200, JSON.stringify(opened));
    assert.match(
      opened.body.note,
      /change #1 approved; opened #1: https:\/\/github\.com\/acme\/app\/pull\/1/,
    );
    const [asked] = world.host.created;
    const branch = (await session.row())?.copy?.branch ?? "";
    assert.deepEqual([asked.branch, asked.base, asked.title], [branch, "main", "đổi màu nút"]);
    assert.equal(asked.body, `Asked for in luxebots:\n\n> đổi màu nút\n> \n> ${LONG}`);
    assert.equal(git(world.bare, "show", `${branch}:a.txt`), "changed");
    assert.notEqual(world.read("a.txt"), "changed\r\n", "the folder is not touched");
    await session.turn({ "a.txt": "changed twice\r\n" }, "more");
    assert.match((await session.answer(true, { to: "pr" })).body.note, /pushed to #1/);
    assert.equal(world.host.createCalls, 1);
    assert.equal(git(world.bare, "show", `${branch}:a.txt`), "changed twice");
    assert.equal(git(world.bare, "log", "--format=%s", `main..${branch}`), "more\nđổi màu nút");

    await session.turn({ "c.txt": "c\r\n" }, "and this");
    await session.server.close();
    session = await world.open();
    const copy = (await session.row())?.copy;
    assert.deepEqual([copy?.branch, copy?.pr?.ref], [branch, "#1"]);
    assert.deepEqual(
      session.change().files.map((changed) => changed.file),
      ["c.txt"],
    );

    const row = session.project.log
      .load(CHAT)
      .find((message) => message.type === "human" && message.text === "more")?.id;
    const fork = (await session.post("/api/chats/fork", { channel: CHAT, message: row })).body
      .channel;
    assert.equal(session.project.copies?.where(fork), copy?.dir);
    world.brain.hang = true;
    const running = session.project.lobby.say("go", { chat: fork });
    await world.brain.hanging.promise;
    assert.match((await session.answer(true)).body.error, /still at work in this copy/);
    assert.match(
      (await session.post("/api/copy", { chat: CHAT, to: "discard" })).body.error,
      /still at work/,
    );
    session.project.lobby.stop(fork);
    await running.promise.catch(() => {});
    world.brain.hang = false;

    assert.equal((await session.post("/api/copy", { chat: CHAT, to: "discard" })).status, 200);
    assert.ok(!existsSync(copy?.dir ?? ""));
    assert.equal(git(world.repo, "branch", "--list", "luxebots/*"), "");
    assert.equal(session.slip(), undefined);
    await session.turn({ "d.txt": "d\r\n" }, "start over");
    const anew = (await session.row())?.copy;
    assert.equal(anew?.dir, copy?.dir);
    assert.notEqual(anew?.branch, branch);
    assert.ok(!existsSync(path.join(anew?.dir ?? "", "c.txt")));
  } finally {
    await session.server.close();
  }
});

test("test_a_discarded_copy_says_that_git_could_not_delete_its_branch", async () => {
  const world = await setUp();
  const session = await world.open();
  try {
    await session.turn({ "a.txt": "changed\r\n" }, "change it", { place: "copy" });
    const branch = (await session.row())?.copy?.branch ?? "";
    writeFileSync(path.join(world.repo, ".git", "refs", "heads", `${branch}.lock`), "");
    assert.equal((await session.post("/api/copy", { chat: CHAT, to: "discard" })).status, 200);
    assert.ok(
      session.project.log
        .load(CHAT)
        .some(
          (message) =>
            message.type === "notify" &&
            message.text ===
              `git could not delete the branch ${branch}: it is still in your repository`,
        ),
    );
  } finally {
    await session.server.close();
  }
});

test("test_a_copy_that_cannot_be_made_stops_the_task_before_it_touches_the_folder", async () => {
  const world = await setUp();
  const session = await world.open();
  try {
    git(world.repo, "config", "filter.x.smudge", "evil");
    await session.turn({ "a.txt": "changed\r\n" }, undefined, { place: "copy" });
    assert.equal(world.brain.runs.length, 0);
    assert.notEqual(world.read("a.txt"), "changed\r\n");
    const said = session.project.log
      .load(CHAT)
      .flatMap((message) => (message.type === "notify" ? [message.text] : []));
    assert.match(said.at(-1) ?? "", /own copy of the code could not be made: .*filter\.x\.smudge/);
    git(world.repo, "config", "--unset", "filter.x.smudge");
    await session.turn({ "a.txt": "changed\r\n" }, "try again");
    assert.notEqual(world.brain.runs[0].cwd, world.repo);
    rmSync(path.join(world.repo, ".git"), { recursive: true, force: true });
    assert.equal((await session.get<StatusBody>("/api/status")).canUseCopies, false);
    const response = await session.post("/api/lobby", {
      text: "hi",
      chat: "web:0000000c",
      place: "copy",
    });
    assert.deepEqual([response.status, /no git repository/.test(response.body.error)], [409, true]);
  } finally {
    await session.server.close();
  }
});

test("test_a_deleted_task_takes_its_own_copy_along_and_leaves_what_others_share_or_its_human_has_not_decided", async () => {
  const world = await setUp();
  let session = await world.open();
  const remove = (chat: unknown = CHAT): Promise<Reply> =>
    session.post("/api/chats/delete", { chat });
  try {
    assert.equal((await remove("")).status, 200, "the web's first chat, with nothing in it");
    for (const bad of [null, "0f3a9c", "nobody:1"]) assert.equal((await remove(bad)).status, 400);

    await session.turn({ "a.txt": "changed\r\n" }, "first", { place: "copy" });
    await session.answer(true);
    await session.turn({ "b.txt": "b\r\n" }, "second");
    const dir = (await session.row())?.copy?.dir ?? "";
    const row = session.project.log
      .load(CHAT)
      .find((message) => message.type === "human" && message.text === "second")?.id;
    const fork = (await session.post("/api/chats/fork", { channel: CHAT, message: row })).body
      .channel;

    world.brain.hang = true;
    const running = session.project.lobby.say("go", { chat: fork });
    await world.brain.hanging.promise;
    assert.match((await remove(fork)).body.error, /still at work/);
    session.project.lobby.stop(fork);
    await running.promise.catch(() => {});
    world.brain.hang = false;
    const undecided = await remove();
    assert.deepEqual([undecided.status, /not decided/.test(undecided.body.error)], [409, true]);
    assert.ok((await session.row()) && session.slip());

    assert.equal((await remove(fork)).status, 200);
    assert.ok(existsSync(dir));
    assert.deepEqual(session.project.copies?.sharing(CHAT), [CHAT]);
    assert.equal((await remove()).status, 200);
    const left = async (): Promise<void> => {
      assert.deepEqual(await session.get("/api/chats"), []);
      assert.deepEqual(await session.get(`/api/log?channel=${CHAT}`), []);
      assert.deepEqual((await session.get<{ slips: unknown[] }>("/api/slips")).slips, []);
      assert.equal(session.project.copies?.view(CHAT), null);
      assert.deepEqual(session.project.copies?.branches(), []);
    };
    await left();
    assert.ok(!existsSync(dir));
    assert.equal(git(world.repo, "branch", "--list", "luxebots/*"), "");
    assert.equal(
      world.read("a.txt"),
      "changed\r\n",
      "what was brought into the folder is the folder's",
    );
    await session.server.close();
    session = await world.open();
    await left();

    await session.turn({ "a.txt": "again\r\n" }, "in the folder");
    assert.equal((await remove()).status, 200);
    await left();
    assert.equal(world.read("a.txt"), "again\r\n");
  } finally {
    await session.server.close();
  }
});

test("test_a_request_to_merge_a_commit_and_a_branch_name_carry_no_secret_the_redactor_can_find", async () => {
  const world = await setUp();
  const asked: string = "use password=Sw0rdfish! and plain-stored-value-42 to deploy";
  const copies = new Copies({
    repo: world.repo,
    file: path.join(world.dir, "copies.json"),
    git: world.hosts,
    trust: { refusal: (): null => null },
    title: (): string => asked,
    asked: () => [{ text: asked, id: 1 }],
    notify: async (): Promise<void> => undefined,
    secrets: () => ({ "deploy.token": "plain-stored-value-42" }),
  });
  copies.choose(CHAT, "deploy plain-stored-value-42");
  const copy = await copies.enter(CHAT);
  writeFileSync(path.join(copy, "a.txt"), "changed\n");
  await copies.request(CHAT);
  const published: string = JSON.stringify([
    world.host,
    copies.view(CHAT)?.branch,
    git(copy, "log", "-1", "--format=%B"),
  ]);
  assert.match(published, /\[redacted\]/);
  assert.doesNotMatch(published, /Sw0rdfish|plain-stored-value/);
});

test("test_a_request_to_merge_a_copy_from_the_app_carries_no_stored_credential", async () => {
  const world = await setUp();
  const session = await world.open(tmpSecrets({ "openai.api_key": "plain-stored-value-42" }));
  try {
    await session.turn({ "a.txt": "changed\r\n" }, "deploy with plain-stored-value-42", {
      place: "copy",
    });
    const opened = await session.answer(true, { to: "pr" });
    assert.equal(opened.status, 200, JSON.stringify(opened));
    const published: string = JSON.stringify(world.host.created);
    assert.match(published, /deploy with \[redacted\]/);
    assert.doesNotMatch(published, /plain-stored-value/);
  } finally {
    await session.server.close();
  }
});
