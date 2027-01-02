import assert from "node:assert/strict";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { type IncomingHttpHeaders, request } from "node:http";
import path from "node:path";
import { mock, test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { compose, formatHost, main } from "../src/cli.ts";
import {
  type BrainRequest,
  type BrainResult,
  newBrainResult,
  type TraceListener,
} from "../src/core/domain.ts";
import { homeDir } from "../src/core/home.ts";
import { Settings, validRemoteOrigin } from "../src/core/settings.ts";
import type { ProjectRow, SettingsStatus, StatusBody } from "../src/core/wire.ts";
import { PROJECT_HEADER } from "../src/server/http.ts";
import { LocalAccess } from "../src/server/local_access.ts";
import { untilAborted } from "../src/std/aio.ts";
import {
  FakeAuth,
  freshHome,
  OWNER_KEY,
  personalApp,
  startServer,
  temporaryFolder,
} from "./support/helpers.ts";

const ROUTE = {
  department: "it-department",
  model: "sonnet",
  effort: "medium",
  flow: "none",
  featureId: "",
  approved: false,
  reason: "",
};

const SPEC = {
  title: "Mobile spec",
  userStories: ["story"],
  acceptanceCriteria: [{ text: "ac1", verify: "read" }],
  questions: [],
};

const realDir = (): string => realpathSync.native(temporaryFolder());

function rawRequest(
  serverUrl: string,
  method: string,
  reqPath: string,
  headers: Record<string, string> = {},
  body?: string,
): Promise<{ status: number; headers: IncomingHttpHeaders; body: string }> {
  const { port } = new URL(serverUrl);
  return new Promise((resolve, reject) => {
    const req = request(
      {
        host: "127.0.0.1",
        port: Number(port),
        method,
        path: reqPath,
        headers:
          body === undefined
            ? headers
            : { "content-length": String(Buffer.byteLength(body)), ...headers },
      },
      (res) => {
        let text: string = "";
        res.setEncoding("utf-8").on("data", (chunk: string) => {
          text += chunk;
        });
        res.on("end", () =>
          resolve({ status: res.statusCode ?? 0, headers: res.headers, body: text }),
        );
      },
    );
    req.on("error", reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

class EchoBrain extends FakeBrain {
  override async run(brainRequest: BrainRequest): Promise<BrainResult> {
    this.requests.push(brainRequest);
    if (!brainRequest.claudeCode) {
      return newBrainResult({ sessionId: "s-route", text: "", structured: ROUTE });
    }
    return newBrainResult({ sessionId: "s-dev", text: "done" });
  }
}

class HoldingBrain extends FakeBrain {
  readonly began: PromiseWithResolvers<void> = Promise.withResolvers<void>();
  readonly release: PromiseWithResolvers<void> = Promise.withResolvers<void>();
  private readonly mode: "dev" | "spec";

  constructor(mode: "dev" | "spec") {
    super();
    this.mode = mode;
  }

  override async run(
    brainRequest: BrainRequest,
    _trace?: TraceListener,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    this.requests.push(brainRequest);
    if (!brainRequest.claudeCode && this.mode === "dev") {
      return newBrainResult({ sessionId: "s-route", text: "", structured: ROUTE });
    }
    if (this.mode === "spec" && brainRequest.outputSchema) {
      this.began.resolve();
      await untilAborted(this.release.promise, signal);
      return newBrainResult({ sessionId: "s-ba", text: "", structured: SPEC, costUsd: 0.05 });
    }
    if (this.mode === "dev") {
      this.began.resolve();
      await untilAborted(this.release.promise, signal);
      return newBrainResult({ sessionId: "s-dev", text: "finished" });
    }
    return newBrainResult({ sessionId: "s-route", text: "", structured: ROUTE });
  }
}

test("test_personal_install_with_remote_off_keeps_own_host_only_and_same_origin", async () => {
  freshHome();
  const { app, project } = personalApp(realDir(), new EchoBrain());
  const server = await startServer(app);
  try {
    const foreignHost = await rawRequest(server.url, "GET", "/api/projects", {
      host: "my-pc.tailnet.ts.net",
    });
    assert.equal(foreignHost.status, 403);
    assert.deepEqual(JSON.parse(foreignHost.body), {
      error: "this server answers only its own address",
    });

    const crossPost = await fetch(`${server.url}/api/lobby`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        origin: "https://mobile.example.com",
      },
      body: JSON.stringify({ text: "hello", chat: "web:c1" }),
    });
    assert.equal(crossPost.status, 403);
    assert.deepEqual(await crossPost.json(), { error: "cross-origin request refused" });

    const statusRes = await fetch(`${server.url}/api/status`);
    assert.equal(statusRes.status, 200);
    const status = (await statusRes.json()) as StatusBody;
    assert.equal(typeof status.host, "string");
    assert.ok(status.host.length > 0);

    const settingsBody = (await (
      await fetch(`${server.url}/api/settings`)
    ).json()) as SettingsStatus;
    assert.deepEqual(settingsBody.remote, { on: false, origins: [] });
    const rows = (await (await fetch(`${server.url}/api/projects`)).json()) as ProjectRow[];
    assert.deepEqual(rows, [{ project: project.repo, waiting: 0, running: 0, removable: false }]);
  } finally {
    await server.close();
  }
});

test("test_settings_remote_toggles_live_preserves_loopback_and_scopes_requests_by_repo_header", async () => {
  freshHome();
  const root: string = realDir();
  const repoA: string = path.join(root, "repo-a");
  const repoB: string = path.join(root, "Dự án B");
  mkdirSync(repoA, { recursive: true });
  mkdirSync(repoB, { recursive: true });

  const { app, projects, project } = personalApp(root, new EchoBrain(), { repo: repoA });
  const projectB = projects.projectOf("", repoB);
  projectB.trust.grant();
  const server = await startServer(app);
  const loopbackHost: string = new URL(server.url).host;

  try {
    const enableRes = await fetch(`${server.url}/api/settings`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: "/settings remote on https://mobile.example.com/" }),
    });
    assert.equal(enableRes.status, 200);
    const enabled = (await enableRes.json()) as {
      ok: boolean;
      reply: string;
      status: SettingsStatus;
    };
    assert.equal(enabled.ok, true);
    assert.deepEqual(enabled.status.remote, {
      on: true,
      origins: ["https://mobile.example.com"],
    });
    assert.deepEqual(project.settings.remote(), {
      on: true,
      origins: ["https://mobile.example.com"],
    });
    assert.deepEqual(new Settings(path.join(homeDir(), "settings.json")).remote(), {
      on: true,
      origins: ["https://mobile.example.com"],
    });
    assert.match(project.settings.describe(), /remote:.*https:\/\/mobile\.example\.com/);

    const preflight = await rawRequest(server.url, "OPTIONS", "/api/mobile/rpc", {
      host: "my-pc.tailnet.ts.net",
      origin: "https://mobile.example.com",
    });
    assert.equal(preflight.status, 204);
    assert.equal(preflight.headers["access-control-allow-origin"], "https://mobile.example.com");
    assert.equal(preflight.headers["access-control-allow-methods"], "POST, OPTIONS");
    assert.equal(preflight.headers["access-control-allow-headers"], "content-type");
    assert.equal(preflight.headers["access-control-max-age"], "86400");
    assert.equal(preflight.headers.vary, "Origin");

    const remoteGet = await rawRequest(server.url, "GET", "/api/projects", {
      host: "my-pc.tailnet.ts.net",
      origin: "https://mobile.example.com",
    });
    assert.equal(remoteGet.status, 403);
    assert.deepEqual(JSON.parse(remoteGet.body), {
      error: "this server answers only its own address",
    });

    const remotePost = await rawRequest(
      server.url,
      "POST",
      "/api/lobby",
      {
        host: "my-pc.tailnet.ts.net",
        origin: "https://mobile.example.com",
        "content-type": "application/json",
        [PROJECT_HEADER]: encodeURIComponent(repoB),
      },
      JSON.stringify({ text: "ping from phone", chat: "web:mob00001" }),
    );
    assert.equal(remotePost.status, 403);

    const localScoped = await rawRequest(
      server.url,
      "POST",
      "/api/lobby",
      {
        host: loopbackHost,
        "content-type": "application/json",
        [PROJECT_HEADER]: encodeURIComponent(repoB),
      },
      JSON.stringify({ text: "ping from local cli", chat: "web:mob00001" }),
    );
    assert.equal(localScoped.status, 200);
    await projectB.orch.waitIdle();
    assert.equal(projects.shownTo("").repo, project.repo);
    assert.ok(projectB.log.load("web:mob00001").some((msg) => msg.type === "human"));
    assert.deepEqual(project.log.load("web:mob00001"), []);

    const loopbackPost = await rawRequest(
      server.url,
      "POST",
      "/api/lobby",
      {
        host: loopbackHost,
        origin: `http://${loopbackHost}`,
        "content-type": "application/json",
      },
      JSON.stringify({ text: "ping from desktop", chat: "web:desk0001" }),
    );
    assert.equal(loopbackPost.status, 200);
    await project.orch.waitIdle();
    assert.ok(project.log.load("web:desk0001").some((msg) => msg.type === "human"));

    const noOriginForeign = await rawRequest(server.url, "GET", "/api/status", {
      host: "my-pc.tailnet.ts.net",
    });
    assert.equal(noOriginForeign.status, 403);

    for (const method of ["POST", "OPTIONS"] as const) {
      const evil = await rawRequest(
        server.url,
        method,
        "/api/mobile/rpc",
        {
          host: loopbackHost,
          origin: "https://evil.example.com",
          ...(method === "POST" ? { "content-type": "application/json" } : {}),
        },
        method === "POST" ? JSON.stringify({}) : undefined,
      );
      assert.equal(evil.status, 403, method);
      assert.deepEqual(JSON.parse(evil.body), { error: "origin not allowed" }, method);
      assert.equal(evil.headers["access-control-allow-origin"], undefined, method);
    }

    const starRes = await fetch(`${server.url}/api/settings`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: "/settings remote on *" }),
    });
    assert.equal(starRes.status, 200);
    const starMobile = await rawRequest(server.url, "OPTIONS", "/api/mobile/rpc", {
      host: "my-pc.tailnet.ts.net",
      origin: "https://any-dev-origin.example.com",
    });
    assert.equal(starMobile.status, 204);
    assert.equal(
      starMobile.headers["access-control-allow-origin"],
      "https://any-dev-origin.example.com",
    );
    const starLocked = await rawRequest(server.url, "GET", "/api/projects", {
      host: "my-pc.tailnet.ts.net",
      origin: "https://any-dev-origin.example.com",
    });
    assert.equal(starLocked.status, 403);

    const disableRes = await fetch(`${server.url}/api/settings`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: "/settings remote off" }),
    });
    assert.equal(disableRes.status, 200);
    const disabled = (await disableRes.json()) as { ok: boolean; status: SettingsStatus };
    assert.equal(disabled.ok, true);
    assert.equal(disabled.status.remote.on, false);

    const afterHost = await rawRequest(server.url, "OPTIONS", "/api/mobile/rpc", {
      host: "my-pc.tailnet.ts.net",
      origin: "https://mobile.example.com",
    });
    assert.equal(afterHost.status, 403);
    assert.deepEqual(JSON.parse(afterHost.body), {
      error: "this server answers only its own address",
    });

    const afterCross = await rawRequest(
      server.url,
      "POST",
      "/api/lobby",
      {
        host: loopbackHost,
        origin: "https://mobile.example.com",
        "content-type": "application/json",
      },
      JSON.stringify({ text: "after off", chat: "web:off00001" }),
    );
    assert.equal(afterCross.status, 403);
    assert.deepEqual(JSON.parse(afterCross.body), { error: "cross-origin request refused" });
  } finally {
    await server.close();
  }
});

