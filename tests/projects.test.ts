import assert from "node:assert/strict";
import { existsSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from "node:fs";
import type { IncomingMessage } from "node:http";
import path from "node:path";
import { mock, type TestContext, test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { newBrainResult } from "../src/core/domain.ts";
import { projectDir, projectsOf, userProjectDir } from "../src/core/home.ts";
import { chatSource } from "../src/core/uilog.ts";
import { LOCAL_USER, type User, Users } from "../src/core/users.ts";
import { EventKind, newEvent } from "../src/orchestrator/state.ts";
import { EventStore } from "../src/orchestrator/store.ts";
import type { Hub } from "../src/server/chat_apps/hub.ts";
import { BadRequest, PROJECT_HEADER, Req } from "../src/server/http.ts";
import type { Project } from "../src/server/project.ts";
import { resolveReal } from "../src/std/files.ts";
import {
  companyApp,
  freshHome,
  personalApp,
  startServer,
  temporaryFolder,
} from "./support/helpers.ts";
import { SPEC } from "./support/scripts.ts";

interface TwoProjects {
  readonly server: Awaited<ReturnType<typeof startServer>>;
  readonly inA: Project;
  readonly inB: Project;
}

function cutOff(repo: string, feature: string): void {
  mkdirSync(repo, { recursive: true });
  const state = projectDir(repo);
  mkdirSync(state, { recursive: true });
  writeFileSync(path.join(state, "repo.txt"), repo);
  new EventStore(path.join(state, "events.db")).append(
    newEvent(feature, EventKind.REQUESTED, { request: "r" }),
  );
}

function asked(headers: Record<string, string>, user: User = LOCAL_USER): Req {
  const raw = { method: "GET", url: "/api/status", headers } as unknown as IncomingMessage;
  const req = new Req(raw);
  req.user = user;
  return req;
}

async function workCutOffByARestartIsPickedUpInEveryKnownProjectAtStart(): Promise<void> {
  freshHome();
  const dir = realpathSync.native(temporaryFolder());
  const [first, second] = [path.join(dir, "first"), path.join(dir, "second")];
  cutOff(first, "F1");
  cutOff(second, "F2");
  const brain = new FakeBrain(
    newBrainResult({ sessionId: "s-1", text: "", structured: SPEC }),
    newBrainResult({ sessionId: "s-2", text: "", structured: SPEC }),
  );
  const { app, projects } = personalApp(dir, brain, { repo: first });
  assert.deepEqual(
    projects.builtProjects().map((p) => p.repo),
    [first],
  );
  await app.start();
  try {
    assert.deepEqual(
      projects
        .builtProjects()
        .map((p) => p.repo)
        .sort(),
      [first, second],
    );
    for (const built of projects.builtProjects()) await built.orch.waitIdle();
    assert.equal(brain.requests.length, 2);
    assert.ok(brain.requests.every((r) => r.instruction.includes("The harness restarted")));
    for (const built of projects.builtProjects()) assert.equal(built.orch.featureIds().length, 1);
  } finally {
    await app.stop();
  }
}

async function aProjectIsBuiltOnceAndARequestNamingNoWorkspaceGetsTheDefault(): Promise<void> {
  freshHome();
  const dir = temporaryFolder();
  const { projects, project, repo } = personalApp(dir, new FakeBrain());
  assert.equal(projects.projectOf("", ""), project);
  assert.equal(projects.projectOf("", null), project);
  assert.equal(projects.projectOf("", repo), project);
  const other = path.join(dir, "other");
  mkdirSync(other);
  const built = projects.projectOf("", other);
  assert.notEqual(built, project);
  assert.equal(projects.projectOf("", other), built);
  assert.deepEqual(projects.builtProjects(), [project, built]);
  assert.deepEqual(projects.workspacesOf(""), [repo, other].sort());
  assert.equal(projects.label(built), other);
}

async function usePointsTheWebUiAtAProjectAndTellsTheOneItLeft(): Promise<void> {
  freshHome();
  const dir = temporaryFolder();
  const { projects, project } = personalApp(dir, new FakeBrain());
  const other = path.join(dir, "other");
  mkdirSync(other);
  const target = projects.projectOf("", other);
  const page = project.channels.subscribe();
  assert.equal(projects.shownTo(""), project);
  projects.showInWebUi(target);
  assert.equal(projects.shownTo(""), target);
  const told = await page.get();
  assert.ok(told.type === "project");
  assert.equal(told.repo, other);
  projects.showInWebUi(target);
  assert.equal(page.size, 0);
}

async function ofGivesAPersonalRequestTheProjectOfTheFolderItNamesAndTheWebsWithoutOne(): Promise<void> {
  freshHome();
  const dir = temporaryFolder();
  const { projects, project } = personalApp(dir, new FakeBrain());
  const [first, second] = [path.join(dir, "a"), path.join(dir, "b")];
  mkdirSync(first);
  mkdirSync(second);
  assert.equal(projects.forRequest(asked({})), project, "no header: what the web UI shows");
  assert.equal(projects.forRequest(asked({ [PROJECT_HEADER]: "" })), project);
  const inA = projects.forRequest(asked({ [PROJECT_HEADER]: encodeURIComponent(first) }));
  assert.equal(inA, projects.projectOf("", realpathSync.native(first)));
  assert.notEqual(inA, project);
  assert.notEqual(
    projects.forRequest(asked({ [PROJECT_HEADER]: encodeURIComponent(second) })),
    inA,
  );
  assert.equal(
    projects.forRequest(asked({ [PROJECT_HEADER]: first })),
    inA,
    "a path sent as it is, no `%` in it",
  );
  assert.equal(
    projects.forRequest(asked({ [PROJECT_HEADER]: encodeURIComponent(project.repo) })),
    project,
  );
  assert.equal(projects.shownTo(""), project, "the web UI shows what it showed");
  assert.throws(
    () => projects.forRequest(asked({ [PROJECT_HEADER]: path.join(dir, "none") })),
    BadRequest,
  );
  assert.throws(
    () => projects.forRequest(asked({ [PROJECT_HEADER]: "a/b" })),
    /not a full path: a\/b/,
  );
}

async function aChatAppsConnectionsChangingReachesTheOwnersWebUIAndAProjectThatCannotResumeIsToldOf(): Promise<void> {
  freshHome();
  const { projects, project } = personalApp(temporaryFolder(), new FakeBrain());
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
  const users = new Users(path.join(temporaryFolder(), "users.json"));
  users.add("alice");
  users.add("bob");
  const { projects } = companyApp(users);
  assert.equal(projects.remote, true);
  const workspace = "C:\\Users\\dev\\app";
  const alice = projects.projectOf("alice", workspace);
  assert.equal(alice.user, "alice");
  assert.equal(alice.workspace, workspace);
  assert.equal(alice.repo, path.join(userProjectDir("alice", workspace), "cwd"));
  assert.equal(alice.routines, null, "the repo is not on this disk");
  assert.equal(projects.label(alice), workspace);
  assert.notEqual(projects.projectOf("bob", workspace), alice);
  assert.deepEqual(projects.workspacesOf("alice"), [workspace]);
  assert.deepEqual(projects.workspacesOf("bob"), [workspace]);
  assert.deepEqual(projects.workspacesOf("carol"), []);
  assert.equal(
    projects.projectOf("alice", null).workspace,
    "",
    "no workspace named: the `web` one",
  );
  const [alicePage, bobPage] = [
    alice.channels.subscribe(),
    projects.projectOf("bob", workspace).channels.subscribe(),
  ];
  projects.connectionsChanged((user) => user === "alice");
  assert.deepEqual(await alicePage.get(), { type: "connections", channel: "" });
  assert.equal(bobPage.size, 0);
}

async function aCompanyUserReturnsToTheWorkspaceTheyLastWorkedInAfterARestart(): Promise<void> {
  freshHome();
  const users = new Users(path.join(temporaryFolder(), "users.json"));
  users.add("alice");
  const before = companyApp(users).projects;
  before.projectOf("alice", "/work/one");
  before.projectOf("alice", "/work/two");
  new EventStore(path.join(userProjectDir("alice", "/work/two"), "events.db")).append(
    newEvent("F1", EventKind.REQUESTED, { request: "r" }),
  );

  const after = companyApp(users).projects;
  assert.equal(after.shownTo("alice").workspace, "/work/two");
  assert.deepEqual(after.workspacesOf("alice"), ["/work/one", "/work/two"]);
}

async function ofOnACompanyServerIgnoresTheHeaderAndGivesTheUsersProject(): Promise<void> {
  freshHome();
  const users = new Users(path.join(temporaryFolder(), "users.json"));
  users.add("alice");
  const { projects } = companyApp(users);
  const alice: User = { name: "alice", admin: false };
  const dir = temporaryFolder();
  const named = projects.forRequest(asked({ [PROJECT_HEADER]: encodeURIComponent(dir) }, alice));
  assert.equal(named, projects.shownTo("alice"));
  const missing = projects.forRequest(asked({ [PROJECT_HEADER]: "no/such/folder" }, alice));
  assert.equal(missing, projects.shownTo("alice"));
  assert.deepEqual(projects.workspacesOf("alice"), [], "no project was made for the folder");
}

test("test_a_company_servers_project_is_one_per_user_and_workspace_and_a_user_returns_to_the_last_one", async () => {
  await aCompanyServersProjectIsOnePerUserAndWorkspaceWithItsOwnEmptyCwd();
  await aCompanyUserReturnsToTheWorkspaceTheyLastWorkedInAfterARestart();
  await ofOnACompanyServerIgnoresTheHeaderAndGivesTheUsersProject();
});

test("test_a_project_taken_off_the_list_rests_until_it_is_worked_in_again_and_loses_nothing", async () => {
  freshHome();
  const dir = realpathSync.native(temporaryFolder());
  const other = path.join(dir, "other");
  mkdirSync(other);
  writeFileSync(path.join(other, "mine.txt"), "x");
  const { app, projects, project } = personalApp(dir, new FakeBrain());
  const kept = projects.projectOf("", other);
  kept.channels.human("web:1", "what was said");
  projects.showInWebUi(kept);
  const page = kept.channels.subscribe();

  assert.match(projects.remove(project.repo) ?? "", /cannot be taken off/);
  assert.match(projects.remove(path.join(dir, "none")) ?? "", /unknown project/);
  const work = Promise.withResolvers<void>();
  const run = kept.background.spawn(() => work.promise);
  assert.match(projects.remove(other) ?? "", /still at work/);
  work.resolve();
  await run.promise;
  assert.equal(projects.shownTo(""), kept);

  assert.equal(projects.remove(other), null);
  assert.equal(projects.shownTo(""), project);
  const told = await page.get();
  assert.ok(told.type === "project" && told.repo === project.repo);
  assert.deepEqual(kept.log.load(""), [], "and that is no line of a chat");
  kept.log.append("", { type: "project", channel: "", repo: other });
  assert.deepEqual(
    kept.log.chats([]).map((c) => c.id),
    ["web:1"],
  );
  const listed = (): unknown[][] => projects.list("").map((row) => [row.project, row.removable]);
  assert.deepEqual(listed(), [[project.repo, false]]);

  await app.start();
  await app.stop();
  assert.deepEqual(projects.builtProjects(), [project]);
  const again = personalApp(dir, new FakeBrain()).projects;
  assert.deepEqual(again.workspacesOf(""), [project.repo]);

  const back = projects.projectOf("", other);
  assert.deepEqual(
    back.log.load("web:1").map((m) => m.type === "human" && m.text),
    ["what was said"],
  );
  assert.ok(existsSync(path.join(other, "mine.txt")));
  assert.equal(listed().length, 2);
  assert.equal(
    personalApp(dir, new FakeBrain()).projects.workspacesOf("").length,
    2,
    "and at the next start too",
  );
});

test("test_the_default_project_is_found_whatever_the_letter_case_of_its_folder", (context: TestContext) => {
  const dir = realpathSync.native(temporaryFolder());
  const spelled = path.join(path.dirname(dir), path.basename(dir).toUpperCase(), "Repo Dir");
  mkdirSync(path.join(dir, "Repo Dir"), { recursive: true });
  if (!existsSync(spelled) || realpathSync.native(spelled) !== path.join(dir, "Repo Dir")) {
    return context.skip("needs a case-insensitive file system");
  }
  const { projects, project } = personalApp(dir, new FakeBrain(), { repo: spelled });
  const real = resolveReal(spelled);
  assert.equal(
    projects.projectOf("", real),
    project,
    "the picker's spelling is the default project",
  );
  assert.equal(projects.builtProjects().length, 1);
  assert.deepEqual(projects.workspacesOf(""), [real]);
});

async function twoProjects(): Promise<TwoProjects> {
  freshHome();
  const dir = realpathSync.native(temporaryFolder());
  const [first, second] = [path.join(dir, "a"), path.join(dir, "b")];
  mkdirSync(first);
  mkdirSync(second);
  const { app, projects } = personalApp(dir, new FakeBrain(), {
    repo: first,
    sendsRequestsAsWritten: true,
  });
  const [inA, inB] = [projects.projectOf("", first), projects.projectOf("", second)];
  projects.showInWebUi(inB);
  return { server: await startServer(app), inA, inB };
}

test("test_a_write_lands_in_the_project_it_names_and_one_that_names_none_is_refused", async () => {
  const { server, inA, inB } = await twoProjects();
  const write = (headers: Record<string, string>): Promise<Response> =>
    fetch(`${server.url}/api/lobby`, {
      method: "POST",
      headers: { "content-type": "application/json", ...headers },
      body: JSON.stringify({ text: "/help", chat: "web:0123abcd" }),
    });
  try {
    const refused = await write({});
    assert.equal(refused.status, 400);
    assert.match(((await refused.json()) as { error: string }).error, /names no project/);
    assert.deepEqual([inA.log.chats([]), inB.log.chats([])], [[], []]);

    assert.equal((await write({ [PROJECT_HEADER]: encodeURIComponent(inA.repo) })).status, 200);
    assert.deepEqual(
      inA.log.chats([]).map((chat) => chat.id),
      ["web:0123abcd"],
    );
    assert.deepEqual(inB.log.chats([]), []);
  } finally {
    await server.close();
  }
});

test("test_the_stream_says_which_project_it_is_for_and_carries_no_other_projects_lines", async () => {
  const { server, inA, inB } = await twoProjects();
  const stop = new AbortController();
  try {
    const response = await fetch(`${server.url}/api/stream?repo=${encodeURIComponent(inA.repo)}`, {
      signal: stop.signal,
    });
    assert.ok(response.body);
    const reader = response.body.getReader();
    let received = "";
    const until = async (text: string): Promise<void> => {
      while (!received.includes(text)) {
        const chunk = await reader.read();
        assert.ok(!chunk.done, `the stream ended before ${text}`);
        received += new TextDecoder().decode(chunk.value);
      }
    };
    await until("\r\n\r\n");
    const opening: unknown = JSON.parse(received.split("\r\n")[0].slice("data: ".length));
    assert.deepEqual(opening, { type: "project", channel: "", repo: inA.repo });
    await inB.channels.notify("web:b", "a line of b");
    await inA.channels.notify("web:a", "a line of a");
    await until("a line of a");
    assert.ok(!received.includes("a line of b"));
  } finally {
    stop.abort();
    await server.close();
  }
});

test("test_a_chat_app_stays_in_the_project_it_picked_when_the_web_ui_shows_another", () => {
  freshHome();
  const dir = realpathSync.native(temporaryFolder());
  const other = path.join(dir, "other");
  mkdirSync(other);
  const hubs: Hub[] = [];
  const bots = (hub: Hub): [] => {
    hubs.push(hub);
    return [];
  };
  const { projects, project, repo } = personalApp(dir, new FakeBrain(), { bots });
  const [hub] = hubs;
  projects.showInWebUi(projects.projectOf("", other));
  assert.equal(hub.currentProject(), project, "nothing picked: the folder it was started in");
  hub.switchRepo(other);
  projects.showInWebUi(project);
  assert.equal(hub.currentProject().repo, other);
  assert.equal(projects.remove(other), null);
  assert.equal(hub.currentProject().repo, repo, "a project taken off the list is left");
});

const slipsOf = (url: string, folder: string): Promise<Response> =>
  fetch(`${url}/api/slips?repo=${encodeURIComponent(folder)}`);

const namingByHeader = (folder: string): { headers: Record<string, string> } => ({
  headers: { [PROJECT_HEADER]: encodeURIComponent(folder) },
});

test("test_the_query_names_only_a_project_that_is_already_open", async () => {
  freshHome();
  const dir = realpathSync.native(temporaryFolder());
  const other = path.join(dir, "other");
  mkdirSync(other);
  const { app, projects, repo } = personalApp(dir, new FakeBrain());
  const server = await startServer(app);
  try {
    assert.equal((await slipsOf(server.url, other)).status, 400);
    assert.equal((await slipsOf(server.url, "\\\\evil.invalid\\share\\x")).status, 400);
    assert.ok(!projects.workspacesOf("").includes(other));
    assert.ok(!existsSync(projectDir(other)));
    assert.equal((await slipsOf(server.url, repo)).status, 200);
    assert.equal((await fetch(`${server.url}/api/slips`, namingByHeader(other))).status, 200);
    assert.equal((await slipsOf(server.url, other)).status, 200);
  } finally {
    await server.close();
  }
});

test("test_a_listed_project_on_a_share_that_is_gone_stays_listed_and_stops_nothing", {
  skip: process.platform !== "win32",
}, async () => {
  freshHome();
  const dir = temporaryFolder();
  const gone = "\\\\localhost\\no-such-share-of-luxebots\\project";
  const state = path.join(projectsOf(""), "gone");
  mkdirSync(state, { recursive: true });
  writeFileSync(path.join(state, "repo.txt"), gone);
  const { app, projects } = personalApp(dir, new FakeBrain(), { repo: dir });
  await app.start();
  try {
    assert.ok(projects.workspacesOf("").includes(gone));
  } finally {
    await app.stop();
  }
});

test("test_the_home_is_no_project_and_a_project_around_it_does_not_show_it", async () => {
  freshHome();
  const dir = realpathSync.native(temporaryFolder());
  const home = path.join(dir, ".luxebots");
  process.env.LUXEBOTS_HOME = home;
  const worktree = path.join(home, "projects", "p", "worktrees", "w");
  mkdirSync(worktree, { recursive: true });
  mkdirSync(path.join(home, "claude"));
  writeFileSync(path.join(worktree, "a.txt"), "mine");
  writeFileSync(path.join(home, "secrets.json"), '{"version": 2, "secrets": {}}');
  writeFileSync(path.join(dir, "own.txt"), "own");
  symlinkSync(home, path.join(dir, "link"), "junction");
  const { app } = personalApp(dir, new FakeBrain(), { repo: dir });
  const server = await startServer(app);
  const asked = (route: string, folder: string, init: object = {}): Promise<Response> =>
    fetch(server.url + route, { ...namingByHeader(folder), ...init });
  try {
    for (const folder of [home, path.join(home, "claude"), path.join(dir, "link")]) {
      assert.equal((await asked("/api/code", folder)).status, 400, folder);
    }
    const alias = `\\\\localhost\\${home[0]}$${home.slice(2)}`;
    if (process.platform === "win32" && existsSync(alias)) {
      assert.equal((await asked("/api/code", alias)).status, 400, alias);
    }
    const switched = await fetch(`${server.url}/api/project`, {
      method: "POST",
      body: JSON.stringify({ repo: home }),
    });
    assert.equal(switched.status, 400);
    assert.equal((await asked("/api/code", worktree)).status, 200);
    assert.equal((await asked("/api/code/file?file=a.txt", worktree)).status, 200);

    const { files } = (await (await asked("/api/code", dir)).json()) as { files: string[] };
    assert.ok(files.includes("own.txt"));
    assert.deepEqual(
      files.filter((file) => file.startsWith(".luxebots")),
      [],
    );
    const secret = encodeURIComponent(".luxebots/secrets.json");
    assert.equal((await asked(`/api/code/file?file=${secret}`, dir)).status, 404);
    const linked = encodeURIComponent("link/secrets.json");
    assert.equal((await asked(`/api/code/file?file=${linked}`, dir)).status, 404);
    for (const body of [
      { do: "create", file: ".luxebots/new.txt" },
      { do: "rename", file: "own.txt", to: ".luxebots/own.txt" },
      { do: "delete", file: ".luxebots/secrets.json" },
    ]) {
      const reply = await asked("/api/code/file", dir, {
        method: "POST",
        body: JSON.stringify(body),
      });
      assert.equal(reply.status, 404, body.do);
    }
    const found = (await (await asked("/api/files?q=secrets", dir)).json()) as string[];
    assert.deepEqual(found, []);
  } finally {
    await server.close();
  }
});
