import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { MAX_DIFF_LINES } from "../src/chat/changes.ts";
import type { BrainRequest, BrainResult } from "../src/core/domain.ts";
import { CHECKS_FILE } from "../src/core/flow.ts";
import { Users } from "../src/core/users.ts";
import type { ChangeBody, ChangeDiffBody, StatusBody } from "../src/core/wire.ts";
import { asking } from "../src/server/slips.ts";
import { diffLines } from "../ui/src/blocks.ts";
import {
  companyApp,
  freshHome,
  personalApp,
  startServer,
  temporaryFolder,
} from "./support/helpers.ts";
import { CHAT, nodeCommandJson, PASSING_CHECKS_TOML, ScriptedWriter } from "./support/writer.ts";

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
      request.hooks.beforeWrite?.(file);
      rmSync(file);
    }
    return super.run(request, trace, signal);
  }
}

type Answer<T> = { status: number; body: T };
interface ChangeApp {
  repo: string;
  brain: ScriptedWriter;
  project: ReturnType<typeof personalApp>["project"];
  server: Awaited<ReturnType<typeof startServer>>;
  change: (chat?: string) => Promise<Answer<ChangeBody>>;
  diff: (file: string, chat?: string) => Promise<Answer<ChangeDiffBody & { error?: string }>>;
  turn: (files: Record<string, string>) => Promise<void>;
  get: <T>(url: string) => Promise<Answer<T>>;
}

async function serve(
  toml = "",
  make: (repo: string) => ScriptedWriter = (repo: string): ScriptedWriter =>
    new ScriptedWriter(repo),
): Promise<ChangeApp> {
  const dir = temporaryFolder();
  const repo = path.join(dir, "repo");
  mkdirSync(path.join(repo, ".luxebots"), { recursive: true });
  if (toml) writeFileSync(path.join(repo, CHECKS_FILE), toml, "utf-8");
  const brain = make(repo);
  const { app, project } = personalApp(dir, brain, { repo });
  const server = await startServer(app);
  const get = async <T>(url: string): Promise<{ status: number; body: T }> => {
    const reply = await fetch(`${server.url}${url}`);
    return { status: reply.status, body: (await reply.json()) as T };
  };
  const change = (chat = CHAT): Promise<Answer<ChangeBody>> =>
    get<ChangeBody>(`/api/changes?chat=${encodeURIComponent(chat)}`);
  const diff = (file: string, chat = CHAT): Promise<Answer<ChangeDiffBody & { error?: string }>> =>
    get<ChangeDiffBody & { error?: string }>(
      `/api/changes/diff?chat=${encodeURIComponent(chat)}&file=${encodeURIComponent(file)}`,
    );
  const turn = async (files: Record<string, string>): Promise<void> => {
    brain.script = files;
    await project.lobby.say("go", { chat: CHAT }).promise;
    await project.orch.waitIdle();
  };
  return { repo, brain, project, server, change, diff, turn, get };
}

