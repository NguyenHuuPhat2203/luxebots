import assert from "node:assert/strict";
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import path from "node:path";
import { mock, test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { newBrainResult } from "../src/core/domain.ts";
import { projectDir, userProjectDir } from "../src/core/home.ts";
import { chatSource } from "../src/core/uilog.ts";
import { LOCAL, type User, Users } from "../src/core/users.ts";
import { EventKind, newEvent } from "../src/orchestrator/state.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import { BadRequest, PROJECT_HEADER, Req } from "../src/server/http.ts";
import { resolveReal } from "../src/std/compat.ts";
import { companyApp, personalApp, tmpDir } from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";

const SPEC = {
  title: "T",
  userStories: ["s"],
  acceptanceCriteria: [{ text: "ac1", verify: "read" }],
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

/** A request as `Projects.of` reads it: the headers it carries and who it is from. */
function asked(headers: Record<string, string>, user: User = LOCAL): Req {
  const raw = { method: "GET", url: "/api/status", headers } as unknown as IncomingMessage;
  const req = new Req(raw);
  req.user = user;
  return req;
}

test("test_projects_are_built_once_picked_by_the_header_and_picked_up_at_start", async () => {
  {
    // work cut off by a restart is picked up in every known project at start
    freshHome();
    const dir = realpathSync.native(tmpDir());
    const [first, second] = [path.join(dir, "first"), path.join(dir, "second")];
    cutOff(first, "F1");
    cutOff(second, "F2");
    const brain = new FakeBrain(
      newBrainResult({ sessionId: "s-1", text: "", structured: SPEC }),
      newBrainResult({ sessionId: "s-2", text: "", structured: SPEC }),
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
  }
  {
    // a project is built once and a request naming no workspace gets the default
    freshHome();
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
  }
  {
    // use points the web ui at a project and tells the one it left
    freshHome();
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
  }
  {
    // of gives a personal request the project of the folder it names and the webs without one
    freshHome();
    const dir = tmpDir();
    const { projects, project } = personalApp(dir, new FakeBrain());
    const [a, b] = [path.join(dir, "a"), path.join(dir, "b")];
    mkdirSync(a);
    mkdirSync(b);
    assert.equal(projects.of(asked({})), project); // no header: what the web UI shows
    assert.equal(projects.of(asked({ [PROJECT_HEADER]: "" })), project);
    const inA = projects.of(asked({ [PROJECT_HEADER]: encodeURIComponent(a) }));
    assert.equal(inA, projects.for("", realpathSync.native(a)));
    assert.notEqual(inA, project);
    assert.notEqual(projects.of(asked({ [PROJECT_HEADER]: encodeURIComponent(b) })), inA);
    assert.equal(projects.of(asked({ [PROJECT_HEADER]: a })), inA); // a path sent as it is, no `%` in it
    assert.equal(
      projects.of(asked({ [PROJECT_HEADER]: encodeURIComponent(project.repo) })),
      project,
    );
    assert.equal(projects.current(""), project); // the web UI shows what it showed
    assert.throws(
      () => projects.of(asked({ [PROJECT_HEADER]: path.join(dir, "none") })),
      BadRequest,
    );
    assert.throws(() => projects.of(asked({ [PROJECT_HEADER]: "a/b" })), /not a full path: a\/b/);
  }
  {
    // a chat app's connections changing reaches the owner's web UI, and a project that cannot resume is told of
    freshHome();
    const { projects, project } = personalApp(tmpDir(), new FakeBrain());
    const q = project.channels.subscribe();
    projects.connectionsChanged(() => false); // nobody is an admin here: the owner's web UI is not asked
    assert.deepEqual(await q.get(), { type: "connections", channel: "" });
    mock.method(project.changes, "resume", () => {
      throw new Error("the log is torn");
    });
    await projects.resumeAll(); // one project's trouble does not reject
    const told = await q.get();
    assert.ok(
      told.type === "notify" && told.text === "cut-off work was not picked up: the log is torn",
      JSON.stringify(told),
    );
    mock.restoreAll();
  }
  // a chat of the terminal has the source tui and other words are none
  assert.equal(chatSource("tui:0a1b2c3d", []), "tui");
  assert.equal(chatSource("web:0a1b2c3d", []), "web");
  assert.equal(chatSource("tuix:1", []), null);
  assert.equal(chatSource("F12", []), null); // a feature's channel
});

test("test_a_company_servers_project_is_one_per_user_and_workspace_and_a_user_returns_to_the_last_one", async () => {
  {
    // a company servers project is one per user and workspace with its own empty cwd
    freshHome();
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
    // a chat app's connections changing reaches the admins' web UI only
    const [qa, qb] = [a.channels.subscribe(), projects.for("bob", ws).channels.subscribe()];
    projects.connectionsChanged((user) => user === "alice");
    assert.deepEqual(await qa.get(), { type: "connections", channel: "" });
    assert.equal(qb.size, 0);
  }
  {
    // a company user returns to the workspace they last worked in after a restart
    freshHome();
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
  }
  {
    // of on a company server ignores the header and gives the users project
    freshHome();
    const users = new Users(path.join(tmpDir(), "users.json"));
    users.add("alice");
    const { projects } = companyApp(users);
    const alice: User = { name: "alice", admin: false };
    const dir = tmpDir();
    const named = projects.of(asked({ [PROJECT_HEADER]: encodeURIComponent(dir) }, alice));
    assert.equal(named, projects.current("alice"));
    const missing = projects.of(asked({ [PROJECT_HEADER]: "no/such/folder" }, alice));
    assert.equal(missing, projects.current("alice"));
    assert.deepEqual(projects.known("alice"), []); // no project was made for the folder
  }
});

test("test_a_project_taken_off_the_list_rests_until_it_is_worked_in_again_and_loses_nothing", async () => {
  freshHome();
  const dir = realpathSync.native(tmpDir());
  const other = path.join(dir, "other");
  mkdirSync(other);
  writeFileSync(path.join(other, "mine.txt"), "x");
  const { app, projects, project } = personalApp(dir, new FakeBrain());
  const kept = projects.for("", other);
  kept.channels.human("web:1", "what was said");
  projects.use(kept);
  const page = kept.channels.subscribe();

  assert.match(projects.remove(project.repo) ?? "", /cannot be taken off/);
  assert.match(projects.remove(path.join(dir, "none")) ?? "", /unknown project/);
  const work = Promise.withResolvers<void>();
  const run = kept.background.spawn(() => work.promise);
  assert.match(projects.remove(other) ?? "", /still at work/);
  work.resolve();
  await run.promise;
  assert.equal(projects.current(""), kept);

  // the page that showed it is told to show the first one
  assert.equal(projects.remove(other), null);
  assert.equal(projects.current(""), project);
  const told = await page.get();
  assert.ok(told.type === "project" && told.repo === project.repo);
  assert.deepEqual(kept.log.load(""), []); // and that is no line of a chat
  kept.log.append("", { type: "project", channel: "", repo: other }); // an older build's
  assert.deepEqual(
    kept.log.chats([]).map((c) => c.id),
    ["web:1"],
  );
  const listed = () => projects.list("").map((r) => [r.repo, r.removable]);
  assert.deepEqual(listed(), [[project.repo, false]]);

  // a start does not wake it
  await app.start();
  await app.stop();
  assert.deepEqual(projects.all(), [project]);
  const again = personalApp(dir, new FakeBrain()).projects;
  assert.deepEqual(again.known(""), [project.repo]);

  // its folder is picked again: it is back, with what was said in it
  const back = projects.for("", other);
  assert.deepEqual(
    back.log.load("web:1").map((m) => m.type === "human" && m.text),
    ["what was said"],
  );
  assert.ok(existsSync(path.join(other, "mine.txt")));
  assert.equal(listed().length, 2);
  assert.equal(personalApp(dir, new FakeBrain()).projects.known("").length, 2); // and at the next start too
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
