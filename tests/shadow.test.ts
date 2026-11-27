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
import { sdkServer } from "../src/brains/claude.ts";
import { Changes, changeKey } from "../src/chat/changes.ts";
import { newHarnessTool } from "../src/core/domain.ts";
import { FakeHumans } from "../src/orchestrator/ports.ts";
import { Shadow } from "../src/repo/shadow.ts";
import { Undo } from "../src/repo/undo.ts";
import { sleep } from "../src/std/aio.ts";
import { Bridge, toolkit } from "../src/ui/editor/tools.ts";
import { tmpDir, withEnv } from "./support/helpers.ts";
import { CHAT, chatEnv } from "./support/writer.ts";

const git = (cwd: string, ...args: string[]): string =>
  execFileSync("git", args, { cwd, encoding: "utf-8", stdio: ["ignore", "pipe", "pipe"] });

/**
 * A git repo in `repo` with `files` committed, set up the way a Windows checkout is: the repo
 * says `* text=auto` and git converts line endings (`core.autocrlf`), so a file with CRLF in the
 * work tree is LF in git. Also ignores `ignored/`.
 */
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

/** A repo and a shadow of it, the way a project has them. */
function shadowed(files: Record<string, string>, sub = "") {
  const dir = realpathSync.native(tmpDir());
  const repo = path.join(dir, "repo");
  initRepo(repo, files);
  return { repo, shadow: new Shadow(path.join(dir, "shadow"), path.join(repo, sub)) };
}

const FILES = {
  "a.txt": "a\r\nb\r\n",
  "sub/del.txt": "gone\n",
  "sub/keep.txt": "stays\n",
};

test("test_a_window_lists_the_files_a_command_changed_with_their_bytes_from_before", async () => {
  const { repo, shadow } = shadowed(FILES);
  const win = await shadow.open("c");
  assert.ok(win);
  put(repo, "a.txt", "a\r\nB\r\n");
  put(repo, "made/new.txt", "new\n");
  put(repo, "ignored/out.log", "noise\n");
  rmSync(path.join(repo, "sub/del.txt"));
  const changes = (await win.close()).sort((x, y) => (x.file < y.file ? -1 : 1));
  assert.deepEqual(
    changes.map((c) => c.file),
    ["a.txt", "made/new.txt", "sub/del.txt"], // the ignored file is not seen, the untouched one neither
  );
  assert.equal(changes[0].before?.toString("latin1"), "a\r\nb\r\n"); // CRLF as it was, not as git stores it
  assert.equal(changes[1].before, null); // it did not exist
  assert.equal(changes[2].before?.toString("latin1"), "gone\n");
});

/** Everything git keeps in the repo, by name and content: a snapshot must not add, change or remove any of it. */
function repoState(repo: string): Record<string, string> {
  const gitDir = path.join(repo, ".git");
  const state: Record<string, string> = {};
  for (const e of readdirSync(gitDir, { recursive: true, withFileTypes: true })) {
    if (!e.isFile()) continue;
    const file = path.join(e.parentPath, e.name);
    state[path.relative(gitDir, file)] = createHash("sha256")
      .update(readFileSync(file))
      .digest("hex");
  }
  return state;
}

test("test_a_snapshot_leaves_the_repos_index_head_status_and_objects_alone", async () => {
  const { repo, shadow } = shadowed(FILES);
  put(repo, "a.txt", "edited by hand\n"); // the user's own work, unstaged
  put(repo, "untracked.txt", "x\n");
  git(repo, "add", "sub/keep.txt");
  const status = git(repo, "status", "--porcelain=v2");
  const before = repoState(repo);
  const win = await shadow.open("c");
  assert.ok(win);
  put(repo, "made/new.txt", "new\n"); // a new file for the shadow to hash: no object of the repo's
  assert.equal((await win.close()).length, 1);
  assert.deepEqual(repoState(repo), before);
  rmSync(path.join(repo, "made"), { recursive: true }); // the command's own file is the user's to see
  assert.equal(git(repo, "status", "--porcelain=v2"), status);
});

