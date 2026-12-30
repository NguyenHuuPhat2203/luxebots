import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { sdkServer } from "../src/brains/claude_sdk.ts";
import { Changes, changeKey } from "../src/chat/changes.ts";
import { FakeChatHumans } from "../src/chat/humans.ts";
import { newHarnessTool } from "../src/core/domain.ts";
import { NEVER_REFUSED } from "../src/repo/checks.ts";
import { ShellChangeWatcher } from "../src/repo/shadow.ts";
import { TaskUndo } from "../src/repo/undo.ts";
import { EditorCallRelay, toolkitFor } from "../src/server/editor/tools.ts";
import { sleep } from "../src/std/aio.ts";
import { temporaryFolder, withEnv } from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";
import { CHAT, writerLobby } from "./support/writer.ts";

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] });

function initRepo(repo: string, files: Record<string, string>): void {
  mkdirSync(repo, { recursive: true });
  git(repo, "init", "-q");
  git(repo, "config", "core.autocrlf", "true");
  git(repo, "config", "user.email", "t@example.com");
  git(repo, "config", "user.name", "t");
  put(repo, ".gitattributes", "* text=auto\n");
  put(repo, ".gitignore", "ignored/\n");
  for (const [rel, text] of Object.entries(files)) put(repo, rel, text);
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "init");
}

function put(repo: string, rel: string, text: string): void {
  mkdirSync(path.dirname(path.join(repo, rel)), { recursive: true });
  writeFileSync(path.join(repo, rel), text);
}

const read = (repo: string, rel: string): string => readFileSync(path.join(repo, rel), "latin1");

function shadowed(
  files: Record<string, string>,
  sub = "",
): { repo: string; shadow: ShellChangeWatcher } {
  const dir = realpathSync.native(temporaryFolder());
  const repo = path.join(dir, "repo");
  initRepo(repo, files);
  return { repo, shadow: new ShellChangeWatcher(path.join(dir, "shadow"), path.join(repo, sub)) };
}

const FILES = {
  "a.txt": "a\r\nb\r\n",
  "sub/del.txt": "gone\n",
  "sub/keep.txt": "stays\n",
};

function repoState(repo: string): Record<string, string> {
  const gitDir = path.join(repo, ".git");
  const state: Record<string, string> = {};
  for (const entry of readdirSync(gitDir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = path.join(entry.parentPath, entry.name);
    state[path.relative(gitDir, file)] = createHash("sha256")
      .update(readFileSync(file))
      .digest("hex");
  }
  return state;
}

function chatRepo(): ReturnType<typeof writerLobby> & { reject: () => string | null } {
  const lobby = writerLobby();
  initRepo(lobby.repo, FILES);
  const reject = (): string | null => {
    const [change] = lobby.changes.all();
    return lobby.lobby.answerSlip(CHAT, changeKey(change.id), {
      approved: false,
      reason: "no",
      scope: "once",
    });
  };
  return { ...lobby, reject };
}

async function terminal(background: boolean): Promise<{ repo: string; changes: Changes }> {
  const dir = realpathSync.native(temporaryFolder());
  const repo = path.join(dir, "repo");
  initRepo(repo, FILES);
  const changes = new Changes({
    databaseFile: path.join(dir, "events.db"),
    stateDir: path.join(dir, "state"),
    repoDir: repo,
    host: new FakeChatHumans(),
    refusal: NEVER_REFUSED,
  });
  const bridge = new EditorCallRelay();
  const kit = toolkitFor({
    relay: bridge,
    tools: [{ function: { name: "run_in_terminal", parameters: {} } }],
    mode: "mcp",
  });
  const server = sdkServer(kit?.functions ?? [], { watch: changes.shellWatch("vscode:1") });
  const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "t", version: "1" });
  await Promise.all([server.instance.connect(serverSide), client.connect(clientSide)]);
  changes.turnBegan("vscode:1");
  const call = client.callTool({
    name: "run_in_terminal",
    arguments: { command: "make", isBackground: background },
  });
  let sent = bridge.takeSettled(0);
  for (let i = 0; sent.length === 0 && i < 1000; i++) {
    await sleep(5);
    sent = bridge.takeSettled(0);
  }
  assert.equal(sent.length, 1);
  put(repo, "a.txt", "by the terminal\r\n");
  put(repo, "made/new.txt", "new\n");
  bridge.resolve({ [sent[0].id]: "ran" });
  await call;
  put(repo, "late.txt", "after the call returned\n");
  await changes.turnEnded("vscode:1", "done");
  await client.close();
  return { repo, changes };
}

