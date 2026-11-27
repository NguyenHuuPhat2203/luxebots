import assert from "node:assert/strict";
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { newBrainResult } from "../src/core/domain.ts";
import { projectDir, userProjectDir } from "../src/core/home.ts";
import { chatSource } from "../src/core/uilog.ts";
import { LOCAL, type User, Users } from "../src/core/users.ts";
import { REPO_HEADER } from "../src/core/wire.ts";
import { EventKind, newEvent } from "../src/orchestrator/state.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import { resolveReal } from "../src/std/compat.ts";
import { BadRequest, Req } from "../src/ui/http.ts";
import { companyApp, personalApp, tmpDir } from "./support/helpers.ts";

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
  const q = project.channels.subscribe();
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

/** A request as `Projects.of` reads it: the headers it carries and who it is from. */
function asked(headers: Record<string, string>, user: User = LOCAL): Req {
  const raw = { method: "GET", url: "/api/status", headers } as unknown as IncomingMessage;
  const req = new Req(raw);
  req.user = user;
  return req;
}

test("test_of_gives_a_personal_request_the_project_of_the_folder_it_names_and_the_webs_without_one", () => {
  const dir = tmpDir();
  const { projects, project } = personalApp(dir, new FakeBrain());
  const [a, b] = [path.join(dir, "a"), path.join(dir, "b")];
  mkdirSync(a);
  mkdirSync(b);
  assert.equal(projects.of(asked({})), project); // no header: what the web UI shows
  assert.equal(projects.of(asked({ [REPO_HEADER]: "" })), project);
  const inA = projects.of(asked({ [REPO_HEADER]: encodeURIComponent(a) }));
  assert.equal(inA, projects.for("", realpathSync.native(a)));
  assert.notEqual(inA, project);
  assert.notEqual(projects.of(asked({ [REPO_HEADER]: encodeURIComponent(b) })), inA);
  assert.equal(projects.of(asked({ [REPO_HEADER]: a })), inA); // a path sent as it is, no `%` in it
  assert.equal(projects.of(asked({ [REPO_HEADER]: encodeURIComponent(project.repo) })), project);
  assert.equal(projects.current(""), project); // the web UI shows what it showed
  assert.throws(() => projects.of(asked({ [REPO_HEADER]: path.join(dir, "none") })), BadRequest);
  assert.throws(() => projects.of(asked({ [REPO_HEADER]: "a/b" })), /not a full path: a\/b/);
});

test("test_of_on_a_company_server_ignores_the_header_and_gives_the_users_project", () => {
  const users = new Users(path.join(tmpDir(), "users.json"));
  users.add("alice");
  const { projects } = companyApp(users);
  const alice: User = { name: "alice", admin: false };
  const dir = tmpDir();
  const named = projects.of(asked({ [REPO_HEADER]: encodeURIComponent(dir) }, alice));
  assert.equal(named, projects.current("alice"));
  const missing = projects.of(asked({ [REPO_HEADER]: "no/such/folder" }, alice));
  assert.equal(missing, projects.current("alice"));
  assert.deepEqual(projects.known("alice"), []); // no project was made for the folder
});

test("test_a_chat_of_the_terminal_has_the_source_tui_and_other_words_are_none", () => {
  assert.equal(chatSource("tui:0a1b2c3d", []), "tui");
  assert.equal(chatSource("web:0a1b2c3d", []), "web");
  assert.equal(chatSource("tuix:1", []), null);
  assert.equal(chatSource("F12", []), null); // a feature's channel
});

test("test_the_default_project_is_found_whatever_the_letter_case_of_its_folder", (t) => {
  const dir = realpathSync.native(tmpDir());
  const spelled = path.join(path.dirname(dir), path.basename(dir).toUpperCase(), "Repo Dir");
  mkdirSync(path.join(dir, "Repo Dir"), { recursive: true });
  if (!existsSync(spelled) || realpathSync.native(spelled) !== path.join(dir, "Repo Dir")) {
    return t.skip("needs a case-insensitive file system");
  }
  const { projects, project } = personalApp(dir, new FakeBrain(), { repo: spelled });
  const real = resolveReal(spelled);
  assert.equal(projects.for("", real), project); // the picker's spelling is the default project
  assert.equal(projects.all().length, 1);
  assert.deepEqual(projects.known(""), [real]);
});