test("test_a_folder_outside_git_is_not_watched_and_asking_again_is_fine", async () => {
  const dir = tmpDir();
  const shadow = new Shadow(path.join(dir, "shadow"), path.join(dir, "plain"));
  mkdirSync(path.join(dir, "plain"));
  assert.equal(await shadow.open("c"), null);
  assert.equal(await shadow.open("c"), null);
});

test("test_files_are_named_relative_to_a_folder_inside_the_repo", async () => {
  const { repo, shadow } = shadowed(FILES, "sub");
  const win = await shadow.open("c");
  assert.ok(win);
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
});

test("test_a_window_keeps_the_content_from_before_the_oldest_window_still_open", async () => {
  const { repo, shadow } = shadowed(FILES);
  const background = await shadow.open("c");
  put(repo, "x.txt", "written while the first command ran\n");
  const second = await shadow.open("c");
  put(repo, "x.txt", "and again\n");
  assert.ok(background && second);
  const first = await second.close(); // the command that began first has not ended: x.txt did not exist for it
  assert.deepEqual(
    first.map((c) => [c.file, c.before]),
    [["x.txt", null]],
  );
  assert.deepEqual(
    (await background.close()).map((c) => [c.file, c.before]),
    [["x.txt", null]],
  );
  assert.deepEqual(await background.close(), []); // closed already
});

test("test_undo_keeps_the_content_it_is_given_and_puts_a_removed_folder_back", () => {
  const dir = tmpDir();
  const repo = path.join(dir, "repo");
  mkdirSync(repo);
  put(repo, "sub/was.txt", "now\n"); // what a command left
  const undo = new Undo(path.join(dir, "undo"), repo);
  undo.keep("sub/was.txt", Buffer.from("before\r\n"));
  undo.keep("made.txt", null);
  put(repo, "made.txt", "made by the command\n");
  undo.seal();
  rmSync(path.join(repo, "sub"), { recursive: true }); // the command's last act, after the seal
  undo.seal();
  const { put: back } = undo.restore();
  assert.deepEqual(back.sort(), ["made.txt", "sub/was.txt"]);
  assert.equal(read(repo, "sub/was.txt"), "before\r\n");
  assert.ok(!existsSync(path.join(repo, "made.txt")));
});

/** A lobby over a git repo holding `FILES`; `reject` sends back the chat's open change. */
function chatRepo() {
  const e = chatEnv();
  initRepo(e.repo, FILES);
  const reject = () => {
    const [c] = e.changes.all();
    return e.lobby.answerSlip(CHAT, changeKey(c.id), {
      approved: false,
      reason: "no",
      scope: "once",
      kit: null,
    });
  };
  return { ...e, reject };
}

