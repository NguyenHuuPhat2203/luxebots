import assert from "node:assert/strict";
import { mkdirSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { request } from "node:http";
import path from "node:path";
import { mock, type TestContext, test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { type BrainRequest, type BrainResult, newBrainResult, Role } from "../src/core/domain.ts";
import { homeDir } from "../src/core/home.ts";
import { Users } from "../src/core/users.ts";
import type { StatusBody } from "../src/core/wire.ts";
import { Inbox } from "../src/mail/inbox.ts";
import type { ChatBridge } from "../src/server/chat_apps/chat_bridge.ts";
import type { Project } from "../src/server/project.ts";
import { sleep } from "../src/std/aio.ts";
import type { Json } from "../src/std/compat.ts";
import { companyApp, FakeAuth, personalApp, startServer, tmpDir } from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";

const ROUTE = {
  department: "it-department",
  model: "sonnet",
  effort: "medium",
  flow: "none",
  featureId: "",
  approved: false,
  reason: "",
};

interface LogRow {
  type: string;
  gate?: string;
  kind?: string;
  id: number;
}

interface FeatureRow {
  state: string;
  chat: string | null;
  sessions: Record<string, string>;
}

interface PersonalServer {
  project: Project;
  server: Awaited<ReturnType<typeof startServer>>;
}

const SPEC = {
  title: "T",
  userStories: ["s"],
  acceptanceCriteria: [{ text: "ac1", verify: "read" }],
  questions: [],
};
const TASK = { id: "api", role: "software-engineer", instruction: "i", dependsOn: [] };
const CHANGE = { status: "changed", summary: "done" };
const PASS = { findings: [], unverified: [], summary: "correct", verified: [] };

const result = (sessionId: string, text: string, structured?: Json, costUsd = 0): BrainResult =>
  newBrainResult({ sessionId, text, structured: structured ?? null, costUsd });

const realDir = (): string => realpathSync.native(tmpDir());

const post = (
  url: string,
  route: string,
  body: unknown,
  headers: Record<string, string> = {},
): Promise<Response> =>
  fetch(url + route, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

async function developerRequest(extra: Record<string, unknown>): Promise<BrainRequest | undefined> {
  const brain = new FakeBrain(
    newBrainResult({ sessionId: "s-route", text: "", structured: ROUTE }),
    newBrainResult({ sessionId: "s-dev", text: "sure" }),
  );
  const { app, project } = personalApp(realpathSync.native(tmpDir()), brain);
  const server = await startServer(app);
  try {
    const response = await fetch(`${server.url}/api/lobby`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ text: "hi", ...extra }),
    });
    assert.equal(response.status, 200);
    await project.orch.waitIdle();
  } finally {
    await server.close();
  }
  return brain.requests[1];
}

async function developerEffort(effort: unknown): Promise<string> {
  return (await developerRequest({ effort }))?.effort ?? "no developer request";
}

async function personalServer(): Promise<PersonalServer> {
  const { app, project } = personalApp(realpathSync.native(tmpDir()), new FakeBrain());
  const server = await startServer(app);
  return { project, server };
}

