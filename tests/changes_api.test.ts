import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { MAX_DIFF } from "../src/chat/changes.ts";
import type { BrainRequest, BrainResult } from "../src/core/domain.ts";
import { CHECKS_FILE } from "../src/core/flow.ts";
import { Users } from "../src/core/users.ts";
import type { ChangeBody, ChangeDiffBody, StatusBody } from "../src/core/wire.ts";
import { asking } from "../src/server/slips.ts";
import { diffLines } from "../ui/src/blocks.ts";
import { companyApp, personalApp, startServer, tmpDir } from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";
import { CHAT, GREEN, nodeCommandJson, ScriptedWriter } from "./support/writer.ts";

/** A developer that deletes `gone.txt` (kept first, as a file tool would) in its first turn, before it writes its script. */
class Remover extends ScriptedWriter {
  private removed = false;

  override async run(
    request: BrainRequest,
    trace?: Parameters<ScriptedWriter["run"]>[1],
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    if (request.claudeCode && !this.removed) {
      this.removed = true;
      const file = path.join(this.repo, "gone.txt");
      request.beforeWrite?.(file);
      rmSync(file);
    }
    return super.run(request, trace, signal);
  }
}

/** A personal server over a repo (with `toml` as its checks file) whose developer is `brain`. */
async function serve(
  toml = "",
  make: (repo: string) => ScriptedWriter = (repo) => new ScriptedWriter(repo),
) {
  const dir = tmpDir();
  const repo = path.join(dir, "repo");
  mkdirSync(path.join(repo, ".luxebots"), { recursive: true });
  if (toml) writeFileSync(path.join(repo, CHECKS_FILE), toml, "utf-8");
  const brain = make(repo);
  const { app, project } = personalApp(dir, brain, { repo });
  const server = await startServer(app);
  const get = async <T>(url: string): Promise<{ status: number; body: T }> => {
    const r = await fetch(`${server.url}${url}`);
    return { status: r.status, body: (await r.json()) as T };
  };
  const change = (chat = CHAT) => get<ChangeBody>(`/api/changes?chat=${encodeURIComponent(chat)}`);
  const diff = (file: string, chat = CHAT) =>
    get<ChangeDiffBody & { error?: string }>(
      `/api/changes/diff?chat=${encodeURIComponent(chat)}&file=${encodeURIComponent(file)}`,
    );
  /** One developer turn that writes `files`, over when its change is up for a human. */
  const turn = async (files: Record<string, string>) => {
    brain.script = files;
    await project.lobby.say("go", { chat: CHAT }).promise;
    await project.orch.waitIdle();
  };
  return { repo, brain, project, server, change, diff, turn, get };
}