interface ChangesSetup {
  dir: string;
  repo: string;
  human: FakeChatHumans;
  changes: Changes;
}

function changesIn(state = "state"): ChangesSetup {
  const dir = realpathSync.native(temporaryFolder());
  const repo = path.join(dir, "repo");
  initRepo(repo, FILES);
  const human = new FakeChatHumans();
  return {
    dir,
    repo,
    human,
    changes: new Changes({
      databaseFile: path.join(dir, "events.db"),
      stateDir: path.join(dir, state),
      repoDir: repo,
      host: human,
      refusal: NEVER_REFUSED,
    }),
  };
}

async function leavesOutALockedFile(): Promise<void> {
  const { repo, shadow } = shadowed(FILES);
  put(repo, "locked.txt", "held open by another process\n");
  const flag = path.join(path.dirname(repo), "locked.flag");
  const script =
    `$f = [System.IO.File]::Open('${path.join(repo, "locked.txt")}', 'Open', 'Read', 'None');` +
    ` New-Item '${flag}' | Out-Null; Start-Sleep 60`;
  const holder = spawn("powershell", ["-NoProfile", "-Command", script], { stdio: "ignore" });
  try {
    for (let i = 0; !existsSync(flag) && i < 400; i++) await sleep(25);
    assert.ok(existsSync(flag));
    const win = await shadow.open("c");
    assert.ok(win);
    put(repo, "made.txt", "new\n");
    assert.deepEqual(
      (await win.close()).map((changed) => changed.file),
      ["made.txt"],
    );
  } finally {
    holder.kill();
  }
}