test("test_a_request_body_that_is_wrong_is_a_400_and_runs_nothing_and_a_hand_edited_plan_or_spec_never_poisons_the_log", async (context: TestContext) => {
  assert.equal(
    await developerEffort("turbo"),
    "medium",
    'a web request naming an effort that does not exist leaves it to the router; the router\'s pick, not "turbo"',
  );
  assert.equal(await developerEffort("auto"), "medium");
  assert.equal(await developerEffort("high"), "high");
  for (const model of [5, ["opus"], { id: "opus" }, true]) {
    const developerRun = await developerRequest({ model });
    assert.equal(developerRun?.model, "sonnet", JSON.stringify(model));
  }
  assert.equal((await developerRequest({ model: "opus" }))?.model, "opus");
  await context.test("a body that is not a json object is a 400 and runs nothing", async () => {
    freshHome();
    const { project, server } = await personalServer();
    try {
      const routes: [string, string][] = [
        ["POST", "/api/lobby"],
        ["POST", "/api/project"],
        ["POST", "/api/session"],
        ["PUT", "/api/memory/notes.md"],
        ["POST", "/api/slips/answer"],
        ["POST", "/api/account"],
      ];
      for (const [method, route] of routes) {
        for (const body of ["{broken", "", "[1]", "null", '"text"', "7"]) {
          const response = await fetch(server.url + route, {
            method,
            headers: { "content-type": "application/json" },
            body,
          });
          assert.equal(response.status, 400, `${method} ${route} ${body}`);
          const error = ((await response.json()) as { error: string }).error;
          assert.ok(error.startsWith("the body "), error);
        }
      }
      assert.deepEqual(project.log.load(""), []);
    } finally {
      await server.close();
    }
  });
  await context.test("a lobby request without text is a 400 not the word undefined", async () => {
    freshHome();
    const { project, server } = await personalServer();
    try {
      for (const body of [{}, { text: 7 }, { text: null }]) {
        const response = await fetch(`${server.url}/api/lobby`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(body),
        });
        assert.equal(response.status, 400);
      }
      assert.deepEqual(project.log.load(""), []);
    } finally {
      await server.close();
    }
  });
  await context.test("a hand edited plan whose tasks is null is a 400 not a crash", async () => {
    freshHome();
    const { server } = await personalServer();
    try {
      const files = {
        id: "a",
        role: "software-engineer",
        instruction: "i",
        dependsOn: [],
        files: "a.ts",
      };
      for (const output of [
        { tasks: null },
        { tasks: "x" },
        { tasks: [null] },
        { tasks: [files] },
        {},
      ]) {
        const response = await fetch(`${server.url}/api/slips/answer`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ channel: "abc", key: "gate:plan:", approved: true, output }),
        });
        assert.equal(response.status, 400, JSON.stringify(output));
        const error = ((await response.json()) as { error: string }).error;
        assert.ok(error.startsWith("invalid plan: "), error);
      }
    } finally {
      await server.close();
    }
  });
  await context.test(
    "a hand edited spec of the wrong type is a 400 not a poisoned log",
    async () => {
      freshHome();
      const { server } = await personalServer();
      try {
        for (const output of [
          { acceptanceCriteria: "abc" },
          { acceptanceCriteria: [{}] },
          { userStories: 3 },
          { userStories: [{}] },
          { questions: {} },
          { questions: [{ question: "q", options: ["a", "b"], recommended: 5 }] },
          { questions: [{ question: "q", options: [1], recommended: 0 }] },
        ]) {
          const response = await fetch(`${server.url}/api/slips/answer`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ channel: "abc", key: "gate:spec:", approved: true, output }),
          });
          assert.equal(response.status, 400, JSON.stringify(output));
          const error = ((await response.json()) as { error: string }).error;
          assert.ok(error.startsWith("invalid spec: "), error);
        }
      } finally {
        await server.close();
      }
    },
  );
  await context.test("an output that is not an object is a 400 at any gate", async () => {
    freshHome();
    const { server } = await personalServer();
    try {
      for (const gate of ["spec", "plan", "change"]) {
        for (const output of [[], [1], "x", 7, true]) {
          const response = await fetch(`${server.url}/api/slips/answer`, {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ channel: "abc", key: `gate:${gate}:`, approved: true, output }),
          });
          assert.equal(response.status, 400, `${gate} ${JSON.stringify(output)}`);
          const error = ((await response.json()) as { error: string }).error;
          assert.equal(error, "output must be an object");
        }
      }
    } finally {
      await server.close();
    }
  });
});

