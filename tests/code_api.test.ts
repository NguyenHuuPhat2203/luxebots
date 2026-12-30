import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";
import { test } from "node:test";
import type { CodeBody, CodeFileBody, TableBody } from "../src/core/wire.ts";
import { deleteFile, endedAs } from "../src/repo/files.ts";
import { searchFiles } from "../src/repo/repo.ts";
import { OperatingSystemError } from "../src/std/compat.ts";
import { personalApp, startServer, tmpDir } from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";
import { CHAT, ScriptedWriter } from "./support/writer.ts";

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
  const brain = new ScriptedWriter(repo);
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

test("test_a_file_is_made_renamed_and_deleted_only_where_it_is_listed_and_what_is_refused_changes_nothing", async () => {
  freshHome();
  const dir = tmpDir();
  const repo = path.join(dir, "repo");
  mkdirSync(path.join(repo, "src"), { recursive: true });
  const has = (name: string) => existsSync(path.join(repo, name));
  const text = (name: string) => readFileSync(path.join(repo, name), "utf-8");
  writeFileSync(path.join(repo, "src/a.ts"), "one\n");
  writeFileSync(path.join(repo, "b.md"), "two\n");
  writeFileSync(path.join(repo, ".env"), "KEY=1");
  writeFileSync(path.join(repo, ".gitignore"), ".env\nout/\n");
  mkdirSync(path.join(dir, "away"));
  symlinkSync(path.join(dir, "away"), path.join(repo, "link"), "junction");
  git(repo, "init", "-q");
  git(repo, "add", "-A");
  git(repo, "commit", "-q", "-m", "first");
  const { app } = personalApp(dir, new ScriptedWriter(repo), { repo });
  const server = await startServer(app);
  const act = async (body: unknown) => {
    const url = `${server.url}/api/code/file?chat=${encodeURIComponent(CHAT)}`;
    const r = await fetch(url, { method: "POST", body: JSON.stringify(body) });
    return { status: r.status, body: (await r.json()) as { file?: string; error?: string } };
  };
  const list = async () =>
    ((await (await fetch(`${server.url}/api/code?chat=`)).json()) as CodeBody).files;
  try {
    // made empty, with its folders; a path may be typed the way Windows writes it
    const made = await act({ do: "create", file: " notes\\2026\\plan.md " });
    assert.deepEqual(made, { status: 200, body: { file: "notes/2026/plan.md" } });
    assert.equal(text("notes/2026/plan.md"), "");
    // renamed, also into another folder, with what it holds; git still knows the old name, the list does not
    const moved = await act({ do: "rename", file: "src/a.ts", to: "lib/deep/a.ts" });
    assert.deepEqual(moved, { status: 200, body: { file: "lib/deep/a.ts" } });
    assert.equal(text("lib/deep/a.ts"), "one\n");
    assert.deepEqual(await list(), [".gitignore", "b.md", "lib/deep/a.ts", "notes/2026/plan.md"]);
    assert.deepEqual(await searchFiles(repo, "a.ts"), ["lib/deep/a.ts"]);

    const before = await list();
    for (const [to, why] of [
      ["", /Type a name/],
      ["docs/", /Type a name/],
      ["../out.md", /from the project's folder/],
      ["C:/out.md", /not allow/],
      ["/out.md", /from the project's folder/],
      ["a/../../out.md", /from the project's folder/],
      ["nul.txt", /not allow/],
      ["what?.md", /not allow/],
      ["dot.", /not allow/],
      ["link/x.md", /leads out/],
      [".git/hooks/pre-commit", /git's own/],
      ["lib/deep/a.ts", /already a lib\/deep\/a\.ts/],
      ["out/new/x.md", /Git ignores/],
      ["b.md/x.md", /./], // a file is no folder
    ] as const) {
      for (const body of [
        { do: "create", file: to },
        { do: "rename", file: "b.md", to },
      ]) {
        const r = await act(body);
        assert.equal(r.status, 409, `${body.do} ${to}`);
        assert.match(r.body.error ?? "", why, `${body.do} ${to}`);
      }
    }
    assert.deepEqual(await list(), before);
    assert.equal(text("b.md"), "two\n");
    assert.ok(!has("out") && !has("a") && !existsSync(path.join(dir, "away", "x.md")));
    // what is not listed is not touched
    for (const file of [".env", "src", "gone.md", "../away", ""]) {
      assert.equal((await act({ do: "rename", file, to: "x.md" })).status, 404, file);
      assert.equal((await act({ do: "delete", file })).status, 404, file);
    }
    assert.equal((await act({ do: "burn", file: "b.md" })).status, 400);

    // deleted: into the bin, else it stays and says why
    const bin: string[] = [];
    const stuck = async () => {
      throw new OperatingSystemError("Another program has this file open.");
    };
    assert.deepEqual(await deleteFile(repo, "b.md", stuck), {
      why: "Another program has this file open.",
    });
    assert.ok(has("b.md"));
    const put = async (at: string) => {
      bin.push(at);
      rmSync(at);
    };
    assert.deepEqual(await deleteFile(repo, "b.md", put), { file: "b.md" });
    assert.deepEqual(bin, [path.join(repo, "b.md")]);
    assert.equal(await deleteFile(repo, "b.md", put), null);
    assert.ok(!(await list()).includes("b.md"));
    // outside git the same
    renameSync(path.join(repo, ".git"), path.join(dir, "git"));
    assert.equal((await act({ do: "create", file: "plain.txt" })).status, 200);
    assert.ok((await list()).includes("plain.txt"));
  } finally {
    await server.close();
  }
});

test("test_a_table_is_read_by_its_rows_also_one_git_ignores_and_a_report_shows_the_repos_pictures", async () => {
  freshHome();
  const dir = tmpDir();
  const repo = path.join(dir, "repo");
  mkdirSync(path.join(repo, "data"), { recursive: true });
  mkdirSync(path.join(repo, ".venv"));
  const put = (name: string, data: string | Buffer) => writeFileSync(path.join(repo, name), data);
  const rows = Array.from({ length: 1200 }, (_, i) => `2026-01-01;"n;${i + 1}";${i * 2}`);
  put("data/sales.csv", `\uFEFFday;name;value\r\n${rows.join("\r\n")}\r\n`);
  put("data/empty.csv", "");
  put("data/utf16.csv", Buffer.from("a,b\n", "utf16le"));
  put(".venv/theirs.csv", "a,b\n");
  put("run.ipynb", JSON.stringify({ cells: [], pad: "x".repeat(1_500_000) }));
  put("loss.png", Buffer.from([0x89, 0x50, 0, 0xff]));
  put("data/paper.PDF", "%PDF-1.4");
  put("secret.env", "KEY=1");
  put(".gitignore", "data/\n*.env\n.venv/\n");
  writeFileSync(path.join(dir, "outside.csv"), "a\n");
  git(repo, "init", "-q");
  const { app } = personalApp(dir, new ScriptedWriter(repo), { repo });
  const server = await startServer(app);
  const ask = (what: string, q: Record<string, string>) =>
    fetch(`${server.url}/api/code/${what}?${new URLSearchParams({ chat: CHAT, ...q })}`);
  const table = async (q: Record<string, string>) =>
    (await (await ask("table", q)).json()) as TableBody;
  try {
    const { files } = (await (await fetch(`${server.url}/api/code?chat=`)).json()) as CodeBody;
    for (const f of ["data/sales.csv", "data/paper.PDF", "run.ipynb"])
      assert.ok(files.includes(f), f);
    assert.ok(!files.some((f) => /\.env|\.venv/.test(f)), files.join());

    const file = "data/sales.csv";
    const last = await table({ file, from: "1198", count: "100" });
    assert.deepEqual(last, {
      columns: ["day", "name", "value"],
      rows: [
        ["2026-01-01", "n;1199", "2396"],
        ["2026-01-01", "n;1200", "2398"],
      ],
      from: 1198,
      total: 1200,
    });
    const most = await table({ file, count: "9999" });
    assert.ok(most.why === undefined && most.rows.length === 500); // one answer stays small
    assert.match((await table({ file: "data/empty.csv" })).why ?? "", /empty/);
    assert.match((await table({ file: "data/utf16.csv" })).why ?? "", /not UTF-8/);
    assert.equal((await ask("table", { file, from: "-1" })).status, 400);
    for (const f of ["../outside.csv", "secret.env", "loss.png", ".venv/theirs.csv", "gone.csv"])
      assert.equal((await ask("table", { file: f })).status, 404, f);

    // a notebook carries its pictures: it may be larger than a text
    const nb = (await (await ask("file", { file: "run.ipynb" })).json()) as CodeFileBody;
    assert.ok(nb.text !== null);
    const png = await ask("picture", { file: "loss.png" });
    assert.equal(png.headers.get("content-type"), "image/png");
    assert.match(png.headers.get("content-security-policy") ?? "", /^sandbox/);
    put("loss.png", "another");
    const again = await ask("picture", { file: "loss.png" });
    assert.notEqual(again.headers.get("etag"), png.headers.get("etag")); // the page draws it again
    const pdf = await ask("picture", { file: "data/paper.PDF" });
    assert.equal(pdf.headers.get("content-type"), "application/pdf");
    assert.equal(pdf.headers.get("content-security-policy"), null); // the browser's reader needs none
    for (const f of ["secret.env", file, "../loss.png"])
      assert.equal((await ask("picture", { file: f })).status, 404, f);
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