test("test_projects_list_reports_live_running_count_and_invalid_remote_origins_are_refused", async () => {
  {
    freshHome();
    const brain: HoldingBrain = new HoldingBrain("dev");
    const { app, project } = personalApp(realDir(), brain);
    const server = await startServer(app);
    try {
      const res = await fetch(`${server.url}/api/lobby`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ text: "build it", chat: "web:run00001" }),
      });
      assert.equal(res.status, 200);
      await brain.began.promise;

      const active = (await (await fetch(`${server.url}/api/projects`)).json()) as ProjectRow[];
      assert.deepEqual(active, [
        { project: project.repo, waiting: 0, running: 1, removable: false },
      ]);

      brain.release.resolve();
      await project.background.waitIdle();

      const idle = (await (await fetch(`${server.url}/api/projects`)).json()) as ProjectRow[];
      assert.deepEqual(idle, [{ project: project.repo, waiting: 0, running: 0, removable: false }]);
    } finally {
      await server.close();
    }
  }

  {
    freshHome();
    const brain: HoldingBrain = new HoldingBrain("spec");
    const { app, project } = personalApp(realDir(), brain);
    const server = await startServer(app);
    try {
      await project.orch.startFeature("add search", { chat: "web:feat0001" });
      await brain.began.promise;

      const working = (await (await fetch(`${server.url}/api/projects`)).json()) as ProjectRow[];
      assert.deepEqual(working, [
        { project: project.repo, waiting: 0, running: 1, removable: false },
      ]);

      brain.release.resolve();
      await project.orch.waitIdle();

      const waiting = (await (await fetch(`${server.url}/api/projects`)).json()) as ProjectRow[];
      assert.deepEqual(waiting, [
        { project: project.repo, waiting: 1, running: 0, removable: false },
      ]);
    } finally {
      await server.close();
    }
  }

  const originCases: readonly [string, string | null][] = [
    ["", null],
    ["   ", null],
    ["http://192.168.1.5:8765", null],
    ["http://mobile.example.com", null],
    ["http://localhost.evil.com", null],
    ["javascript:alert(1)", null],
    ["ftp://mobile.example.com", null],
    ["https://user:pass@mobile.example.com", null],
    ["not-a-url", null],
    ["https://mobile.example.com/", "https://mobile.example.com"],
    ["https://mobile.example.com:8443/", "https://mobile.example.com:8443"],
    ["  https://Mobile.Example.com/  ", "https://mobile.example.com"],
    ["http://localhost:5173", "http://localhost:5173"],
    ["http://localhost/", "http://localhost"],
    ["http://127.0.0.1:5173/", "http://127.0.0.1:5173"],
    ["http://[::1]:5173/", "http://[::1]:5173"],
    ["*", "*"],
  ];
  for (const [input, expected] of originCases) {
    assert.equal(validRemoteOrigin(input), expected, JSON.stringify(input));
  }

  {
    freshHome();
    const { app, project } = personalApp(realDir(), new EchoBrain());
    const server = await startServer(app);
    try {
      for (const cmd of [
        "/settings remote",
        "/settings remote on",
        "/settings remote on http://192.168.1.5:8765",
        "/settings remote on https://mobile.example.com javascript:alert(1)",
        "/settings remote maybe",
      ]) {
        const res = await fetch(`${server.url}/api/settings`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ command: cmd }),
        });
        assert.equal(res.status, 200, cmd);
        const body = (await res.json()) as { ok: boolean; reply: string; status: SettingsStatus };
        assert.equal(body.ok, false, cmd);
        assert.match(body.reply, /usage: \/settings remote/, cmd);
        assert.deepEqual(body.status.remote, { on: false, origins: [] }, cmd);
        assert.deepEqual(project.settings.remote(), { on: false, origins: [] }, cmd);
      }
    } finally {
      await server.close();
    }
  }

  {
    const file: string = path.join(temporaryFolder(), "settings.json");
    writeFileSync(
      file,
      JSON.stringify({
        roles: {},
        remote: {
          on: true,
          origins: ["http://192.168.1.5:8765", "https://good.example/", "https://good.example", 42],
        },
      }),
    );
    assert.deepEqual(new Settings(file).remote(), {
      on: true,
      origins: ["https://good.example"],
    });
  }

  {
    freshHome();
    const repo: string = realDir();
    const { project } = personalApp(realDir(), new EchoBrain(), { repo });
    await project.commands.run("/settings remote on *", {
      chat: "",
      kit: null,
      admin: true,
      via: "web",
    });
    await project.commands.run("/settings remote off", {
      chat: "",
      kit: null,
      admin: true,
      via: "web",
    });
    assert.deepEqual(project.settings.remote(), { on: false, origins: ["*"] });
    const { app } = compose({
      auth: new FakeAuth(),
      brain: new EchoBrain(),
      users: null,
      personal: { repo, inbox: null, bots: null, git: null, mcp: null },
      access: new LocalAccess(OWNER_KEY),
      remoteOrigins: ["https://cli.example.com"],
    });
    const server = await startServer(app);
    try {
      const allowed = await rawRequest(server.url, "OPTIONS", "/api/mobile/rpc", {
        host: "my-pc.tailnet.ts.net",
        origin: "https://cli.example.com",
      });
      assert.equal(allowed.status, 204);
      assert.equal(allowed.headers["access-control-allow-origin"], "https://cli.example.com");
      const denied = await rawRequest(server.url, "OPTIONS", "/api/mobile/rpc", {
        host: "my-pc.tailnet.ts.net",
        origin: "https://other.example.com",
      });
      assert.equal(denied.status, 403);
      assert.deepEqual(JSON.parse(denied.body), { error: "origin not allowed" });
      const locked = await rawRequest(server.url, "GET", "/api/projects", {
        host: "my-pc.tailnet.ts.net",
        origin: "https://cli.example.com",
      });
      assert.equal(locked.status, 403);
    } finally {
      await server.close();
    }
  }

  {
    freshHome();
    const repo: string = realDir();
    const logged: string[] = [];
    const errorMock = mock.method(console, "error", (...args: unknown[]): void => {
      logged.push(args.join(" "));
    });
    const { app, projects } = compose(
      {
        auth: new FakeAuth(),
        brain: new EchoBrain(),
        users: null,
        personal: { repo, inbox: null, bots: null, git: null, mcp: null },
        access: new LocalAccess(OWNER_KEY),
      },
      {
        remote: () => {
          throw new Error("corrupt settings.json");
        },
      },
    );
    projects.projectOf("", "").trust.grant();
    const server = await startServer(app);
    const loopbackHost: string = new URL(server.url).host;
    try {
      const foreign = await rawRequest(server.url, "OPTIONS", "/api/mobile/rpc", {
        host: "my-pc.tailnet.ts.net",
        origin: "https://mobile.example.com",
      });
      assert.equal(foreign.status, 403);
      assert.deepEqual(JSON.parse(foreign.body), {
        error: "this server answers only its own address",
      });

      const crossPost = await rawRequest(
        server.url,
        "POST",
        "/api/mobile/rpc",
        {
          host: loopbackHost,
          origin: "https://mobile.example.com",
          "content-type": "application/json",
        },
        JSON.stringify({}),
      );
      assert.equal(crossPost.status, 403);
      assert.deepEqual(JSON.parse(crossPost.body), { error: "cross-origin request refused" });

      const loopbackPost = await rawRequest(
        server.url,
        "POST",
        "/api/lobby",
        {
          host: loopbackHost,
          origin: `http://${loopbackHost}`,
          authorization: `Bearer ${OWNER_KEY}`,
          [PROJECT_HEADER]: encodeURIComponent(repo),
          "content-type": "application/json",
        },
        JSON.stringify({ text: "loopback ok", chat: "web:fail0002" }),
      );
      assert.equal(loopbackPost.status, 200);
      await projects.projectOf("", "").background.waitIdle();
      assert.ok(logged.length >= 2);
      assert.ok(logged.some((line) => line.includes("corrupt settings.json")));
    } finally {
      errorMock.mock.restore();
      await server.close();
    }
  }

  {
    freshHome();
    const err: string[] = [];
    const errorMock = mock.method(console, "error", (...args: unknown[]): void => {
      err.push(args.join(" "));
    });
    try {
      const code: number = await main(["--remote", "http://192.168.1.5:8765"]);
      assert.equal(code, 2);
      assert.match(err.join("\n"), /--remote/);
    } finally {
      errorMock.mock.restore();
    }
  }

  for (const badHost of ["", "   "]) {
    freshHome();
    const err: string[] = [];
    const errorMock = mock.method(console, "error", (...args: unknown[]): void => {
      err.push(args.join(" "));
    });
    try {
      const code: number = await main(["--host", badHost]);
      assert.equal(code, 2);
      assert.match(err.join("\n"), /--host: cannot be empty/);
    } finally {
      errorMock.mock.restore();
    }
  }
  assert.equal(formatHost("::1"), "[::1]");
  assert.equal(formatHost("[::1]"), "[::1]");
  assert.equal(formatHost("::"), "[::]");
  assert.equal(formatHost("127.0.0.1"), "127.0.0.1");
});