test("test_a_bot_or_a_clock_job_that_throws_leaves_its_error_and_does_not_stop_the_rest", async (context: TestContext) => {
  await context.test("a bot that dies leaves its error in the log", async () => {
    freshHome();
    const brain = new FakeBrain();
    const boom = new Error("bot died");
    const dies = {
      name: "telegram",
      run: async () => Promise.reject(boom),
    } as unknown as ChatBridge<number>;
    const idles = { name: "discord", run: async () => {} } as unknown as ChatBridge<string>;
    const logged = mock.method(console, "error", () => {});
    const { app } = personalApp(tmpDir(), brain, {
      inbox: (note: ConstructorParameters<typeof Inbox>[2]): Inbox =>
        new Inbox(homeDir(), brain, note),
      bots: (): ChatBridge<string | number>[] => [dies, idles],
    });
    try {
      await app.start();
      await sleep(20);
      assert.ok(logged.mock.calls.some((c) => c.arguments[0] === boom));
    } finally {
      logged.mock.restore();
      await app.stop();
    }
  });
  await context.test("a job of the clock that throws does not stop the clock", async () => {
    freshHome();
    const brain = new FakeBrain();
    let ticks = 0;
    const { app, project } = personalApp(realDir(), brain, { period: 0.02 });
    assert.ok(project.routines);
    mock.method(project.routines, "tick", async () => {
      ticks++;
      if (ticks === 1) throw new Error("the model is down");
    });
    await app.start();
    try {
      for (let i = 0; i < 100 && ticks < 3; i++) await sleep(20);
      assert.ok(ticks >= 3, `the clock ran ${ticks} rounds after a job threw`);
    } finally {
      await app.stop();
    }
    const seen = ticks;
    await sleep(100);
    assert.equal(ticks, seen, "stopped");
  });
});

test("test_the_web_picker_the_host_check_and_the_static_routes_keep_to_their_folders", async (context: TestContext) => {
  await context.test(
    "a folder typed in the web picker must be a full path and may keep its quotes",
    async () => {
      freshHome();
      const folder = realpathSync.native(tmpDir());
      const other = path.join(folder, "other repo");
      mkdirSync(other);
      const { app } = personalApp(folder, new FakeBrain());
      const server = await startServer(app);
      const pick = (repo: string): Promise<Response> =>
        fetch(`${server.url}/api/project`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ repo }),
        });
      try {
        const relative = await pick("other repo");
        assert.equal(relative.status, 400);
        assert.deepEqual(await relative.json(), { error: "not a full path: other repo" });
        const missing = await pick(path.join(folder, "nowhere"));
        assert.equal(missing.status, 400);
        const driveless = await pick("\\other repo");
        assert.deepEqual(await driveless.json(), { error: "not a full path: \\other repo" });
        const pasted = await pick(` "${other}" `);
        assert.equal(pasted.status, 200);
        const status = (await (await fetch(`${server.url}/api/status`)).json()) as {
          repo: string;
          repos: string[];
        };
        assert.equal(status.repo, other);
        assert.ok(status.repos.includes(other), "offered by the picker from now on");
      } finally {
        await server.close();
      }
    },
  );
  await context.test(
    "a personal app refuses a host that is not this machine and a company app does not",
    async () => {
      freshHome();
      const { app } = personalApp(realDir(), new FakeBrain());
      const server = await startServer(app);
      const users = new Users(path.join(tmpDir(), "users.json"));
      const key = users.add("alice");
      const company = await startServer(companyApp(users).app);
      const send = (
        base: string,
        method: string,
        host: string,
        headers: Record<string, string> = {},
      ): Promise<number> =>
        new Promise<number>((resolve, reject) => {
          const { port } = new URL(base);
          const outgoing = request(
            { port, host: "127.0.0.1", path: "/api/status", method, headers: { host, ...headers } },
            (response) => response.resume().on("end", () => resolve(response.statusCode ?? 0)),
          );
          outgoing.on("error", reject).end(method === "POST" ? "{}" : undefined);
        });
      try {
        const port = new URL(server.url).port;
        const rebind = { origin: `http://rebind.example:${port}` };
        assert.equal(await send(server.url, "GET", `rebind.example:${port}`, rebind), 403);
        assert.equal(await send(server.url, "POST", `rebind.example:${port}`, rebind), 403);
        for (const host of [`127.0.0.1:${port}`, `localhost:${port}`, `LOCALHOST:${port}`]) {
          assert.equal(await send(server.url, "GET", host), 200, host);
        }
        const auth = { authorization: `Bearer ${key}` };
        assert.equal(await send(company.url, "GET", "luxe.example:8765", auth), 200);
        assert.equal(await send(company.url, "GET", "luxe.example:8765"), 401);
      } finally {
        await server.close();
        await company.close();
      }
    },
  );
  await context.test(
    "the screenshot route serves only a png of a hex feature under the shots folder",
    async () => {
      freshHome();
      const { project, server } = await personalServer();
      try {
        const shots = project.orch.shots as string;
        mkdirSync(path.join(shots, "abc123"), { recursive: true });
        writeFileSync(path.join(shots, "abc123", "home-1.png"), "PNG");
        writeFileSync(path.join(shots, "abc123", "notes.txt"), "text");
        writeFileSync(path.join(shots, "secret.png"), "SECRET");
        const get = (id: string, name: string): Promise<Response> =>
          fetch(`${server.url}/api/features/${id}/shots/${name}`);

        const ok = await get("abc123", "home-1.png");
        assert.equal(ok.status, 200);
        assert.equal(await ok.text(), "PNG");
        for (const [id, name, why] of [
          ["abc123", "gone.png", "not there"],
          ["abc123", "notes.txt", "not a png"],
          ["abc123", "HOME-1.png", "a name the shots never have"],
          ["abc123", "..%2Fsecret.png", "out of the feature's folder"],
          ["ABC123", "home-1.png", "not a lowercase hex id"],
          ["zz", "home-1.png", "not a hex id"],
          ["..%2F..", "secret.png", "a path as the id"],
        ]) {
          const response = await get(id, name);
          assert.equal(response.status, 404, `${id}/${name}: ${why}`);
          assert.ok(!(await response.text()).includes("SECRET"), `${id}/${name}`);
        }
      } finally {
        await server.close();
      }
    },
  );
  await context.test("the assets route never leaves the assets folder", async () => {
    freshHome();
    const { server } = await personalServer();
    try {
      for (const out of [
        "..%2F..%2Fpackage.json",
        "..%2Findex.html",
        "%2e%2e%2F..%2Fpackage.json",
      ]) {
        const response = await fetch(`${server.url}/assets/${out}`);
        assert.equal(response.status, 404, out);
        assert.equal(await response.text(), "Not Found");
      }
      assert.equal((await fetch(`${server.url}/assets/nothing-here.js`)).status, 404);
      assert.equal((await fetch(`${server.url}/assets`)).status, 404);
    } finally {
      await server.close();
    }
  });
});

