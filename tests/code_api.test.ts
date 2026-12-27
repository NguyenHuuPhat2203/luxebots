import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { CodeBody, CodeFileBody } from "../src/core/wire.ts";
import { endedAs } from "../src/repo/files.ts";
import { personalApp, startServer, tmpDir } from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";
import { CHAT, Writer } from "./support/writer.ts";

const git = (cwd: string, ...args: string[]) =>
  execFileSync("git", ["-c", "user.name=t", "-c", "user.email=t@t", ...args], { cwd });

test("test_the_files_of_the_folder_a_chat_works_in_are_listed_read_and_saved_and_no_other", async () => {
  freshHome();
  const dir = tmpDir();
  const repo = path.join(dir, "repo");
  mkdirSync(path.join(repo, "src"), { recursive: true });
  const put = (name: string, data: string | Buffer) => writeFileSync(path.join(repo, name), data);
  put("src/a.ts", "one\r\ntwo\r\nthree\r\n");
  put("logo.png", Buffer.from([0x89, 0x50, 0, 0xff]));
  put("old.txt", Buffer.from([0x63, 0xe9])); // Latin-1: a save would change bytes nobody touched
  put("big.txt", "x".repeat(1_000_001));
  put(".env", "KEY=1");
  put(".gitignore", ".env\n");
  writeFileSync(path.join(dir, "outside.txt"), "not yours");
  mkdirSync(path.join(dir, "away"));
  writeFileSync(path.join(dir, "away", "b.txt"), "not yours");
  symlinkSync(path.join(dir, "away"), path.join(repo, "link"), "junction");
  git(repo, "init", "-q");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "first");
  const brain = new Writer(repo);
  const { app, project } = personalApp(dir, brain, { repo });
  const server = await startServer(app);
  const at = (file: string, chat: string) =>
    `${server.url}/api/code/file?chat=${encodeURIComponent(chat)}&file=${encodeURIComponent(file)}`;
  const list = async (chat = CHAT) =>
    (await (
      await fetch(`${server.url}/api/code?chat=${encodeURIComponent(chat)}`)
    ).json()) as CodeBody;
  const read = async (file: string, chat = CHAT) => {
    const r = await fetch(at(file, chat));
    return { status: r.status, body: (await r.json()) as CodeFileBody };
  };
  const save = async (file: string, body: unknown, chat = CHAT) => {
    const r = await fetch(at(file, chat), { method: "PUT", body: JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as { hash?: string; error?: string } };
  };
  try {
    const all = await list();
    assert.equal(all.copy, false);
    for (const f of ["src/a.ts", "logo.png", ".gitignore"]) assert.ok(all.files.includes(f), f);
    assert.ok(!all.files.includes(".env"));

    const a = (await read("src/a.ts")).body;
    assert.ok(a.text !== null);
    assert.equal(a.text, "one\r\ntwo\r\nthree\r\n");
    for (const f of ["logo.png", "old.txt"])
      assert.deepEqual((await read(f)).body, { text: null, why: "This file is not text." });
    assert.match((await read("big.txt")).body.why ?? "", /too large/);
    // what git ignores, what is outside, a link that leads there, a folder, nothing
    for (const f of [".env", "../outside.txt", "link/b.txt", "src", ".git/config", ""]) {
      assert.equal((await read(f)).status, 404, f);
      assert.equal((await save(f, { text: "x", base: "" })).status, 404, f);
    }

    // the page sends LF; the file keeps its line endings
    const done = await save("src/a.ts", { text: "one\n2\nthree\n", base: a.hash });
    assert.equal(done.status, 200);
    assert.equal(readFileSync(path.join(repo, "src/a.ts"), "utf-8"), "one\r\n2\r\nthree\r\n");
    // made from what it no longer holds: nothing is written
    assert.equal((await save("src/a.ts", { text: "mine", base: a.hash })).status, 409);
    assert.equal((await save("src/a.ts", { text: 1, base: a.hash })).status, 400);
    assert.equal((await save("logo.png", { text: "x", base: "" })).status, 404);
    const again = await save("src/a.ts", { text: "one\n", base: done.body.hash });
    assert.equal(again.status, 200);
    assert.equal(readFileSync(path.join(repo, "src/a.ts"), "utf-8"), "one\r\n");

    // a task with a copy of the code: its files, once the copy is made
    project.copies?.choose("web:copy", "a task");
    assert.equal((await list("web:copy")).copy, false);
    brain.script = { "new.txt": "from the agent\n" };
    await project.lobby.say("go", { chat: "web:copy" }).promise;
    await project.orch.waitIdle();
    const mine = await list("web:copy");
    assert.equal(mine.copy, true);
    assert.ok(mine.files.includes("new.txt"));
    assert.ok(!(await list()).files.includes("new.txt"));
    const fresh = (await read("new.txt", "web:copy")).body;
    assert.ok(fresh.text !== null);
    await save("new.txt", { text: "by hand\n", base: fresh.hash }, "web:copy");
    const copy = project.copies?.where("web:copy") ?? "";
    assert.equal(readFileSync(path.join(copy, "new.txt"), "utf-8"), "by hand\n");
  } finally {
    await server.close();
  }
});

test("test_a_saved_text_keeps_the_line_endings_of_the_lines_nobody_touched", () => {
  for (const [was, text, now] of [
    ["a\nb\n", "a\nB\n", "a\nB\n"],
    ["a\r\nb\r\n", "a\nx\nb\n", "a\r\nx\r\nb\r\n"],
    ["a\r\nb\nc\nd\r\n", "a\nb\nC\nd\n", "a\r\nb\nC\nd\r\n"], // mixed: only the edit takes the usual one
    ["a\nb", "a\nb\n", "a\nb\n"],
    ["", "a\n", "a\n"],
    ["a\r\n", "", ""],
    ["a\r\na\r\n", "a\na\na\n", "a\r\na\r\na\r\n"],
    ["a\r\nb\r\n", "a\nb\n", "a\r\nb\r\n"], // nothing changed
  ])
    assert.equal(endedAs(was, text), now, JSON.stringify([was, text]));
});