test("test_a_bash_commands_changes_are_one_change_and_a_reject_puts_them_back_byte_for_byte", async () => {
  const e = chatRepo();
  e.brain.shells = [
    {
      run: () => {
        put(e.repo, "a.txt", "changed\r\nby\r\nbash\r\n"); // tracked, CRLF
        put(e.repo, "made/new.txt", "new\n"); // created in a folder of its own
        rmSync(path.join(e.repo, "sub"), { recursive: true }); // deleted, with its folder
      },
    },
  ];
  await e.turn({});
  const [c, ...more] = e.changes.all();
  assert.equal(more.length, 0);
  assert.equal(c.state, "open");
  assert.deepEqual(c.files.map((f) => f.file).sort(), [
    "a.txt",
    "made/new.txt",
    "sub/del.txt",
    "sub/keep.txt",
  ]);
  assert.equal(c.turns, 1);
  assert.match(e.reject() ?? "", /^change #\d+ rejected: no; put back: /);
  assert.equal(read(e.repo, "a.txt"), "a\r\nb\r\n");
  assert.equal(read(e.repo, "sub/del.txt"), "gone\n"); // its folder is back too
  assert.equal(read(e.repo, "sub/keep.txt"), "stays\n");
  assert.ok(!existsSync(path.join(e.repo, "made/new.txt")));
  await e.orch.waitIdle(); // the turn the Reject asked for
});

test("test_a_command_run_in_the_background_has_its_changes_kept_until_the_turn_ends", async () => {
  const e = chatRepo();
  e.brain.shells = [
    {
      background: true,
      run: () => put(e.repo, "early.txt", "while the call was running\n"),
      later: () => put(e.repo, "a.txt", "written long after the call returned\r\n"),
    },
  ];
  await e.turn({});
  const [c] = e.changes.all();
  assert.deepEqual(c.files.map((f) => f.file).sort(), ["a.txt", "early.txt"]);
  e.reject();
  assert.equal(read(e.repo, "a.txt"), "a\r\nb\r\n");
  assert.ok(!existsSync(path.join(e.repo, "early.txt")));
  await e.orch.waitIdle();
});

test("test_a_command_that_did_not_run_keeps_nothing_and_is_not_watched_after", async () => {
  const e = chatRepo();
  e.brain.shells = [
    {
      denied: true,
      run: () => put(e.repo, "never.txt", "x\n"),
      later: () => put(e.repo, "a.txt", "the user's own edit, after the denial\r\n"), // outside any command
    },
  ];
  await e.turn({});
  assert.deepEqual(e.changes.all(), []);
  assert.equal(read(e.repo, "a.txt"), "the user's own edit, after the denial\r\n");
  assert.ok(!existsSync(path.join(e.repo, "never.txt")));
});

test("test_a_chat_outside_git_keeps_no_shell_changes_and_says_nothing", async () => {
  const e = chatEnv(); // no git repo here
  put(e.repo, "a.txt", "before\n");
  e.brain.shells = [{ run: () => put(e.repo, "a.txt", "after\n") }];
  await e.turn({});
  assert.deepEqual(e.changes.all(), []);
  assert.deepEqual(e.human.notices, []);
  assert.equal(read(e.repo, "a.txt"), "after\n");
});

test("test_a_file_a_file_tool_kept_is_not_given_a_new_before_by_a_later_shell_command", async () => {
  const e = chatRepo();
  e.brain.shells = [{ run: () => put(e.repo, "a.txt", "by bash\r\n") }];
  await e.turn({ "a.txt": "by the tool\r\n" }); // the tool writes first, then bash
  const [c] = e.changes.all();
  assert.deepEqual(
    c.files.map((f) => f.file),
    ["a.txt"],
  );
  e.reject();
  assert.equal(read(e.repo, "a.txt"), "a\r\nb\r\n"); // the content from before the tool, not before bash
  await e.orch.waitIdle();
});

test("test_a_turn_whose_only_write_is_a_shell_command_on_a_file_already_in_the_change_counts", async () => {
  const e = chatRepo();
  await e.turn({ "a.txt": "by the tool\r\n" });
  e.brain.shells = [{ run: () => put(e.repo, "a.txt", "by bash\r\n") }];
  await e.turn({});
  const [c] = e.changes.all();
  assert.equal(c.turns, 2);
});

test("test_a_snapshot_that_cannot_be_made_is_said_once_and_the_turn_goes_on", async () => {
  const e = chatRepo();
  writeFileSync(path.join(e.state), ""); // the shadow's folder cannot be made under a file
  e.brain.shells = [
    { run: () => put(e.repo, "a.txt", "one\r\n") },
    { run: () => put(e.repo, "a.txt", "two\r\n") },
  ];
  await e.turn({});
  assert.deepEqual(e.changes.all(), []);
  const said = e.human.notices.filter(([, text]) => text.startsWith("shell changes not kept: "));
  assert.equal(said.length, 1);
  assert.equal(read(e.repo, "a.txt"), "two\r\n");
});

/** The editor's terminal, lent to the developer through the in-process server, over a chat's `Changes`. */
async function terminal(background: boolean) {
  const dir = realpathSync.native(tmpDir());
  const repo = path.join(dir, "repo");
  initRepo(repo, FILES);
  const changes = new Changes(
    path.join(dir, "events.db"),
    path.join(dir, "state"),
    repo,
    new FakeHumans(),
  );
  const bridge = new Bridge();
  const kit = toolkit(bridge, [{ function: { name: "run_in_terminal", parameters: {} } }], "mcp");
  const server = sdkServer(kit?.functions ?? [], null, changes.shellWatch("vscode:1"));
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "t", version: "1" });
  await Promise.all([server.instance.connect(b), client.connect(a)]);
  changes.begin("vscode:1");
  const call = client.callTool({
    name: "run_in_terminal",
    arguments: { command: "make", isBackground: background },
  });
  let sent = bridge.take(0);
  for (let i = 0; sent.length === 0 && i < 1000; i++) {
    await sleep(5);
    sent = bridge.take(0);
  }
  assert.equal(sent.length, 1);
  put(repo, "a.txt", "by the terminal\r\n"); // VS Code runs the command it was sent
  put(repo, "made/new.txt", "new\n");
  bridge.resolve({ [sent[0].id]: "ran" });
  await call;
  put(repo, "late.txt", "after the call returned\n");
  await changes.end("vscode:1", "done");
  await client.close();
  return { repo, changes };
}

