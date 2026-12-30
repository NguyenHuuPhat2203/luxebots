import assert from "node:assert/strict";
import { existsSync, mkdirSync, realpathSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import path from "node:path";
import { mock, type TestContext, test } from "node:test";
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

function cutOff(repo: string, feature: string): void {
  mkdirSync(repo, { recursive: true });
  const state = projectDir(repo);
  mkdirSync(state, { recursive: true });
  writeFileSync(path.join(state, "repo.txt"), repo);
  new EventStore(path.join(state, "events.db")).append(
    newEvent(feature, EventKind.REQUESTED, { request: "r" }),
  );
}

function asked(headers: Record<string, string>, user: User = LOCAL): Req {
  const raw = { method: "GET", url: "/api/status", headers } as unknown as IncomingMessage;
  const req = new Req(raw);
  req.user = user;
  return req;
}

async function workCutOffByARestartIsPickedUpInEveryKnownProjectAtStart(): Promise<void> {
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
    [first],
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
    for (const built of projects.all()) await built.orch.waitIdle();
    assert.equal(brain.requests.length, 2);
    assert.ok(brain.requests.every((r) => r.instruction.includes("The harness restarted")));
    for (const built of projects.all()) assert.equal(built.orch.featureIds().length, 1);
  } finally {
    await app.stop();
  }
}