test("test_ui_flow", async () => {
  const folder = realDir();
  const brain = new FakeBrain(
    result("s-route", "", ROUTE),
    result("s-dev", "sure"),
    result("s-ba", "", SPEC, 0.1),
    result("s-plan", "", { tasks: [TASK] }, 0.1),
    result("s-se", "", CHANGE, 0.1),
    result("s-qa", "", PASS, 0.1),
    result("s-sec", "", PASS, 0.1),
  );
  const auth = new FakeAuth();
  const { app, project } = personalApp(folder, brain, { repo: folder, auth });
  const { orch } = project;
  const server = await startServer(app);
  try {
    const get = (route: string): Promise<Response> => fetch(server.url + route);
    assert.deepEqual(
      await (await post(server.url, "/api/lobby", { text: "hi" })).json(),
      {
        ok: true,
      },
      "The one input: plain text goes through the router to the dev.",
    );
    await orch.waitIdle();
    assert.deepEqual(
      ((await (await get("/api/log")).json()) as LogRow[]).map((m) => m.type),
      ["human", "trace"],
    );
    const featureId = await orch.startFeature("r", { bypass: true });
    assert.ok(featureId.length === 8 && Number.parseInt(featureId, 16) >= 0);
    await orch.waitIdle();
    const firstFeature = ((await (await get("/api/features")).json()) as FeatureRow[])[0];
    assert.equal(firstFeature.state, "executing");
    assert.deepEqual(firstFeature.sessions, {
      "business-analyst": "s-ba",
      "tech-lead": "s-plan",
      "software-engineer": "s-se",
    });
    const logRows = (await (await get(`/api/log?channel=${featureId}`)).json()) as LogRow[];
    const kinds = new Set(logRows.map((m) => `${m.type}|${m.gate ?? ""}|${m.kind ?? ""}`));
    assert.ok(kinds.has("ask|change|gate"), "a gate's slip: the ask now carries its kind");
    assert.ok(kinds.has("trace||result"));
    const ids = logRows.map((m) => m.id);
    assert.deepEqual(
      ids,
      [...ids].sort((a, b) => a - b),
    );

    const decision = await post(server.url, "/api/slips/answer", {
      channel: featureId,
      key: "gate:change:api",
      approved: true,
      reason: "",
    });
    assert.deepEqual(await decision.json(), { note: "change (task api) approved" });
    await orch.waitIdle();
    assert.equal(
      ((await (await get("/api/features")).json()) as FeatureRow[])[0].state,
      "done_gate",
    );
    assert.ok((await (await get("/")).text()).includes("<html"));

    await post(server.url, "/api/lobby", { text: "/clear" });
    assert.equal(
      orch.session("", Role.SOFTWARE_ENGINEER),
      null,
      "Slash commands never reach an agent: /clear wipes the lobby's log and session.",
    );
    assert.deepEqual(
      ((await (await get("/api/log")).json()) as LogRow[]).map((m) => m.type),
      ["notify"],
    );

    auth.ok = false;
    assert.equal((await post(server.url, "/api/lobby", { text: "r" })).status, 409);
  } finally {
    await server.close();
  }
});