test("test_the_change_of_a_chat_is_listed_while_open_gone_once_approved_and_the_status_names_the_preview", async () => {
  {
    freshHome();
    const app = await serve(PASSING_CHECKS_TOML);
    try {
      assert.deepEqual((await app.change()).body, { change: null }, "nothing written yet");
      app.brain.hang = true;
      app.brain.script = { "a.txt": "one\ntwo\n" };
      const running = app.project.lobby.say("go", { chat: CHAT });
      await app.brain.hanging.promise;
      const live = (await app.change()).body.change;
      assert.ok(live);
      assert.equal(live.waiting, false);
      assert.deepEqual(live.files, [
        { file: "a.txt", removed: 0, added: 2, endings: 0, edited: false },
      ]);
      assert.deepEqual(live.checks, [], "no round yet");
      assert.equal((await app.diff("a.txt")).status, 200, "its diff reads while the turn runs");

      app.brain.hang = false;
      app.project.lobby.stop(CHAT);
      await running.promise.catch(() => {});
      await app.project.orch.waitIdle();
      const over = (await app.change()).body.change;
      assert.ok(over);
      assert.equal(over.id, live.id);
      assert.equal(over.waiting, true, "the stopped turn left its change up for a human");
      assert.deepEqual(over.files, live.files);
      assert.deepEqual(over.checks, [], "a stopped turn runs no check");
      assert.equal(app.project.changes.slipKeyOf(CHAT), `change:${over.id}`);

      await app.turn({ "b.txt": "y\n" });
      const more = (await app.change()).body.change;
      assert.equal(more?.id, live.id);
      assert.deepEqual(
        more?.files.map((f) => f.file),
        ["a.txt", "b.txt"],
      );
      assert.deepEqual(more?.checks, [{ name: "tests", ok: true }]);
    } finally {
      await app.server.close();
    }
  }
  {
    freshHome();
    const app = await serve();
    try {
      assert.deepEqual((await app.change()).body, { change: null });
      assert.deepEqual((await app.change("web:other")).body, { change: null });
      assert.deepEqual(
        (await app.get<ChangeBody>("/api/changes")).body,
        { change: null },
        "no chat: the default one",
      );
      await app.turn({ "a.txt": "x\n" });
      const open = (await app.change()).body.change;
      assert.ok(open);
      assert.deepEqual(
        (await app.change("web:other")).body,
        { change: null },
        "another chat's, not this one's",
      );
      const key = asking(app.project, CHAT).change;
      assert.ok(key);
      await fetch(`${app.server.url}/api/slips/answer`, {
        method: "POST",
        body: JSON.stringify({ channel: CHAT, key, approved: true }),
      });
      assert.deepEqual((await app.change()).body, { change: null });
      assert.equal((await app.diff("a.txt")).status, 404, "nothing left to show");
    } finally {
      await app.server.close();
    }
  }
  {
    freshHome();
    const staging = (url: string): string =>
      `[staging]\nrun = ${nodeCommandJson("0")}\nurl = ${JSON.stringify(url)}\n${PASSING_CHECKS_TOML}`;
    const preview = async (toml: string): Promise<string | null> => {
      const app = await serve(toml);
      try {
        return (await app.get<StatusBody>("/api/status")).body.preview;
      } finally {
        await app.server.close();
      }
    };
    assert.equal(await preview(staging("http://localhost:5173")), "http://localhost:5173");
    assert.equal(await preview(PASSING_CHECKS_TOML), null, "the repo declares no app");
    assert.equal(await preview(""), null, "no checks file at all");
    assert.equal(
      await preview("[staging]\nurl = 'http://localhost:1'\n"),
      null,
      "a file that does not load (no run)",
    );
    assert.equal(await preview("this is not toml ="), null);
  }
  {
    freshHome();
    const users = new Users(path.join(temporaryFolder(), "users.json"));
    const key = users.add("alice");
    const server = await startServer(companyApp(users).app);
    try {
      const get = async <T>(url: string): Promise<T> =>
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
        assert.equal(
          (await fetch(`${server.url}/api/${what}?chat=${CHAT}`)).status,
          401,
          "no key, no answer",
        );
      assert.deepEqual(await get("/api/code"), { error: "The code is not on this server." });
    } finally {
      await server.close();
    }
  }
});