async function aProjectIsBuiltOnceAndARequestNamingNoWorkspaceGetsTheDefault(): Promise<void> {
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

async function usePointsTheWebUiAtAProjectAndTellsTheOneItLeft(): Promise<void> {
  freshHome();
  const dir = tmpDir();
  const { projects, project } = personalApp(dir, new FakeBrain());
  const other = path.join(dir, "other");
  mkdirSync(other);
  const target = projects.for("", other);
  const page = project.channels.subscribe();
  assert.equal(projects.current(""), project);
  projects.use(target);
  assert.equal(projects.current(""), target);
  const told = await page.get();
  assert.ok(told.type === "project");
  assert.equal(told.repo, other);
  projects.use(target);
  assert.equal(page.size, 0);
}

async function ofGivesAPersonalRequestTheProjectOfTheFolderItNamesAndTheWebsWithoutOne(): Promise<void> {
  freshHome();
  const dir = tmpDir();
  const { projects, project } = personalApp(dir, new FakeBrain());
  const [first, second] = [path.join(dir, "a"), path.join(dir, "b")];
  mkdirSync(first);
  mkdirSync(second);
  assert.equal(projects.of(asked({})), project, "no header: what the web UI shows");
  assert.equal(projects.of(asked({ [PROJECT_HEADER]: "" })), project);
  const inA = projects.of(asked({ [PROJECT_HEADER]: encodeURIComponent(first) }));
  assert.equal(inA, projects.for("", realpathSync.native(first)));
  assert.notEqual(inA, project);
  assert.notEqual(projects.of(asked({ [PROJECT_HEADER]: encodeURIComponent(second) })), inA);
  assert.equal(
    projects.of(asked({ [PROJECT_HEADER]: first })),
    inA,
    "a path sent as it is, no `%` in it",
  );
  assert.equal(projects.of(asked({ [PROJECT_HEADER]: encodeURIComponent(project.repo) })), project);
  assert.equal(projects.current(""), project, "the web UI shows what it showed");
  assert.throws(() => projects.of(asked({ [PROJECT_HEADER]: path.join(dir, "none") })), BadRequest);
  assert.throws(() => projects.of(asked({ [PROJECT_HEADER]: "a/b" })), /not a full path: a\/b/);
}

async function aChatAppsConnectionsChangingReachesTheOwnersWebUIAndAProjectThatCannotResumeIsToldOf(): Promise<void> {
  freshHome();
  const { projects, project } = personalApp(tmpDir(), new FakeBrain());
  const page = project.channels.subscribe();
  projects.connectionsChanged(() => false);
  assert.deepEqual(await page.get(), { type: "connections", channel: "" });
  mock.method(project.changes, "resume", () => {
    throw new Error("the log is torn");
  });
  await projects.resumeAll();
  const told = await page.get();
  assert.ok(
    told.type === "notify" && told.text === "cut-off work was not picked up: the log is torn",
    JSON.stringify(told),
  );
  mock.restoreAll();
}

test("test_projects_are_built_once_picked_by_the_header_and_picked_up_at_start", async () => {
  await workCutOffByARestartIsPickedUpInEveryKnownProjectAtStart();
  await aProjectIsBuiltOnceAndARequestNamingNoWorkspaceGetsTheDefault();
  await usePointsTheWebUiAtAProjectAndTellsTheOneItLeft();
  await ofGivesAPersonalRequestTheProjectOfTheFolderItNamesAndTheWebsWithoutOne();
  await aChatAppsConnectionsChangingReachesTheOwnersWebUIAndAProjectThatCannotResumeIsToldOf();
  assert.equal(chatSource("tui:0a1b2c3d", []), "tui");
  assert.equal(chatSource("web:0a1b2c3d", []), "web");
  assert.equal(chatSource("tuix:1", []), null);
  assert.equal(chatSource("F12", []), null, "a feature's channel");
});

async function aCompanyServersProjectIsOnePerUserAndWorkspaceWithItsOwnEmptyCwd(): Promise<void> {
  freshHome();
  const users = new Users(path.join(tmpDir(), "users.json"));
  users.add("alice");
  users.add("bob");
  const { projects } = companyApp(users);
  assert.equal(projects.remote, true);
  const workspace = "C:\\Users\\dev\\app";
  const alice = projects.for("alice", workspace);
  assert.equal(alice.user, "alice");
  assert.equal(alice.workspace, workspace);
  assert.equal(alice.repo, path.join(userProjectDir("alice", workspace), "cwd"));
  assert.equal(alice.routines, null, "the repo is not on this disk");
  assert.equal(projects.label(alice), workspace);
  assert.notEqual(projects.for("bob", workspace), alice);
  assert.deepEqual(projects.known("alice"), [workspace]);
  assert.deepEqual(projects.known("bob"), [workspace]);
  assert.deepEqual(projects.known("carol"), []);
  assert.equal(projects.for("alice", null).workspace, "", "no workspace named: the `web` one");
  const [alicePage, bobPage] = [
    alice.channels.subscribe(),
    projects.for("bob", workspace).channels.subscribe(),
  ];
  projects.connectionsChanged((user) => user === "alice");
  assert.deepEqual(await alicePage.get(), { type: "connections", channel: "" });
  assert.equal(bobPage.size, 0);
}

async function aCompanyUserReturnsToTheWorkspaceTheyLastWorkedInAfterARestart(): Promise<void> {
  freshHome();
  const users = new Users(path.join(tmpDir(), "users.json"));
  users.add("alice");
  const before = companyApp(users).projects;
  before.for("alice", "/work/one");
  before.for("alice", "/work/two");
  new EventStore(path.join(userProjectDir("alice", "/work/two"), "events.db")).append(
    newEvent("F1", EventKind.REQUESTED, { request: "r" }),
  );

  const after = companyApp(users).projects;
  assert.equal(after.current("alice").workspace, "/work/two");
  assert.deepEqual(after.known("alice"), ["/work/one", "/work/two"]);
}

async function ofOnACompanyServerIgnoresTheHeaderAndGivesTheUsersProject(): Promise<void> {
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
  assert.deepEqual(projects.known("alice"), [], "no project was made for the folder");
}

test("test_a_company_servers_project_is_one_per_user_and_workspace_and_a_user_returns_to_the_last_one", async () => {
  await aCompanyServersProjectIsOnePerUserAndWorkspaceWithItsOwnEmptyCwd();
  await aCompanyUserReturnsToTheWorkspaceTheyLastWorkedInAfterARestart();
  await ofOnACompanyServerIgnoresTheHeaderAndGivesTheUsersProject();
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

  assert.equal(projects.remove(other), null);
  assert.equal(projects.current(""), project);
  const told = await page.get();
  assert.ok(told.type === "project" && told.repo === project.repo);
  assert.deepEqual(kept.log.load(""), [], "and that is no line of a chat");
  kept.log.append("", { type: "project", channel: "", repo: other });
  assert.deepEqual(
    kept.log.chats([]).map((c) => c.id),
    ["web:1"],
  );
  const listed = (): unknown[][] => projects.list("").map((row) => [row.repo, row.removable]);
  assert.deepEqual(listed(), [[project.repo, false]]);

  await app.start();
  await app.stop();
  assert.deepEqual(projects.all(), [project]);
  const again = personalApp(dir, new FakeBrain()).projects;
  assert.deepEqual(again.known(""), [project.repo]);

  const back = projects.for("", other);
  assert.deepEqual(
    back.log.load("web:1").map((m) => m.type === "human" && m.text),
    ["what was said"],
  );
  assert.ok(existsSync(path.join(other, "mine.txt")));
  assert.equal(listed().length, 2);
  assert.equal(
    personalApp(dir, new FakeBrain()).projects.known("").length,
    2,
    "and at the next start too",
  );
});

test("test_the_default_project_is_found_whatever_the_letter_case_of_its_folder", (context: TestContext) => {
  const dir = realpathSync.native(tmpDir());
  const spelled = path.join(path.dirname(dir), path.basename(dir).toUpperCase(), "Repo Dir");
  mkdirSync(path.join(dir, "Repo Dir"), { recursive: true });
  if (!existsSync(spelled) || realpathSync.native(spelled) !== path.join(dir, "Repo Dir")) {
    return context.skip("needs a case-insensitive file system");
  }
  const { projects, project } = personalApp(dir, new FakeBrain(), { repo: spelled });
  const real = resolveReal(spelled);
  assert.equal(projects.for("", real), project, "the picker's spelling is the default project");
  assert.equal(projects.all().length, 1);
  assert.deepEqual(projects.known(""), [real]);
});