test("test_a_shadow_window_lists_what_a_command_changed_and_leaves_the_repos_git_alone", async () => {
  {
    freshHome();
    const { repo, shadow } = shadowed(FILES);
    const win = await shadow.open("c");
    assert.ok(win, "a window lists the files a command changed with their bytes from before");
    put(repo, "a.txt", "a\r\nB\r\n");
    put(repo, "made/new.txt", "new\n");
    put(repo, "ignored/out.log", "noise\n");
    rmSync(path.join(repo, "sub/del.txt"));
    const changes = (await win.close()).sort((x, y) => (x.file < y.file ? -1 : 1));
    assert.deepEqual(
      changes.map((changed) => changed.file),
      ["a.txt", "made/new.txt", "sub/del.txt"],
    );
    assert.equal(
      changes[0].before?.toString("latin1"),
      "a\r\nb\r\n",
      "the ignored file is not seen, the untouched one neither; CRLF as it was, not as git stores it",
    );
    assert.equal(changes[1].before, null, "it did not exist");
    assert.equal(changes[2].before?.toString("latin1"), "gone\n");
  }
  {
    freshHome();
    const { repo, shadow } = shadowed(FILES);
    put(repo, "a.txt", "edited by hand\n");
    put(repo, "untracked.txt", "x\n");
    git(repo, "add", "sub/keep.txt");
    const status = git(repo, "status", "--porcelain=v2");
    const before = repoState(repo);
    const win = await shadow.open("c");
    assert.ok(win, "the user's own work, unstaged");
    put(repo, "made/new.txt", "new\n");
    assert.equal(
      (await win.close()).length,
      1,
      "a new file for the shadow to hash: no object of the repo's",
    );
    assert.deepEqual(repoState(repo), before);
    rmSync(path.join(repo, "made"), { recursive: true });
    assert.equal(
      git(repo, "status", "--porcelain=v2"),
      status,
      "the command's own file is the user's to see",
    );
  }
  {
    freshHome();
    const dir = temporaryFolder();
    const shadow = new ShellChangeWatcher(path.join(dir, "shadow"), path.join(dir, "plain"));
    mkdirSync(path.join(dir, "plain"));
    assert.equal(
      await shadow.open("c"),
      null,
      "a folder outside git is not watched and asking again is fine",
    );
    assert.equal(await shadow.open("c"), null);
  }
  {
    freshHome();
    const { repo, shadow } = shadowed(FILES, "sub");
    const win = await shadow.open("c");
    assert.ok(win, "files are named relative to a folder inside the repo");
    put(repo, "a.txt", "outside the folder\n");
    put(repo, "sub/keep.txt", "changed\n");
    put(repo, "sub/deep/new.txt", "new\n");
    const changes = (await win.close()).sort((x, y) => (x.file < y.file ? -1 : 1));
    assert.deepEqual(
      changes.map((c) => [c.file, c.before?.toString("latin1") ?? null]),
      [
        ["deep/new.txt", null],
        ["keep.txt", "stays\n"],
      ],
    );
  }
  {
    freshHome();
    const { repo, shadow } = shadowed(FILES);
    const background = await shadow.open("c");
    put(repo, "x.txt", "written while the first command ran\n");
    const second = await shadow.open("c");
    put(repo, "x.txt", "and again\n");
    assert.ok(
      background && second,
      "a window keeps the content from before the oldest window still open",
    );
    const first = await second.close();
    assert.deepEqual(
      first.map((c) => [c.file, c.before]),
      [["x.txt", null]],
      "the command that began first has not ended: x.txt did not exist for it",
    );
    assert.deepEqual(
      (await background.close()).map((c) => [c.file, c.before]),
      [["x.txt", null]],
    );
    assert.deepEqual(await background.close(), [], "closed already");
  }
  {
    freshHome();
    const dir = temporaryFolder();
    const repo = path.join(dir, "repo");
    mkdirSync(repo);
    put(repo, "sub/was.txt", "now\n");
    const undo = new TaskUndo(path.join(dir, "undo"), repo);
    undo.keepContent("sub/was.txt", Buffer.from("before\r\n"));
    undo.keepContent("made.txt", null);
    put(repo, "made.txt", "made by the command\n");
    undo.recordAfterRun();
    rmSync(path.join(repo, "sub"), { recursive: true });
    undo.recordAfterRun();
    const { put: back } = undo.restore();
    assert.deepEqual(
      back.sort(),
      ["made.txt", "sub/was.txt"],
      "the command's last act, after the seal",
    );
    assert.equal(read(repo, "sub/was.txt"), "before\r\n");
    assert.ok(!existsSync(path.join(repo, "made.txt")));
  }
  {
    freshHome();
    const { repo, shadow } = shadowed(FILES);
    git(repo, "config", "core.splitIndex", "true");
    put(repo, ".git/info/attributes", "* text\n");
    put(repo, ".git/info/exclude", "excluded.txt\n");
    put(repo, "a.txt", "a\r\nb\r\n");
    git(repo, "status");
    const state = repoState(repo);
    const win = await shadow.open("c");
    assert.ok(
      win,
      "would turn CRLF into LF when a file is added; the user's own ignores still apply; splitIndex may write its shared index here; it is the baseline",
    );
    put(repo, "a.txt", "a\r\nB\r\n");
    put(repo, "excluded.txt", "x\n");
    put(repo, "made.txt", "new\n");
    const changes = (await win.close()).sort((x, y) => (x.file < y.file ? -1 : 1));
    assert.deepEqual(
      changes.map((changed) => changed.file),
      ["a.txt", "made.txt"],
    );
    assert.equal(
      changes[0].before?.toString("latin1"),
      "a\r\nb\r\n",
      "not what the attributes make of it",
    );
    assert.deepEqual(repoState(repo), state, "not a file added, changed or removed");
  }
  {
    freshHome();
    const dir = realpathSync.native(temporaryFolder());
    const repo = path.join(dir, "repo");
    initRepo(repo, FILES);
    const objects = path.join(dir, "shadow", "objects");
    const shadow = new ShellChangeWatcher(path.join(dir, "shadow"), repo, 1);
    const background = await shadow.open("c");
    assert.ok(background, "the objects are deleted when over the limit once no window is open");
    put(repo, "made.txt", "new\n");
    const other = await shadow.open("c");
    await other?.close();
    await shadow.settle();
    assert.ok(existsSync(objects), "a window is open: nothing is deleted under it");
    assert.deepEqual(
      (await background.close()).map((changed) => changed.file),
      ["made.txt"],
    );
    await shadow.settle();
    assert.ok(!existsSync(objects), "over the limit, and no window left");
    const again = await shadow.open("c");
    put(repo, "more.txt", "x\n");
    assert.deepEqual(
      (await again?.close())?.map((changed) => changed.file),
      ["more.txt"],
      "it starts over",
    );
  }
});