test("test_a_command_the_editors_terminal_runs_is_in_the_developers_change_like_bash", async () => {
  const { repo, changes } = await terminal(false);
  const [c] = changes.all();
  assert.deepEqual(c.files.map((f) => f.file).sort(), ["a.txt", "made/new.txt"]); // not late.txt: the call was over
  assert.ok(changes.answer("vscode:1", changeKey(c.id), false, "no")?.note.includes("put back"));
  assert.equal(read(repo, "a.txt"), "a\r\nb\r\n");
  assert.ok(!existsSync(path.join(repo, "made/new.txt")));
});

test("test_a_command_the_editors_terminal_runs_in_the_background_is_watched_until_the_turn_ends", async () => {
  const { changes } = await terminal(true);
  const [c] = changes.all();
  assert.deepEqual(c.files.map((f) => f.file).sort(), ["a.txt", "late.txt", "made/new.txt"]);
});

test("test_a_background_terminal_call_that_throws_stops_watching_at_once", async () => {
  const dir = realpathSync.native(tmpDir());
  const repo = path.join(dir, "repo");
  initRepo(repo, FILES);
  const changes = new Changes(
    path.join(dir, "events.db"),
    path.join(dir, "state"),
    repo,
    new FakeHumans(),
  );
  const term = newHarnessTool({
    name: "run_in_terminal",
    description: "d",
    schema: { type: "object", properties: {} },
    shell: () => true, // in the background
    handler: async () => {
      throw new Error("the editor is gone"); // no command ran
    },
  });
  const server = sdkServer([term], null, changes.shellWatch("vscode:1"));
  const [a, b] = InMemoryTransport.createLinkedPair();
  const client = new Client({ name: "t", version: "1" });
  await Promise.all([server.instance.connect(b), client.connect(a)]);
  changes.begin("vscode:1");
  const res = await client.callTool({ name: "run_in_terminal", arguments: {} });
  assert.equal(res.isError, true);
  put(repo, "a.txt", "a hand edit after the failed call\r\n"); // nothing of the developer's
  await changes.end("vscode:1", "done");
  await client.close();
  assert.deepEqual(changes.all(), []); // the window closed with the call: no change
});