test("test_a_changed_file_is_listed_with_its_diff_as_a_reject_puts_it_back_and_the_odd_ones_say_so", async () => {
  {
    freshHome();
    const app = await serve();
    try {
      writeFileSync(path.join(app.repo, "other.txt"), "not touched\n");
      writeFileSync(path.join(app.repo, "same.txt"), "as it was\n");
      writeFileSync(path.join(path.dirname(app.repo), "secret.txt"), "outside\n");
      await app.turn({ "a.txt": "x\n", "same.txt": "as it was\n" });
      assert.deepEqual(
        (await app.change()).body.change?.files.map((f) => f.file),
        ["a.txt"],
      );
      assert.equal((await app.diff("a.txt")).status, 200);
      for (const file of [
        "other.txt",
        "same.txt",
        "../secret.txt",
        "..\\secret.txt",
        path.join(path.dirname(app.repo), "secret.txt"),
        "./a.txt",
        "sub/../a.txt",
        "__proto__",
        "constructor",
        "",
      ]) {
        const reply = await app.diff(file);
        assert.equal(reply.status, 404, `file=${JSON.stringify(file)}`);
        assert.match(reply.body.error ?? "", /not part of the change/);
      }
      assert.equal(
        (await app.diff("a.txt", "web:other")).status,
        404,
        "another chat has no change",
      );
    } finally {
      await app.server.close();
    }
  }
  {
    freshHome();
    const app = await serve("", (repo) => new Remover(repo));
    try {
      writeFileSync(path.join(app.repo, "gone.txt"), "old one\nold two\n");
      writeFileSync(path.join(app.repo, "edit.txt"), "a\nb\nc\nd\ne\nf\ng\nh\ni\nj\n");
      await app.turn({
        "made/new.txt": "n1\nn2\nn3\n",
        "edit.txt": "a\nb\nc\nd\nE\nf\ng\nh\ni\nj\n",
      });
      const [made, gone, edit] = await Promise.all([
        app.diff("made/new.txt"),
        app.diff("gone.txt"),
        app.diff("edit.txt"),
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
      assert.equal(
        edit.body.diff,
        "--- edit.txt\n+++ edit.txt\n@@ -2,7 +2,7 @@\n b\n c\n d\n-e\n+E\n f\n g\n h",
        "three lines of context round the change, a hunk header that says where",
      );
      assert.deepEqual(
        diffLines(edit.body.diff).map((l) => l.kind),
        [
          "hunk",
          "context",
          "context",
          "context",
          "removed",
          "added",
          "context",
          "context",
          "context",
        ],
        "the web reads it with the transcript's own `diffLines`",
      );
      const { files } = (await app.change()).body.change ?? { files: [] };
      assert.deepEqual(files.map((f) => `${f.file} +${f.added} -${f.removed}`).sort(), [
        "edit.txt +1 -1",
        "gone.txt +0 -2",
        "made/new.txt +3 -0",
      ]);
    } finally {
      await app.server.close();
    }
  }
  {
    freshHome();
    const app = await serve("", (repo) => new Remover(repo));
    try {
      writeFileSync(path.join(app.repo, "gone.txt"), "old one\nold two\n");
      writeFileSync(path.join(app.repo, "edit.txt"), "a\nb\nc\nd\ne\nf\n");
      await app.turn({ "made/new.txt": "n1\nn2\n", "edit.txt": "a\nb\nc\nD\ne\nf\n" });
      const before = async (file: string): Promise<string> => {
        const lines = (await app.diff(file)).body.diff
          .split("\n")
          .slice(2)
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

      const key = asking(app.project, CHAT).change;
      const rejected = await fetch(`${app.server.url}/api/slips/answer`, {
        method: "POST",
        body: JSON.stringify({ channel: CHAT, key, approved: false, reason: "no" }),
      });
      assert.equal(rejected.status, 200);
      await app.project.orch.waitIdle();
      const now = (rel: string): string =>
        existsSync(path.join(app.repo, rel)) ? readFileSync(path.join(app.repo, rel), "utf-8") : "";
      assert.deepEqual(
        {
          "gone.txt": now("gone.txt"),
          "edit.txt": now("edit.txt"),
          "made/new.txt": now("made/new.txt"),
        },
        shown,
      );
      assert.deepEqual(
        (await app.change()).body,
        { change: null },
        "and the pane has nothing left to show",
      );
    } finally {
      await app.server.close();
    }
  }
  {
    freshHome();
    const app = await serve();
    try {
      await app.turn({ "pic.bin": "GIF89a\u0000\u0001\u0002 not text", "a.txt": "x\n" });
      const reply = await app.diff("pic.bin");
      assert.equal(reply.status, 200);
      assert.deepEqual(reply.body, {
        file: "pic.bin",
        diff: "",
        endings: "",
        binary: true,
        truncated: false,
      });
      const listed = (await app.change()).body.change?.files.map((f) => f.file);
      assert.ok(listed?.includes("pic.bin"), "listed, though its lines are not counted");
    } finally {
      await app.server.close();
    }
  }
  {
    freshHome();
    const app = await serve();
    try {
      const lines = Array.from({ length: MAX_DIFF_LINES + 50 }, (_, i) => `line ${i}`);
      await app.turn({ "big.txt": `${lines.join("\n")}\n`, "small.txt": "x\n" });
      const big = (await app.diff("big.txt")).body;
      assert.equal(big.truncated, true);
      assert.equal(big.diff.split("\n").length, MAX_DIFF_LINES);
      assert.ok(
        big.diff.endsWith(`+line ${MAX_DIFF_LINES - 4}`),
        "header (3 lines) + the first lines of the file",
      );
      assert.equal((await app.diff("small.txt")).body.truncated, false);
    } finally {
      await app.server.close();
    }
  }
});

test("test_a_file_is_marked_edited_only_when_the_human_edited_it_after_the_turn_and_endings_say_so", async () => {
  {
    freshHome();
    const app = await serve();
    try {
      writeFileSync(path.join(app.repo, "crlf.txt"), "one\r\ntwo\r\nthree\r\n");
      writeFileSync(path.join(app.repo, "both.txt"), "a\r\nb\r\nc\r\n");
      await app.turn({ "crlf.txt": "one\ntwo\nthree\n", "both.txt": "a\nB\nc\n" });
      const files = (await app.change()).body.change?.files;
      assert.deepEqual(
        files?.map((f) => `${f.file} +${f.added} -${f.removed} eol ${f.endings}`).sort(),
        ["both.txt +1 -1 eol 2", "crlf.txt +0 -0 eol 3"],
      );
      const only = (await app.diff("crlf.txt")).body;
      assert.equal(only.endings, "Line endings changed: CRLF to LF, 3 lines");
      assert.equal(
        only.diff,
        "--- crlf.txt\n+++ crlf.txt",
        "nothing to draw: the note says what changed",
      );
      const both = (await app.diff("both.txt")).body;
      assert.equal(both.endings, "Line endings changed: CRLF to LF, 2 lines");
      assert.equal(
        both.diff,
        "--- both.txt\n+++ both.txt\n@@ -1,3 +1,3 @@\n a\n-b\n+B\n c",
        "readable, no `\\r`",
      );
      const [ask] = app.project.changes.slips();
      assert.match(ask.text, /- crlf\.txt \(\+0 -0, line endings of 3 lines\)/);
      assert.match(ask.text, /- both\.txt \(\+1 -1, line endings of 2 lines\)/);
    } finally {
      await app.server.close();
    }
  }
  {
    freshHome();
    const app = await serve();
    try {
      await app.turn({ "a.txt": "x\n", "b.txt": "y\n" });
      const edited = async (): Promise<string[] | undefined> =>
        (await app.change()).body.change?.files.filter((f) => f.edited).map((f) => f.file);
      assert.deepEqual(await edited(), []);
      writeFileSync(path.join(app.repo, "a.txt"), "the human's\n");
      assert.deepEqual(await edited(), ["a.txt"]);
      assert.equal(
        (await app.diff("a.txt")).body.diff.includes("+the human's"),
        true,
        "the diff is the file as it is now",
      );
      const key = asking(app.project, CHAT).change;
      await fetch(`${app.server.url}/api/slips/answer`, {
        method: "POST",
        body: JSON.stringify({ channel: CHAT, key, approved: false, reason: "no" }),
      });
      await app.project.orch.waitIdle();
      assert.equal(
        readFileSync(path.join(app.repo, "a.txt"), "utf-8"),
        "the human's\n",
        "left as it is",
      );
      assert.equal(existsSync(path.join(app.repo, "b.txt")), false, "put back");
    } finally {
      await app.server.close();
    }
  }
  {
    freshHome();
    const app = await serve();
    try {
      await app.turn({ "a.txt": "x\n" });
      app.brain.hang = true;
      app.brain.script = { "b.txt": "y\n" };
      const running = app.project.lobby.say("go", { chat: CHAT });
      await app.brain.hanging.promise;
      writeFileSync(path.join(app.repo, "a.txt"), "typed meanwhile\n");
      assert.deepEqual(
        (await app.change()).body.change?.files.map((f) => f.edited),
        [false, false],
      );
      app.brain.hang = false;
      app.project.lobby.stop(CHAT);
      await running.promise.catch(() => {});
      await app.project.orch.waitIdle();
    } finally {
      await app.server.close();
    }
  }
  {
    freshHome();
    const app = await serve();
    try {
      const git = (...args: string[]): Buffer =>
        execFileSync("git", ["-c", "user.email=t@example.com", "-c", "user.name=t", ...args], {
          cwd: app.repo,
          stdio: "ignore",
        });
      git("init", "-q");
      git("add", "-A");
      git("commit", "-q", "-m", "init", "--allow-empty");
      await app.turn({ "a.txt": "x\n" });
      app.brain.hang = true;
      app.brain.shells = [
        { background: true, run: () => writeFileSync(path.join(app.repo, "a.txt"), "formatted\n") },
      ];
      const running = app.project.lobby.say("format it", { chat: CHAT });
      await app.brain.hanging.promise;
      const marked = async (): Promise<string[] | undefined> =>
        (await app.change()).body.change?.files.filter((f) => f.edited).map((f) => f.file);
      assert.deepEqual(await marked(), [], "the developer's command, not the human");
      app.brain.hang = false;
      app.project.lobby.stop(CHAT);
      await running.promise.catch(() => {});
      await app.project.orch.waitIdle();
      assert.deepEqual(await marked(), [], "and not once the turn is over either");
      assert.ok((await app.diff("a.txt")).body.diff.includes("+formatted"));
    } finally {
      await app.server.close();
    }
  }
});
