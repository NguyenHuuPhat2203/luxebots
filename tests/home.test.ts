import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  homeDir,
  memoryDir,
  memoryFile,
  memoryFiles,
  projectDir,
  projectsOf,
  removeMemoryFile,
  sealHome,
  slugOf,
  userProjectDir,
} from "../src/core/home.ts";
import { Settings } from "../src/core/settings.ts";
import { Users } from "../src/core/users.ts";
import { Channels } from "../src/server/project.ts";
import { Background } from "../src/std/background.ts";
import { tmpDir, withEnv } from "./support/helpers.ts";

test("test_the_home_and_the_state_folders_under_it_are_named_after_the_path_they_belong_to", async () => {
  const SLUGS: [string, string][] = [
    ["D:\\Work\\my-app\\workspaces", "D-Work-my-app-workspaces"],
    ["D:\\tmp\\memlive\\repo", "D-tmp-memlive-repo"],
    ["", ""],
    ["///", ""],
    ["--a--", "a"],
    ["a b  c", "a-b-c"],
    ["/home/ann/app", "home-ann-app"],
    ["C:\\Users\\tiếng Việt\\app", "C-Users-ti-ng-Vi-t-app"], // a letter outside ASCII is a separator
    ["abc123", "abc123"],
  ];
  for (const [text, want] of SLUGS) assert.equal(slugOf(text), want, JSON.stringify(text));

  assert.equal(homeDir(), process.env.LUXEBOTS_HOME);
  await withEnv({ LUXEBOTS_HOME: undefined }, () => {
    assert.equal(homeDir(), path.resolve(import.meta.dirname, "..", ".luxebots"));
  });
  await withEnv({ LUXEBOTS_HOME: "" }, () => {
    assert.equal(homeDir(), path.resolve(import.meta.dirname, "..", ".luxebots")); // empty counts as unset
  });

  // a user's projects live under the one home
  assert.equal(projectsOf(""), path.join(homeDir(), "projects"));
  assert.equal(projectsOf("alice"), path.join(homeDir(), "users", "alice", "projects"));
  assert.equal(
    userProjectDir("alice", "C:\\Users\\dev\\app"),
    path.join(homeDir(), "users", "alice", "projects", "C-Users-dev-app"),
  );
  assert.equal(userProjectDir("alice", ""), path.join(projectsOf("alice"), "web"));
  assert.equal(userProjectDir("alice", "///"), path.join(projectsOf("alice"), "web"));

  // a repo's folder uses the real spelling of its path
  const real = tmpDir();
  const lower = real.replace(/^[A-Za-z]:/, (d) => d.toLowerCase());
  assert.equal(projectDir(lower), projectDir(real));
  assert.equal(projectDir(real), projectDir(path.join(real, ".")));
  const gone = path.join(real, "gone", "folder");
  assert.equal(projectDir(gone), path.join(homeDir(), "projects", slugOf(gone))); // a path that does not exist stays as given

  // two paths that make one slug do not share a state folder, once the first one marks its own
  const [first, second] = [path.join(real, "a_b"), path.join(real, "a-b")];
  mkdirSync(first);
  mkdirSync(second);
  const plain = projectDir(first);
  assert.equal(projectDir(second), plain); // nobody's yet: the same name
  mkdirSync(plain, { recursive: true });
  writeFileSync(path.join(plain, "repo.txt"), first); // as `buildProject` marks it
  assert.equal(projectDir(first), plain); // its own, as before
  assert.notEqual(projectDir(second), plain);
  assert.match(projectDir(second), /a-b-[0-9a-f]{8}$/);
  assert.equal(projectDir(second), projectDir(second)); // the same hash every time

  // a company user's workspace: the same rule
  const ws = "ws one";
  const own = userProjectDir("bob", ws);
  mkdirSync(own, { recursive: true });
  writeFileSync(path.join(own, "repo.txt"), ws);
  assert.equal(userProjectDir("bob", ws), own);
  assert.match(userProjectDir("bob", "ws-one"), /ws-one-[0-9a-f]{8}$/);
});

test("test_sealing_the_home_leaves_it_to_its_owner_changes_nothing_twice_and_is_said_when_it_cannot_be_done", async () => {
  const dir = path.join(tmpDir(), "sealed-home");
  await withEnv({ LUXEBOTS_HOME: dir }, () => {
    assert.equal(sealHome(), null);
    assert.ok(statSync(dir).isDirectory());
    const listing = () =>
      process.platform === "win32"
        ? execFileSync("icacls", [dir], { encoding: "utf-8" })
        : (statSync(dir).mode & 0o777).toString(8);
    const first = listing();
    if (process.platform === "win32") {
      assert.doesNotMatch(first, /Authenticated Users|BUILTIN\\Users|Everyone/);
      assert.match(first, /NT AUTHORITY\\SYSTEM/);
    } else {
      assert.equal(first, "700");
    }
    writeFileSync(path.join(dir, "secret.json"), "{}"); // the owner still writes in it
    assert.equal(sealHome(), null);
    assert.equal(listing(), first);
  });

  const file = path.join(tmpDir(), "a-file");
  writeFileSync(file, "");
  await withEnv({ LUXEBOTS_HOME: path.join(file, "home") }, () => {
    const said = sealHome();
    assert.match(said ?? "", /^the home .* stays readable by other accounts on this machine: .+/);
    assert.ok(!said?.includes("\n"));
  });
});