test("test_the_repos_own_git_config_and_attributes_are_not_read_or_written", async () => {
  const { repo, shadow } = shadowed(FILES);
  git(repo, "config", "core.splitIndex", "true");
  put(repo, ".git/info/attributes", "* text\n"); // would turn CRLF into LF when a file is added
  put(repo, ".git/info/exclude", "excluded.txt\n"); // the user's own ignores still apply
  put(repo, "a.txt", "a\r\nb\r\n");
  git(repo, "status"); // splitIndex may write its shared index here; it is the baseline
  const state = repoState(repo);
  const win = await shadow.open("c");
  assert.ok(win);
  put(repo, "a.txt", "a\r\nB\r\n");
  put(repo, "excluded.txt", "x\n");
  put(repo, "made.txt", "new\n");
  const changes = (await win.close()).sort((x, y) => (x.file < y.file ? -1 : 1));
  assert.deepEqual(
    changes.map((c) => c.file),
    ["a.txt", "made.txt"],
  );
  assert.equal(changes[0].before?.toString("latin1"), "a\r\nb\r\n"); // not what the attributes make of it
  assert.deepEqual(repoState(repo), state); // not a file added, changed or removed
});

/** A `Changes` over a git repo of `FILES`, with `state` as its state folder. */
function changesIn(state = "state") {
  const dir = realpathSync.native(tmpDir());
  const repo = path.join(dir, "repo");
  initRepo(repo, FILES);
  const human = new FakeHumans();
  return {
    dir,
    repo,
    human,
    changes: new Changes(path.join(dir, "events.db"), path.join(dir, state), repo, human),
  };
}

test("test_a_command_of_one_chat_does_not_put_its_files_into_another_chats_change", async () => {
  const { repo, changes } = changesIn();
  changes.begin("a");
  changes.begin("b");
  const a = changes.shellWatch("a");
  const b = changes.shellWatch("b");
  await a.before("a1", true); // a command of chat a that goes on in the background
  put(repo, "a.txt", "by a\n");
  await b.before("b1", false);
  put(repo, "b.txt", "by b\n");
  await b.after("b1");
  await changes.end("b", "done");
  await changes.end("a", "done");
  const files = (chat: string) =>
    changes
      .all()
      .filter((c) => c.chat === chat)
      .flatMap((c) => c.files.map((f) => f.file));
  assert.deepEqual(files("b"), ["b.txt"]); // not a.txt, which chat a's command wrote before b's began
  assert.ok(files("a").includes("a.txt"));
});

test("test_a_shell_command_that_cannot_be_watched_is_said_in_each_chat_once", async () => {
  const { dir, human, changes } = changesIn();
  writeFileSync(path.join(dir, "state"), ""); // the shadow's folder cannot be made under a file
  for (const chat of ["a", "b"]) changes.begin(chat);
  for (const chat of ["a", "b", "a", "b"]) await changes.shellWatch(chat).before("x", false);
  const said = human.notices.filter(([, text]) => text.startsWith("shell changes not kept: "));
  assert.deepEqual(said.map(([chat]) => chat).sort(), ["a", "b"]);
});

/** A window over a repo with a file another process holds open: the file is left out, the rest is kept. */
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
      (await win.close()).map((c) => c.file),
      ["made.txt"],
    );
  } finally {
    holder.kill();
  }
}

test("test_a_file_git_cannot_read_is_left_out_and_the_rest_of_the_snapshot_is_kept", async (t) => {
  if (process.platform !== "win32") return t.skip("locks a file the Windows way");
  await leavesOutALockedFile();
});

test("test_a_file_git_cannot_read_is_left_out_whatever_language_git_speaks", async (t) => {
  if (process.platform !== "win32") return t.skip("locks a file the Windows way");
  // a git that has translations (this machine's has none, so here it only guards) speaks German by these
  await withEnv(
    { LC_ALL: "de_DE.UTF-8", LANG: "de_DE.UTF-8", LANGUAGE: "de" },
    leavesOutALockedFile,
  );
});

