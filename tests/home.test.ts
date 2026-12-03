import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import {
  home,
  memoryDir,
  memoryFiles,
  projectDir,
  projectsOf,
  removeMemoryFile,
  sealHome,
  slug,
  userProjectDir,
} from "../src/core/home.ts";
import { Settings } from "../src/core/settings.ts";
import { LOCAL, Users } from "../src/core/users.ts";
import { Background } from "../src/std/background.ts";
import { Channels } from "../src/ui/project.ts";
import { tmpDir, withEnv } from "./support/helpers.ts";

test("test_slug_turns_a_path_into_one_folder_name", () => {
  assert.equal(slug("D:\\Work\\my-app\\workspaces"), "D-Work-my-app-workspaces");
  assert.equal(slug("D:\\tmp\\memlive\\repo"), "D-tmp-memlive-repo");
});

test("test_home_is_luxebots_home_or_dot_luxebots_next_to_src", async () => {
  assert.equal(home(), process.env.LUXEBOTS_HOME);
  await withEnv({ LUXEBOTS_HOME: undefined }, () => {
    assert.equal(home(), path.resolve(import.meta.dirname, "..", ".luxebots"));
  });
});

test("test_sealing_the_home_leaves_it_to_its_owner_and_a_second_seal_changes_nothing", async () => {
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
});

test("test_a_home_that_cannot_be_sealed_is_said_in_one_sentence_not_thrown", async () => {
  const file = path.join(tmpDir(), "a-file");
  writeFileSync(file, "");
  await withEnv({ LUXEBOTS_HOME: path.join(file, "home") }, () => {
    const said = sealHome();
    assert.match(said ?? "", /^the home .* stays readable by other accounts on this machine: .+/);
    assert.ok(!said?.includes("\n"));
  });
});

test("test_settings_keep_aliases_and_the_cache_ttl", () => {
  const s = new Settings(path.join(tmpDir(), "s", "settings.json"));
  assert.match(s.describe(), /^no overrides/);
  assert.ok(s.describe().endsWith("flows: feature flow off"));
  s.set("coder", "sonnet", "high");
  s.setCacheTtl("1h");
  assert.deepEqual(s.role("coder"), { model: "claude-sonnet-5-5", effort: "high" });
  assert.equal(s.cacheTtl(), "1h");
  assert.equal(
    s.describe(),
    "coder: claude-sonnet-5-5 / high\ncache: conversations stay cached for 1h\nflows: feature flow off",
  );
  s.set("coder", null);
  assert.deepEqual(s.role("coder"), { model: null, effort: null });
});

test("test_users_hash_keys_and_know_who_holds_one", () => {
  const u = new Users(path.join(tmpDir(), "users.json"));
  const key = u.add("ann", true);
  assert.deepEqual(u.who(key), { name: "ann", admin: true });
  assert.equal(u.who("hc_nope"), null);
  assert.throws(() => u.add("Bad Name"), /lowercase letters/);
  assert.deepEqual(LOCAL, { name: "", admin: true });
  assert.ok(u.remove("ann") && !u.remove("ann"));
  assert.deepEqual(u.all(), []);
});

test("test_background_waits_for_every_task_even_a_failing_one", async () => {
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
});

test("test_project_dir_uses_the_real_spelling_of_the_path", () => {
  const real = tmpDir();
  const lower = real.replace(/^[A-Za-z]:/, (d) => d.toLowerCase());
  assert.equal(projectDir(lower), projectDir(real));
  assert.equal(projectDir(real), projectDir(path.join(real, ".")));
});

test("test_two_repos_whose_paths_make_one_slug_do_not_share_a_state_folder", () => {
  const root = tmpDir();
  const [first, second] = [path.join(root, "a_b"), path.join(root, "a-b")];
  mkdirSync(first);
  mkdirSync(second);
  const plain = projectDir(first);
  assert.equal(projectDir(second), plain); // nobody's yet: the same name
  mkdirSync(plain, { recursive: true });
  writeFileSync(path.join(plain, "repo.txt"), first); // as `buildProject` marks it
  assert.equal(projectDir(first), plain); // its own, as before
  assert.notEqual(projectDir(second), plain);
  assert.match(projectDir(second), /a-b-[0-9a-f]{8}$/);
});

test("test_memory_files_list_the_index_first_then_by_name", () => {
  const repo = tmpDir();
  const dir = memoryDir(repo);
  mkdirSync(dir, { recursive: true });
  for (const name of ["b.md", "Z.md", "MEMORY.md", "a.MD", "notes.txt"]) {
    writeFileSync(path.join(dir, name), "");
  }
  assert.deepEqual(
    memoryFiles(repo).map((f) => path.basename(f)),
    ["MEMORY.md", "Z.md", "a.MD", "b.md"],
  );
});

test("test_a_users_projects_live_under_the_one_home", () => {
  assert.equal(projectsOf(""), path.join(home(), "projects"));
  assert.equal(projectsOf("alice"), path.join(home(), "users", "alice", "projects"));
  assert.equal(
    userProjectDir("alice", "C:\\Users\\dev\\app"),
    path.join(home(), "users", "alice", "projects", "C-Users-dev-app"),
  );
  assert.equal(userProjectDir("alice", ""), path.join(projectsOf("alice"), "web"));
});

test("test_removing_a_memory_file_says_bad_missing_or_deleted", () => {
  const repo = tmpDir();
  const file = path.join(memoryDir(repo), "notes.md");
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, "x");
  assert.equal(removeMemoryFile(repo, "../notes.md"), "bad");
  assert.equal(removeMemoryFile(repo, "notes.txt"), "bad");
  assert.equal(removeMemoryFile(repo, "other.md"), "missing");
  assert.equal(existsSync(file), true);
  assert.equal(removeMemoryFile(repo, "notes.md"), "deleted");
  assert.equal(existsSync(file), false);
  assert.equal(removeMemoryFile(repo, "notes.md"), "missing");
});

test("test_a_note_is_a_notify_the_bell_lists_with_its_time", async () => {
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