test("test_the_change_of_a_chat_is_listed_while_open_gone_once_approved_and_the_status_names_the_preview", async () => {
  {
    // the change of a running turn is listed and waits for a slip once the turn is over
    freshHome();
    const s = await serve(GREEN);
    try {
      assert.deepEqual((await s.change()).body, { change: null }); // nothing written yet
      s.brain.hang = true;
      s.brain.script = { "a.txt": "one\ntwo\n" };
      const running = s.project.lobby.say("go", { chat: CHAT });
      await s.brain.hanging.promise; // the developer wrote and now waits to be stopped
      const live = (await s.change()).body.change;
      assert.ok(live);
      assert.equal(live.waiting, false);
      assert.deepEqual(live.files, [
        { file: "a.txt", removed: 0, added: 2, endings: 0, edited: false },
      ]);
      assert.deepEqual(live.checks, []); // no round yet
      assert.equal((await s.diff("a.txt")).status, 200); // its diff reads while the turn runs

      s.brain.hang = false; // the turn after it runs to its end
      s.project.lobby.stop(CHAT);
      await running.promise.catch(() => {});
      await s.project.orch.waitIdle();
      const over = (await s.change()).body.change;
      assert.ok(over);
      assert.equal(over.id, live.id);
      assert.equal(over.waiting, true); // the stopped turn left its change up for a human
      assert.deepEqual(over.files, live.files);
      assert.deepEqual(over.checks, []); // a stopped turn runs no check
      assert.equal(s.project.changes.asking(CHAT), `change:${over.id}`);

      await s.turn({ "b.txt": "y\n" }); // the next turn adds to the same change, and the checks run
      const more = (await s.change()).body.change;
      assert.equal(more?.id, live.id);
      assert.deepEqual(
        more?.files.map((f) => f.file),
        ["a.txt", "b.txt"],
      );
      assert.deepEqual(more?.checks, [{ name: "tests", ok: true }]);
    } finally {
      await s.server.close();
    }
  }
  {
    // a chat with no open change gets null and an approved change is gone
    freshHome();
    const s = await serve();
    try {
      assert.deepEqual((await s.change()).body, { change: null });
      assert.deepEqual((await s.change("web:other")).body, { change: null });
      assert.deepEqual((await s.get<ChangeBody>("/api/changes")).body, { change: null }); // no chat: the default one
      await s.turn({ "a.txt": "x\n" });
      const open = (await s.change()).body.change;
      assert.ok(open);
      assert.deepEqual((await s.change("web:other")).body, { change: null }); // another chat's, not this one's
      const key = asking(s.project, CHAT).change;
      assert.ok(key);
      await fetch(`${s.server.url}/api/slips/answer`, {
        method: "POST",
        body: JSON.stringify({ channel: CHAT, key, approved: true }),
      });
      assert.deepEqual((await s.change()).body, { change: null });
      assert.equal((await s.diff("a.txt")).status, 404); // nothing left to show
    } finally {
      await s.server.close();
    }
  }
  {
    // status names the repos staging url for the preview pane
    freshHome();
    const staging = (url: string) =>
      `[staging]\nrun = ${nodeCommandJson("0")}\nurl = ${JSON.stringify(url)}\n${GREEN}`;
    const preview = async (toml: string) => {
      const s = await serve(toml);
      try {
        return (await s.get<StatusBody>("/api/status")).body.preview;
      } finally {
        await s.server.close();
      }
    };
    assert.equal(await preview(staging("http://localhost:5173")), "http://localhost:5173");
    assert.equal(await preview(GREEN), null); // the repo declares no app
    assert.equal(await preview(""), null); // no checks file at all
    assert.equal(await preview("[staging]\nurl = 'http://localhost:1'\n"), null); // a file that does not load (no run)
    assert.equal(await preview("this is not toml ="), null);
  }
  {
    // a company server answers no change, no preview and no files
    freshHome();
    const users = new Users(path.join(tmpDir(), "users.json"));
    const key = users.add("alice");
    const server = await startServer(companyApp(users).app);
    try {
      const get = async <T>(url: string) =>
        (await (
          await fetch(`${server.url}${url}`, { headers: { authorization: `Bearer ${key}` } })
        ).json()) as T;
      assert.deepEqual(await get<ChangeBody>(`/api/changes?chat=${CHAT}`), { change: null });
      assert.equal((await get<StatusBody>("/api/status")).preview, null);
      const gone = await fetch(`${server.url}/api/changes/diff?chat=${CHAT}&file=a.txt`, {
        headers: { authorization: `Bearer ${key}` },
      });
      assert.equal(gone.status, 404);
      for (const what of ["changes", "code"])
        assert.equal((await fetch(`${server.url}/api/${what}?chat=${CHAT}`)).status, 401); // no key, no answer
      assert.deepEqual(await get("/api/code"), { error: "The code is not on this server." });
    } finally {
      await server.close();
    }
  }
});