test("test_a_window_still_opening_when_the_turn_ends_is_closed_with_it_and_cannot_take_a_hand_edit_later", async () => {
  const { repo, changes } = changesIn();
  changes.begin("a");
  const watch = changes.shellWatch("a");
  await watch.before("bg", true);
  const opening = watch.before("x", false); // a call that never comes back; its snapshot holds the lock
  await sleep(20);
  await changes.end("a", "stopped"); // its release is queued behind the opening one
  await opening;
  put(repo, "a.txt", "mine\n"); // the human's own edit between the turns
  changes.begin("a");
  await watch.before("y", false);
  put(repo, "d.txt", "by the next turn\n");
  await watch.after("y");
  await changes.end("a", "done");
  const [c] = changes.all();
  assert.deepEqual(
    c.files.map((f) => f.file),
    ["d.txt"],
  );
  changes.answer("a", changeKey(c.id), false, "no");
  assert.equal(read(repo, "a.txt"), "mine\n");
  assert.ok(!existsSync(path.join(repo, "d.txt")));
});

test("test_a_command_that_failed_or_was_denied_in_the_background_stops_being_watched", async () => {
  const { repo, changes } = changesIn();
  changes.begin("a");
  const watch = changes.shellWatch("a");
  await watch.before("bg", true);
  put(repo, "early.txt", "while it was being refused\n");
  await watch.after("bg", true); // denied or failed: nothing runs on in the background
  put(repo, "late.txt", "written by someone else afterwards\n");
  await changes.end("a", "done");
  const [c] = changes.all();
  assert.deepEqual(
    c.files.map((f) => f.file),
    ["early.txt"],
  );
});

test("test_a_file_a_tool_writes_after_a_background_command_changed_it_is_put_back_as_it_was_before_both", async () => {
  const { repo, changes } = changesIn();
  changes.begin("a");
  const watch = changes.shellWatch("a");
  await watch.before("bg", true);
  put(repo, "a.txt", "by the command\r\n");
  changes.keep("a", path.join(repo, "a.txt")); // the file tool's write is about to happen
  put(repo, "a.txt", "by the tool\r\n");
  await changes.end("a", "done");
  const [c] = changes.all();
  changes.answer("a", changeKey(c.id), false, "no");
  assert.equal(read(repo, "a.txt"), "a\r\nb\r\n");
});

test("test_a_file_kept_before_a_window_opened_keeps_its_first_before", async () => {
  const { repo, changes } = changesIn();
  changes.begin("a");
  changes.keep("a", path.join(repo, "a.txt")); // the tool is first
  put(repo, "a.txt", "by the tool\r\n");
  const watch = changes.shellWatch("a");
  await watch.before("c", false);
  put(repo, "a.txt", "by the command\r\n");
  await watch.after("c");
  await changes.end("a", "done");
  const [c] = changes.all();
  changes.answer("a", changeKey(c.id), false, "no");
  assert.equal(read(repo, "a.txt"), "a\r\nb\r\n");
});

test("test_the_objects_are_deleted_when_over_the_limit_once_no_window_is_open", async () => {
  const dir = realpathSync.native(tmpDir());
  const repo = path.join(dir, "repo");
  initRepo(repo, FILES);
  const objects = path.join(dir, "shadow", "objects");
  const shadow = new Shadow(path.join(dir, "shadow"), repo, 1);
  const background = await shadow.open("c");
  assert.ok(background);
  put(repo, "made.txt", "new\n");
  const other = await shadow.open("c");
  await other?.close();
  await shadow.settle();
  assert.ok(existsSync(objects)); // a window is open: nothing is deleted under it
  assert.deepEqual(
    (await background.close()).map((c) => c.file),
    ["made.txt"],
  );
  await shadow.settle();
  assert.ok(!existsSync(objects)); // over the limit, and no window left
  const again = await shadow.open("c"); // it starts over
  put(repo, "more.txt", "x\n");
  assert.deepEqual(
    (await again?.close())?.map((c) => c.file),
    ["more.txt"],
  );
});