test("test_a_new_task_goes_to_who_the_human_picked_and_its_project_says_how_many_slips_wait", async () => {
  const folder = realDir();
  const gone = path.join(folder, "gone");
  mkdirSync(gone);
  const brain = new FakeBrain(result("s-route", "", ROUTE), result("s-ba", "", SPEC, 0.1));
  const { app, project, projects } = personalApp(folder, brain, { repo: folder });
  projects.for("", gone);
  const server = await startServer(app);
  try {
    const task = (mode: unknown): Promise<Response> =>
      post(server.url, "/api/lobby", { text: "add a login", chat: "web:0000000a", mode });
    assert.equal((await task("both")).status, 400);
    const team = async (): Promise<boolean> => {
      const response = await fetch(`${server.url}/api/status`);
      return ((await response.json()) as { flows: boolean }).flows;
    };
    project.settings.setFlows(false);
    assert.equal(await team(), false);
    assert.equal(
      (await task("team")).status,
      409,
      "the team is off: said, not handed to the developer",
    );
    assert.deepEqual(project.log.load("web:0000000a"), []);
    project.settings.setFlows(true);
    assert.equal(await team(), true);
    assert.equal(
      (await task("team")).status,
      200,
      "the router said developer: the human's pick wins",
    );
    await project.orch.waitIdle();
    const [feature] = (await (await fetch(`${server.url}/api/features`)).json()) as FeatureRow[];
    assert.deepEqual([feature.state, feature.chat], ["spec_gate", "web:0000000a"]);
    rmSync(gone, { recursive: true });
    const rows = await (await fetch(`${server.url}/api/projects`)).json();
    assert.deepEqual(
      rows,
      [{ repo: project.repo, waiting: 1, removable: false }],
      "a folder that is gone is not listed",
    );
  } finally {
    await server.close();
  }
});

test("test_only_a_server_the_desktop_app_runs_tells_a_browser_that_it_is_a_chat_channel", async () => {
  const users = new Users(path.join(tmpDir(), "users.json"));
  const headers = { authorization: `Bearer ${users.add("alice")}` };
  for (const [app, said] of [
    [personalApp(tmpDir(), new FakeBrain(), { app: true }).app, true],
    [personalApp(tmpDir(), new FakeBrain()).app, false],
    [companyApp(users).app, false],
  ] as const) {
    const server = await startServer(app);
    try {
      const status = (await (
        await fetch(`${server.url}/api/status`, { headers })
      ).json()) as StatusBody;
      assert.equal(status.app, said);
    } finally {
      await server.close();
    }
  }
});
