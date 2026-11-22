import assert from "node:assert/strict";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brain.ts";
import { newBrainResult } from "../src/domain.ts";
import { projectDir, userProjectDir } from "../src/home.ts";
import { EventKind, newEvent } from "../src/orchestrator/state.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import { Users } from "../src/users.ts";
import { companyApp, personalApp, tmpDir } from "./helpers.ts";

const SPEC = {
  title: "T",
  user_stories: ["s"],
  acceptance_criteria: [{ text: "ac1", verify: "read" }],
  questions: [],
};

/** A repo folder, and what an earlier run left in its project folder: a feature asked for, nothing done yet. */
function cutOff(repo: string, feature: string): void {
  mkdirSync(repo, { recursive: true });
  const state = projectDir(repo);
  mkdirSync(state, { recursive: true });
  writeFileSync(path.join(state, "repo.txt"), repo);
  new EventStore(path.join(state, "events.db")).append(
    newEvent(feature, EventKind.REQUESTED, { request: "r" }),
  );
}

test("test_work_cut_off_by_a_restart_is_picked_up_in_every_known_project_at_start", async () => {
  const dir = realpathSync.native(tmpDir());
  const [first, second] = [path.join(dir, "first"), path.join(dir, "second")];
  cutOff(first, "F1");
  cutOff(second, "F2");
  const brain = new FakeBrain(
    newBrainResult({ session_id: "s-1", text: "", structured: SPEC }),
    newBrainResult({ session_id: "s-2", text: "", structured: SPEC }),
  );
  const { app, projects } = personalApp(dir, brain, { repo: first });
  assert.deepEqual(
    projects.all().map((p) => p.repo),
    [first], // only the default one is built until the app starts
  );
  await app.start();
  try {
    assert.deepEqual(
      projects
        .all()
        .map((p) => p.repo)
        .sort(),
      [first, second],
    );
    for (const p of projects.all()) await p.orch.waitIdle();
    assert.equal(brain.requests.length, 2);
    assert.ok(brain.requests.every((r) => r.instruction.includes("The harness restarted")));
    for (const p of projects.all()) assert.equal(p.orch.featureIds().length, 1);
  } finally {
    await app.stop();
  }
});

test("test_a_project_is_built_once_and_a_request_naming_no_workspace_gets_the_default", () => {
  const dir = tmpDir();
  const { projects, project, repo } = personalApp(dir, new FakeBrain());
  assert.equal(projects.for("", ""), project);
  assert.equal(projects.for("", null), project);
  assert.equal(projects.for("", repo), project);
  const other = path.join(dir, "other");
  mkdirSync(other);
  const built = projects.for("", other);
  assert.notEqual(built, project);
  assert.equal(projects.for("", other), built);
  assert.deepEqual(projects.all(), [project, built]);
  assert.deepEqual(projects.known(""), [repo, other].sort());
  assert.equal(projects.label(built), other);
});

test("test_use_points_the_web_ui_at_a_project_and_tells_the_one_it_left", async () => {
  const dir = tmpDir();
  const { projects, project } = personalApp(dir, new FakeBrain());
  const other = path.join(dir, "other");
  mkdirSync(other);
  const target = projects.for("", other);
  const q = project.channel.subscribe();
  assert.equal(projects.current(""), project);
  projects.use(target);
  assert.equal(projects.current(""), target);
  const told = await q.get();
  assert.ok(told.type === "project");
  assert.equal(told.repo, other);
  projects.use(target); // already there: nothing to tell
  assert.equal(q.size, 0);
});

test("test_a_company_servers_project_is_one_per_user_and_workspace_with_its_own_empty_cwd", () => {
  const users = new Users(path.join(tmpDir(), "users.json"));
  users.add("alice");
  users.add("bob");
  const { projects } = companyApp(users);
  assert.equal(projects.remote, true);
  const ws = "C:\\Users\\dev\\app";
  const a = projects.for("alice", ws);
  assert.equal(a.user, "alice");
  assert.equal(a.workspace, ws);
  assert.equal(a.repo, path.join(userProjectDir("alice", ws), "cwd"));
  assert.equal(a.routines, null); // the repo is not on this disk
  assert.equal(projects.label(a), ws);
  assert.notEqual(projects.for("bob", ws), a);
  assert.deepEqual(projects.known("alice"), [ws]);
  assert.deepEqual(projects.known("bob"), [ws]);
  assert.deepEqual(projects.known("carol"), []);
  assert.equal(projects.for("alice", null).workspace, ""); // no workspace named: the `web` one
});

test("test_a_company_user_returns_to_the_workspace_they_last_worked_in_after_a_restart", () => {
  const users = new Users(path.join(tmpDir(), "users.json"));
  users.add("alice");
  const before = companyApp(users).projects;
  before.for("alice", "/work/one");
  before.for("alice", "/work/two");
  new EventStore(path.join(userProjectDir("alice", "/work/two"), "events.db")).append(
    newEvent("F1", EventKind.REQUESTED, { request: "r" }),
  ); // the newest events.db

  const after = companyApp(users).projects;
  assert.equal(after.current("alice").workspace, "/work/two");
  assert.deepEqual(after.known("alice"), ["/work/one", "/work/two"]);
});