test("test_a_changed_file_is_listed_with_its_diff_as_a_reject_puts_it_back_and_the_odd_ones_say_so", async () => {
  {
    // a file that is not part of the change is 404 and the path is not joined to the repo
    freshHome();
    const s = await serve();
    try {
      writeFileSync(path.join(s.repo, "other.txt"), "not touched\n");
      writeFileSync(path.join(s.repo, "same.txt"), "as it was\n");
      writeFileSync(path.join(path.dirname(s.repo), "secret.txt"), "outside\n");
      await s.turn({ "a.txt": "x\n", "same.txt": "as it was\n" }); // same.txt is written, with what it held
      assert.deepEqual(
        (await s.change()).body.change?.files.map((f) => f.file),
        ["a.txt"],
      );
      assert.equal((await s.diff("a.txt")).status, 200);
      for (const file of [
        "other.txt",
        "same.txt", // kept, but nothing in it differs from before: not part of the change
        "../secret.txt",
        "..\\secret.txt",
        path.join(path.dirname(s.repo), "secret.txt"),
        "./a.txt",
        "sub/../a.txt",
        "__proto__",
        "constructor",
        "",
      ]) {
        const r = await s.diff(file);
        assert.equal(r.status, 404, `file=${JSON.stringify(file)}`);
        assert.match(r.body.error ?? "", /not part of the change/);
      }
      assert.equal((await s.diff("a.txt", "web:other")).status, 404); // another chat has no change
    } finally {
      await s.server.close();
    }
  }
  {
    // a new file is all added lines and a deleted file all removed
    freshHome();
    const s = await serve("", (repo) => new Remover(repo));
    try {
      writeFileSync(path.join(s.repo, "gone.txt"), "old one\nold two\n");
      writeFileSync(path.join(s.repo, "edit.txt"), "a\nb\nc\nd\ne\nf\ng\nh\ni\nj\n");
      await s.turn({
        "made/new.txt": "n1\nn2\nn3\n",
        "edit.txt": "a\nb\nc\nd\nE\nf\ng\nh\ni\nj\n",
      });
      const [made, gone, edit] = await Promise.all([
        s.diff("made/new.txt"),
        s.diff("gone.txt"),
        s.diff("edit.txt"),
      ]);
      assert.deepEqual(made.body, {
        file: "made/new.txt",
        diff: "--- made/new.txt\n+++ made/new.txt\n@@ -0,0 +1,3 @@\n+n1\n+n2\n+n3",
        binary: false,
        endings: "",
        truncated: false,
      });
      assert.deepEqual(gone.body, {
        file: "gone.txt",
        diff: "--- gone.txt\n+++ gone.txt\n@@ -1,2 +0,0 @@\n-old one\n-old two",
        binary: false,
        endings: "",
        truncated: false,
      });
      // three lines of context round the change, a hunk header that says where
      assert.equal(
        edit.body.diff,
        "--- edit.txt\n+++ edit.txt\n@@ -2,7 +2,7 @@\n b\n c\n d\n-e\n+E\n f\n g\n h",
      );
      // the web reads it with the transcript's own `diffLines`
      assert.deepEqual(
        diffLines(edit.body.diff).map((l) => l.k),
        ["hunk", "ctx", "ctx", "ctx", "del", "add", "ctx", "ctx", "ctx"],
      );
      const { files } = (await s.change()).body.change ?? { files: [] };
      assert.deepEqual(files.map((f) => `${f.file} +${f.added} -${f.removed}`).sort(), [
        "edit.txt +1 -1",
        "gone.txt +0 -2",
        "made/new.txt +3 -0",
      ]);
    } finally {
      await s.server.close();
    }
  }
  {
    // the diff shown is what a reject puts back
    freshHome();
    const s = await serve("", (repo) => new Remover(repo));
    try {
      writeFileSync(path.join(s.repo, "gone.txt"), "old one\nold two\n");
      writeFileSync(path.join(s.repo, "edit.txt"), "a\nb\nc\nd\ne\nf\n");
      await s.turn({ "made/new.txt": "n1\nn2\n", "edit.txt": "a\nb\nc\nD\ne\nf\n" });
      // the side of each diff that a Reject restores: its context and removed lines, as the file's text
      const before = async (file: string) => {
        const lines = (await s.diff(file)).body.diff
          .split("\n")
          .slice(2) // the `---` and `+++` header
          .filter((l) => !l.startsWith("@@") && !l.startsWith("+"))
          .map((l) => l.slice(1));
        return lines.length === 0 ? "" : `${lines.join("\n")}\n`;
      };
      const shown = {
        "gone.txt": await before("gone.txt"),
        "edit.txt": await before("edit.txt"),
        "made/new.txt": await before("made/new.txt"),
      };
      assert.deepEqual(shown, {
        "gone.txt": "old one\nold two\n",
        "edit.txt": "a\nb\nc\nd\ne\nf\n",
        "made/new.txt": "",
      });

      const key = asking(s.project, CHAT).change;
      const rejected = await fetch(`${s.server.url}/api/slips/answer`, {
        method: "POST",
        body: JSON.stringify({ channel: CHAT, key, approved: false, reason: "no" }),
      });
      assert.equal(rejected.status, 200);
      await s.project.orch.waitIdle(); // the turn a Reject asks the developer for
      const now = (rel: string) =>
        existsSync(path.join(s.repo, rel)) ? readFileSync(path.join(s.repo, rel), "utf-8") : "";
      assert.deepEqual(
        {
          "gone.txt": now("gone.txt"),
          "edit.txt": now("edit.txt"),
          "made/new.txt": now("made/new.txt"),
        },
        shown,
      );
      assert.deepEqual((await s.change()).body, { change: null }); // and the pane has nothing left to show
    } finally {
      await s.server.close();
    }
  }
  {
    // a binary file says so and carries no text
    freshHome();
    const s = await serve();
    try {
      await s.turn({ "pic.bin": "GIF89a\u0000\u0001\u0002 not text", "a.txt": "x\n" });
      const r = await s.diff("pic.bin");
      assert.equal(r.status, 200);
      assert.deepEqual(r.body, {
        file: "pic.bin",
        diff: "",
        endings: "",
        binary: true,
        truncated: false,
      });
      const listed = (await s.change()).body.change?.files.map((f) => f.file);
      assert.ok(listed?.includes("pic.bin")); // listed, though its lines are not counted
    } finally {
      await s.server.close();
    }
  }
  {
    // a long diff is cut and says so
    freshHome();
    const s = await serve();
    try {
      const lines = Array.from({ length: MAX_DIFF + 50 }, (_, i) => `line ${i}`);
      await s.turn({ "big.txt": `${lines.join("\n")}\n`, "small.txt": "x\n" });
      const big = (await s.diff("big.txt")).body;
      assert.equal(big.truncated, true);
      assert.equal(big.diff.split("\n").length, MAX_DIFF);
      assert.ok(big.diff.endsWith(`+line ${MAX_DIFF - 4}`)); // header (3 lines) + the first lines of the file
      assert.equal((await s.diff("small.txt")).body.truncated, false);
    } finally {
      await s.server.close();
    }
  }
});

