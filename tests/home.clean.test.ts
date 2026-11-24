import assert from "node:assert/strict";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { home, memoryDir, projectsOf, removeMemoryFile, userProjectDir } from "../src/home.ts";
import { ProjectHumanChannel } from "../src/ui/project.ts";
import { tmpDir } from "./helpers.ts";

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
  const channel = new ProjectHumanChannel();
  const q = channel.subscribe();
  const before = Math.trunc(Date.now() / 1000);
  channel.note("routines", "report ready");
  channel.notify("routines", "plain");
  const note = (await q.get()) as { type: string; feature_id: string; text: string; at: number };
  assert.deepEqual([note.type, note.feature_id, note.text], ["notify", "routines", "report ready"]);
  assert.ok(note.at >= before && note.at <= before + 5);
  assert.ok(!("at" in ((await q.get()) as object))); // an ordinary notify has none
});