test("test_memory_files_list_the_index_first_then_by_name_and_removing_one_says_bad_missing_or_deleted", () => {
  const repo = tmpDir();
  const dir = memoryDir(repo);
  assert.equal(dir, path.join(projectDir(repo), "memory"));
  assert.deepEqual(memoryFiles(repo), []); // no folder yet
  mkdirSync(dir, { recursive: true });
  assert.deepEqual(memoryFiles(repo), []); // an empty one
  for (const name of ["b.md", "Z.md", "MEMORY.md", "a.MD", "notes.txt", "đ.md"]) {
    writeFileSync(path.join(dir, name), "");
  }
  mkdirSync(path.join(dir, "folder.md")); // a folder named like a note is still listed by name
  assert.deepEqual(
    memoryFiles(repo).map((f) => path.basename(f)),
    ["MEMORY.md", "Z.md", "a.MD", "b.md", "folder.md", "đ.md"],
  );

  assert.equal(memoryFile(repo, "b.md"), path.join(dir, "b.md"));
  for (const bad of ["../b.md", "sub/b.md", "b.txt", "", "b", "..\\b.md", ".md"]) {
    assert.equal(memoryFile(repo, bad), null, JSON.stringify(bad));
  }

  const file = path.join(dir, "notes.md");
  writeFileSync(file, "x");
  assert.equal(removeMemoryFile(repo, "../notes.md"), "bad");
  assert.equal(removeMemoryFile(repo, "notes.txt"), "bad");
  assert.equal(removeMemoryFile(repo, "other.md"), "missing");
  assert.equal(removeMemoryFile(repo, "folder.md"), "missing"); // a folder is no file
  assert.equal(existsSync(file), true);
  assert.equal(removeMemoryFile(repo, "notes.md"), "deleted");
  assert.equal(existsSync(file), false);
  assert.equal(removeMemoryFile(repo, "notes.md"), "missing");
});

test("test_settings_keep_aliases_and_the_cache_ttl_background_waits_for_every_task_and_a_note_is_a_notify_with_its_time", async () => {
  const s = new Settings(path.join(tmpDir(), "s", "settings.json"));
  assert.match(s.describe(), /^no overrides/);
  assert.ok(s.describe().endsWith("flows: feature flow off"));
  s.set("coder", "sonnet", "high");
  s.setCacheTtl("1h");
  assert.deepEqual(s.role("coder"), { model: "sonnet", effort: "high" });
  assert.equal(s.cacheTtl(), "1h");
  assert.equal(
    s.describe(),
    "coder: sonnet / high\ncache: conversations stay cached for 1h\n" +
      "approval: exec: the developer asks before it runs a command or starts a subagent\nflows: feature flow off",
  );
  s.set("coder", null);
  assert.deepEqual(s.role("coder"), { model: null, effort: null });

  // the keys of a company server: who holds one, a name that is refused, a user removed once
  const u = new Users(path.join(tmpDir(), "users.json"));
  const key = u.add("ann", true);
  assert.deepEqual(u.who(key), { name: "ann", admin: true });
  assert.equal(u.who("hc_nope"), null);
  assert.throws(() => u.add("Bad Name"), /lowercase letters/);
  assert.ok(u.remove("ann") && !u.remove("ann"));
  assert.deepEqual(u.all(), []);

  const bg = new Background();
  const seen: number[] = [];
  const h = bg.spawn(async () => {
    await new Promise((r) => setTimeout(r, 10));
    seen.push(1);
  });
  bg.spawn(async () => {
    throw new Error("boom");
  });
  await bg.waitIdle();
  assert.deepEqual(seen, [1]);
  assert.ok(h.done);

  const channels = new Channels();
  const q = channels.subscribe();
  const before = Math.trunc(Date.now() / 1000);
  channels.alert("routines", "report ready");
  channels.notify("routines", "plain");
  const note = (await q.get()) as { type: string; channel: string; text: string; at: number };
  assert.deepEqual([note.type, note.channel, note.text], ["notify", "routines", "report ready"]);
  assert.ok(note.at >= before && note.at <= before + 5);
  assert.ok(!("at" in ((await q.get()) as object))); // an ordinary notify has none
});