test("test_a_file_is_marked_edited_only_when_the_human_edited_it_after_the_turn_and_endings_say_so", async () => {
  {
    // a file that only changed its line endings says so in the list and the diff
    freshHome();
    const s = await serve();
    try {
      writeFileSync(path.join(s.repo, "crlf.txt"), "one\r\ntwo\r\nthree\r\n");
      writeFileSync(path.join(s.repo, "both.txt"), "a\r\nb\r\nc\r\n");
      await s.turn({ "crlf.txt": "one\ntwo\nthree\n", "both.txt": "a\nB\nc\n" });
      const files = (await s.change()).body.change?.files;
      assert.deepEqual(
        files?.map((f) => `${f.file} +${f.added} -${f.removed} eol ${f.endings}`).sort(),
        ["both.txt +1 -1 eol 2", "crlf.txt +0 -0 eol 3"],
      );
      const only = (await s.diff("crlf.txt")).body;
      assert.equal(only.endings, "Line endings changed: CRLF to LF, 3 lines");
      assert.equal(only.diff, "--- crlf.txt\n+++ crlf.txt"); // nothing to draw: the note says what changed
      const both = (await s.diff("both.txt")).body;
      assert.equal(both.endings, "Line endings changed: CRLF to LF, 2 lines");
      assert.equal(both.diff, "--- both.txt\n+++ both.txt\n@@ -1,3 +1,3 @@\n a\n-b\n+B\n c"); // readable, no `\r`
      // the slip a human answers says it too
      const [ask] = s.project.changes.slips();
      assert.match(ask.text, /- crlf\.txt \(\+0 -0, line endings of 3 lines\)/);
      assert.match(ask.text, /- both\.txt \(\+1 -1, line endings of 2 lines\)/);
    } finally {
      await s.server.close();
    }
  }
  {
    // a file the human edited after the turn is marked and a reject leaves it
    freshHome();
    const s = await serve();
    try {
      await s.turn({ "a.txt": "x\n", "b.txt": "y\n" });
      const edited = async () =>
        (await s.change()).body.change?.files.filter((f) => f.edited).map((f) => f.file);
      assert.deepEqual(await edited(), []);
      writeFileSync(path.join(s.repo, "a.txt"), "the human's\n");
      assert.deepEqual(await edited(), ["a.txt"]);
      assert.equal((await s.diff("a.txt")).body.diff.includes("+the human's"), true); // the diff is the file as it is now
      const key = asking(s.project, CHAT).change;
      await fetch(`${s.server.url}/api/slips/answer`, {
        method: "POST",
        body: JSON.stringify({ channel: CHAT, key, approved: false, reason: "no" }),
      });
      await s.project.orch.waitIdle();
      assert.equal(readFileSync(path.join(s.repo, "a.txt"), "utf-8"), "the human's\n"); // left as it is
      assert.equal(existsSync(path.join(s.repo, "b.txt")), false); // put back
    } finally {
      await s.server.close();
    }
  }
  {
    // a file is not marked edited while the turn still writes into the change
    freshHome();
    const s = await serve();
    try {
      await s.turn({ "a.txt": "x\n" });
      s.brain.hang = true;
      s.brain.script = { "b.txt": "y\n" };
      const running = s.project.lobby.say("go", { chat: CHAT });
      await s.brain.hanging.promise; // the second turn wrote b.txt; a.txt was sealed by the first
      writeFileSync(path.join(s.repo, "a.txt"), "typed meanwhile\n");
      assert.deepEqual(
        (await s.change()).body.change?.files.map((f) => f.edited),
        [false, false],
      );
      s.brain.hang = false;
      s.project.lobby.stop(CHAT);
      await running.promise.catch(() => {});
      await s.project.orch.waitIdle();
    } finally {
      await s.server.close();
    }
  }
  {
    // a shell command of a later turn does not make the developers own file look edited
    freshHome();
    const s = await serve();
    try {
      const git = (...args: string[]) =>
        execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", ...args], {
          cwd: s.repo,
          stdio: "ignore",
        });
      git("init", "-q");
      git("add", "-A");
      git("commit", "-q", "-m", "init", "--allow-empty");
      await s.turn({ "a.txt": "x\n" }); // the first turn wrote it and sealed the change
      s.brain.hang = true;
      s.brain.shells = [
        { background: true, run: () => writeFileSync(path.join(s.repo, "a.txt"), "formatted\n") },
      ];
      const running = s.project.lobby.say("format it", { chat: CHAT });
      await s.brain.hanging.promise; // the command ran; its window stays open until the turn ends
      const marked = async () =>
        (await s.change()).body.change?.files.filter((f) => f.edited).map((f) => f.file);
      assert.deepEqual(await marked(), []); // the developer's command, not the human
      s.brain.hang = false;
      s.project.lobby.stop(CHAT);
      await running.promise.catch(() => {});
      await s.project.orch.waitIdle();
      assert.deepEqual(await marked(), []); // and not once the turn is over either
      assert.ok((await s.diff("a.txt")).body.diff.includes("+formatted"));
    } finally {
      await s.server.close();
    }
  }
});