test("test_a_chats_shell_commands_are_one_change_and_a_reject_puts_them_back_byte_for_byte", async () => {
  {
    freshHome();
    const lobby = chatRepo();
    lobby.brain.shells = [
      {
        run: () => {
          put(lobby.repo, "a.txt", "changed\r\nby\r\nbash\r\n");
          put(lobby.repo, "made/new.txt", "new\n");
          rmSync(path.join(lobby.repo, "sub"), { recursive: true });
        },
      },
    ];
    await lobby.turn({});
    const [change, ...more] = lobby.changes.all();
    assert.equal(
      more.length,
      0,
      "tracked, CRLF; created in a folder of its own; deleted, with its folder",
    );
    assert.equal(change.state, "open");
    assert.deepEqual(change.files.map((f) => f.file).sort(), [
      "a.txt",
      "made/new.txt",
      "sub/del.txt",
      "sub/keep.txt",
    ]);
    assert.equal(change.turns, 1);
    assert.match(lobby.reject() ?? "", /^change #\d+ rejected: no; put back: /);
    assert.equal(read(lobby.repo, "a.txt"), "a\r\nb\r\n");
    assert.equal(read(lobby.repo, "sub/del.txt"), "gone\n", "its folder is back too");
    assert.equal(read(lobby.repo, "sub/keep.txt"), "stays\n");
    assert.ok(!existsSync(path.join(lobby.repo, "made/new.txt")));
    await lobby.orchestrator.waitIdle();
  }
  {
    freshHome();
    const lobby = chatRepo();
    lobby.brain.shells = [
      {
        background: true,
        run: () => put(lobby.repo, "early.txt", "while the call was running\n"),
        later: () => put(lobby.repo, "a.txt", "written long after the call returned\r\n"),
      },
    ];
    await lobby.turn({});
    const [change] = lobby.changes.all();
    assert.deepEqual(change.files.map((f) => f.file).sort(), ["a.txt", "early.txt"]);
    lobby.reject();
    assert.equal(read(lobby.repo, "a.txt"), "a\r\nb\r\n");
    assert.ok(!existsSync(path.join(lobby.repo, "early.txt")));
    await lobby.orchestrator.waitIdle();
  }
  {
    freshHome();
    const lobby = chatRepo();
    lobby.brain.shells = [
      {
        denied: true,
        run: () => put(lobby.repo, "never.txt", "x\n"),
        later: () => put(lobby.repo, "a.txt", "the user's own edit, after the denial\r\n"),
      },
    ];
    await lobby.turn({});
    assert.deepEqual(lobby.changes.all(), [], "outside any command");
    assert.equal(read(lobby.repo, "a.txt"), "the user's own edit, after the denial\r\n");
    assert.ok(!existsSync(path.join(lobby.repo, "never.txt")));
  }
  {
    freshHome();
    const lobby = writerLobby();
    put(lobby.repo, "a.txt", "before\n");
    lobby.brain.shells = [{ run: () => put(lobby.repo, "a.txt", "after\n") }];
    await lobby.turn({});
    assert.deepEqual(
      lobby.changes.all(),
      [],
      "a chat outside git keeps no shell changes and says nothing; no git repo here",
    );
    assert.deepEqual(lobby.human.notices, []);
    assert.equal(read(lobby.repo, "a.txt"), "after\n");
  }
  {
    freshHome();
    const lobby = chatRepo();
    lobby.brain.shells = [{ run: () => put(lobby.repo, "a.txt", "by bash\r\n") }];
    await lobby.turn({ "a.txt": "by the tool\r\n" });
    const [change] = lobby.changes.all();
    assert.deepEqual(
      change.files.map((f) => f.file),
      ["a.txt"],
      "a file a file tool kept is not given a new before by a later shell command; the tool writes first, then bash",
    );
    lobby.reject();
    assert.equal(
      read(lobby.repo, "a.txt"),
      "a\r\nb\r\n",
      "the content from before the tool, not before bash",
    );
    await lobby.orchestrator.waitIdle();
  }
  {
    freshHome();
    const lobby = chatRepo();
    await lobby.turn({ "a.txt": "by the tool\r\n" });
    lobby.brain.shells = [{ run: () => put(lobby.repo, "a.txt", "by bash\r\n") }];
    await lobby.turn({});
    const [change] = lobby.changes.all();
    assert.equal(
      change.turns,
      2,
      "a turn whose only write is a shell command on a file already in the change counts",
    );
  }
  {
    freshHome();
    const lobby = chatRepo();
    writeFileSync(path.join(lobby.state), "");
    lobby.brain.shells = [
      { run: () => put(lobby.repo, "a.txt", "one\r\n") },
      { run: () => put(lobby.repo, "a.txt", "two\r\n") },
    ];
    await lobby.turn({});
    assert.deepEqual(lobby.changes.all(), [], "the shadow's folder cannot be made under a file");
    const said = lobby.human.notices.filter(({ text }) =>
      text.startsWith("shell changes not kept: "),
    );
    assert.equal(said.length, 1);
    assert.equal(read(lobby.repo, "a.txt"), "two\r\n");
  }
});

test("test_a_command_of_the_editors_terminal_is_in_the_change_like_bash", async () => {
  {
    freshHome();
    const { repo, changes } = await terminal(false);
    const [change] = changes.all();
    assert.deepEqual(
      change.files.map((f) => f.file).sort(),
      ["a.txt", "made/new.txt"],
      "a command the editors terminal runs is in the developers change like bash; not late.txt: the call was over",
    );
    assert.ok(
      changes.answer("vscode:1", changeKey(change.id), false, "no")?.note.includes("put back"),
    );
    assert.equal(read(repo, "a.txt"), "a\r\nb\r\n");
    assert.ok(!existsSync(path.join(repo, "made/new.txt")));
  }
  {
    freshHome();
    const { changes } = await terminal(true);
    const [change] = changes.all();
    assert.deepEqual(
      change.files.map((f) => f.file).sort(),
      ["a.txt", "late.txt", "made/new.txt"],
      "a command the editors terminal runs in the background is watched until the turn ends",
    );
  }
  {
    freshHome();
    const dir = realpathSync.native(temporaryFolder());
    const repo = path.join(dir, "repo");
    initRepo(repo, FILES);
    const changes = new Changes({
      databaseFile: path.join(dir, "events.db"),
      stateDir: path.join(dir, "state"),
      repoDir: repo,
      host: new FakeChatHumans(),
      refusal: NEVER_REFUSED,
    });
    const term = newHarnessTool({
      name: "run_in_terminal",
      description: "d",
      schema: { type: "object", properties: {} },
      shell: () => true,
      handler: async () => {
        throw new Error("the editor is gone");
      },
    });
    const server = sdkServer([term], { watch: changes.shellWatch("vscode:1") });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    const client = new Client({ name: "t", version: "1" });
    await Promise.all([server.instance.connect(serverSide), client.connect(clientSide)]);
    changes.turnBegan("vscode:1");
    const res = await client.callTool({ name: "run_in_terminal", arguments: {} });
    assert.equal(res.isError, true);
    put(repo, "a.txt", "a hand edit after the failed call\r\n");
    await changes.turnEnded("vscode:1", "done");
    await client.close();
    assert.deepEqual(
      changes.all(),
      [],
      "nothing of the developer's; the window closed with the call: no change",
    );
  }
});

test("test_shell_windows_of_several_chats_stay_apart_and_close_with_their_turn", async () => {
  {
    freshHome();
    const { repo, changes } = changesIn();
    changes.turnBegan("a");
    changes.turnBegan("b");
    const chatA = changes.shellWatch("a");
    const chatB = changes.shellWatch("b");
    await chatA.before("a1", { isBackground: true });
    put(repo, "a.txt", "by a\n");
    await chatB.before("b1", { isBackground: false });
    put(repo, "b.txt", "by b\n");
    await chatB.after("b1");
    await changes.turnEnded("b", "done");
    await changes.turnEnded("a", "done");
    const files = (chat: string): string[] =>
      changes
        .all()
        .filter((change) => change.chat === chat)
        .flatMap((change) => change.files.map((changed) => changed.file));
    assert.deepEqual(
      files("b"),
      ["b.txt"],
      "not a.txt, which chat a's command wrote before b's began",
    );
    assert.ok(files("a").includes("a.txt"));
  }
  {
    freshHome();
    const { dir, human, changes } = changesIn();
    writeFileSync(path.join(dir, "state"), "");
    for (const chat of ["a", "b"]) changes.turnBegan(chat);
    for (const chat of ["a", "b", "a", "b"])
      await changes.shellWatch(chat).before("x", { isBackground: false });
    const said = human.notices.filter(({ text }) => text.startsWith("shell changes not kept: "));
    assert.deepEqual(
      said.map(({ channel }) => channel).sort(),
      ["a", "b"],
      "a shell command that cannot be watched is said in each chat once; the shadow's folder cannot be made under a file",
    );
  }
  {
    freshHome();
    const { repo, changes } = changesIn();
    changes.turnBegan("a");
    const watch = changes.shellWatch("a");
    await watch.before("bg", { isBackground: true });
    const opening = watch.before("x", { isBackground: false });
    await sleep(20);
    await changes.turnEnded("a", "stopped");
    await opening;
    put(repo, "a.txt", "mine\n");
    changes.turnBegan("a");
    await watch.before("y", { isBackground: false });
    put(repo, "d.txt", "by the next turn\n");
    await watch.after("y");
    await changes.turnEnded("a", "done");
    const [change] = changes.all();
    assert.deepEqual(
      change.files.map((f) => f.file),
      ["d.txt"],
      "the human's own edit between the turns",
    );
    changes.answer("a", changeKey(change.id), false, "no");
    assert.equal(read(repo, "a.txt"), "mine\n");
    assert.ok(!existsSync(path.join(repo, "d.txt")));
  }
  {
    freshHome();
    const { repo, changes } = changesIn();
    changes.turnBegan("a");
    const watch = changes.shellWatch("a");
    await watch.before("bg", { isBackground: true });
    put(repo, "early.txt", "while it was being refused\n");
    await watch.after("bg", { ended: true });
    put(repo, "late.txt", "written by someone else afterwards\n");
    await changes.turnEnded("a", "done");
    const [change] = changes.all();
    assert.deepEqual(
      change.files.map((f) => f.file),
      ["early.txt"],
      "denied or failed: nothing runs on in the background",
    );
  }
  {
    freshHome();
    const { repo, changes } = changesIn();
    changes.turnBegan("a");
    const watch = changes.shellWatch("a");
    await watch.before("bg", { isBackground: true });
    put(repo, "a.txt", "by the command\r\n");
    changes.beforeWrite("a", path.join(repo, "a.txt"));
    put(repo, "a.txt", "by the tool\r\n");
    await changes.turnEnded("a", "done");
    const [change] = changes.all();
    changes.answer("a", changeKey(change.id), false, "no");
    assert.equal(read(repo, "a.txt"), "a\r\nb\r\n", "the file tool's write is about to happen");
  }
  {
    freshHome();
    const { repo, changes } = changesIn();
    changes.turnBegan("a");
    changes.beforeWrite("a", path.join(repo, "a.txt"));
    put(repo, "a.txt", "by the tool\r\n");
    const watch = changes.shellWatch("a");
    await watch.before("c", { isBackground: false });
    put(repo, "a.txt", "by the command\r\n");
    await watch.after("c");
    await changes.turnEnded("a", "done");
    const [change] = changes.all();
    changes.answer("a", changeKey(change.id), false, "no");
    assert.equal(read(repo, "a.txt"), "a\r\nb\r\n");
  }
});

test("test_a_file_git_cannot_read_is_left_out_and_the_rest_of_the_snapshot_is_kept", async (context) => {
  if (process.platform !== "win32") return context.skip("locks a file the Windows way");
  await leavesOutALockedFile();
});

test("test_a_file_git_cannot_read_is_left_out_whatever_language_git_speaks", async (context) => {
  if (process.platform !== "win32") return context.skip("locks a file the Windows way");
  await withEnv(
    { LC_ALL: "de_DE.UTF-8", LANG: "de_DE.UTF-8", LANGUAGE: "de" },
    leavesOutALockedFile,
  );
});
