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
  type Trace,
} from "../src/core/domain.ts";
import { home } from "../src/core/home.ts";
import { Settings, validRemoteOrigin } from "../src/core/settings.ts";
import type { ProjectRow, SettingsStatus, StatusBody } from "../src/core/wire.ts";
import { abortable } from "../src/std/aio.ts";
import { REPO_HEADER } from "../src/ui/http.ts";
import { FakeAuth, personalApp, startServer, tmpDir } from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";

const ROUTE = {
  department: "it-department",
  model: "sonnet",
  effort: "medium",
  flow: "none",
  feature_id: "",
  approved: false,
  reason: "",
};

const SPEC = {
  title: "Mobile spec",
  user_stories: ["story"],
  acceptance_criteria: [{ text: "ac1", verify: "read" }],
  questions: [],
};

const realDir = (): string => realpathSync.native(tmpDir());

/** Send an HTTP request directly via `node:http` so arbitrary `Host` and `Origin` headers can be tested. */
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
        let text = "";
        res.setEncoding("utf-8").on("data", (chunk) => (text += chunk));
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

/** A FakeBrain that answers every router call with IT and every developer call with plain text. */
class EchoBrain extends FakeBrain {
  override async run(request: BrainRequest): Promise<BrainResult> {
    this.requests.push(request);
    if (!request.claude_code) {
      return newBrainResult({ session_id: "s-route", text: "", structured: ROUTE });
    }
    return newBrainResult({ session_id: "s-dev", text: "done" });
  }
}

/** A FakeBrain that holds one developer or BA turn open until released so live `running` counts can be asserted. */
class HoldingBrain extends FakeBrain {
  began = Promise.withResolvers<void>();
  release = Promise.withResolvers<void>();
  private readonly mode: "dev" | "spec";

  constructor(mode: "dev" | "spec") {
    super();
    this.mode = mode;
  }

  override async run(
    request: BrainRequest,
    _trace?: Trace,
    signal?: AbortSignal,
  ): Promise<BrainResult> {
    this.requests.push(request);
    if (!request.claude_code && this.mode === "dev") {
      return newBrainResult({ session_id: "s-route", text: "", structured: ROUTE });
    }
    if (this.mode === "spec" && request.output_schema) {
      this.began.resolve();
      await abortable(this.release.promise, signal);
      return newBrainResult({ session_id: "s-ba", text: "", structured: SPEC, cost_usd: 0.05 });
    }
    if (this.mode === "dev") {
      this.began.resolve();
      await abortable(this.release.promise, signal);
      return newBrainResult({ session_id: "s-dev", text: "finished" });
    }
    return newBrainResult({ session_id: "s-route", text: "", structured: ROUTE });
  }
}

test("test_personal_install_with_remote_off_keeps_own_host_only_and_same_origin", async () => {
  freshHome();
  const { app, project } = personalApp(realDir(), new EchoBrain());
  const server = await startServer(app);
  try {
    // foreign Host header is refused by OwnHostOnly when remote is off
    const foreignHost = await rawRequest(server.url, "GET", "/api/projects", {
      host: "my-pc.tailnet.ts.net",
    });
    assert.equal(foreignHost.status, 403);
    assert.deepEqual(JSON.parse(foreignHost.body), {
      error: "this server answers only its own address",
    });

    // cross-origin write is refused by SameOrigin when remote is off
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

    // GET /api/status returns a non-empty hostname string
    const statusRes = await fetch(`${server.url}/api/status`);
    assert.equal(statusRes.status, 200);
    const status = (await statusRes.json()) as StatusBody;
    assert.equal(typeof status.host, "string");
    assert.ok(status.host.length > 0);

    // GET /api/settings reports remote off by default, and GET /api/projects reports running: 0
    const settingsBody = (await (
      await fetch(`${server.url}/api/settings`)
    ).json()) as SettingsStatus;
    assert.deepEqual(settingsBody.remote, { on: false, origins: [] });
    const rows = (await (await fetch(`${server.url}/api/projects`)).json()) as ProjectRow[];
    assert.deepEqual(rows, [{ repo: project.repo, waiting: 0, running: 0 }]);
  } finally {
    await server.close();
  }
});

test("test_settings_remote_toggles_live_preserves_loopback_and_scopes_requests_by_repo_header", async () => {
  freshHome();
  const root = realDir();
  const repoA = path.join(root, "repo-a");
  const repoB = path.join(root, "Dự án B");
  mkdirSync(repoA, { recursive: true });
  mkdirSync(repoB, { recursive: true });

  const { app, projects, project } = personalApp(root, new EchoBrain(), { repo: repoA });
  const projectB = projects.for("", repoB);
  projectB.trust.set(true);
  const server = await startServer(app);
  const loopbackHost = new URL(server.url).host;

  try {
    // enable remote live via POST /api/settings without restarting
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
    assert.deepEqual(new Settings(path.join(home(), "settings.json")).remote(), {
      on: true,
      origins: ["https://mobile.example.com"],
    });
    assert.match(project.settings.describe(), /remote:.*https:\/\/mobile\.example\.com/);

    // CORS preflight for allowed origin returns 204 ONLY on the 3 remote mobile paths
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

    // Original routes (/api/projects, /api/lobby, /api/status) remain strictly LocalOnly even when remote is on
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
        [REPO_HEADER]: encodeURIComponent(repoB),
      },
      JSON.stringify({ text: "ping from phone", chat: "web:mob00001" }),
    );
    assert.equal(remotePost.status, 403);

    // Loopback POST /api/lobby with encoded x-luxebots-repo targets repoB without flipping desktop active project
    const localScoped = await rawRequest(
      server.url,
      "POST",
      "/api/lobby",
      {
        host: loopbackHost,
        "content-type": "application/json",
        [REPO_HEADER]: encodeURIComponent(repoB),
      },
      JSON.stringify({ text: "ping from local cli", chat: "web:mob00001" }),
    );
    assert.equal(localScoped.status, 200);
    await projectB.orch.waitIdle();
    assert.equal(projects.current("").repo, project.repo);
    assert.ok(projectB.log.load("web:mob00001").some((m) => m.type === "human"));
    assert.deepEqual(project.log.load("web:mob00001"), []);

    // same-origin loopback POST /api/lobby (Electron desktop window) still succeeds while remote is on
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
    assert.ok(project.log.load("web:desk0001").some((m) => m.type === "human"));

    // requests without an Origin header to original routes still require loopback Host
    const noOriginForeign = await rawRequest(server.url, "GET", "/api/status", {
      host: "my-pc.tailnet.ts.net",
    });
    assert.equal(noOriginForeign.status, 403);

    // unlisted cross-origin POST and OPTIONS on remote mobile paths are refused with 403 origin not allowed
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

    // explicit "*" wildcard allows any browser origin on /api/mobile/* while /api/projects stays LocalOnly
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

    // turning remote off immediately restores strict LocalOnly on /api/mobile/* too without restarting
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
  // live running count for a lobby developer turn
  {
    freshHome();
    const brain = new HoldingBrain("dev");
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
      assert.deepEqual(active, [{ repo: project.repo, waiting: 0, running: 1 }]);

      brain.release.resolve();
      await project.background.waitIdle();

      const idle = (await (await fetch(`${server.url}/api/projects`)).json()) as ProjectRow[];
      assert.deepEqual(idle, [{ repo: project.repo, waiting: 0, running: 0 }]);
    } finally {
      await server.close();
    }
  }

  // live running count for an active feature while drafting, then 0 once waiting at spec_gate
  {
    freshHome();
    const brain = new HoldingBrain("spec");
    const { app, project } = personalApp(realDir(), brain);
    const server = await startServer(app);
    try {
      await project.orch.startFeature("add search", { chat: "web:feat0001" });
      await brain.began.promise;

      const working = (await (await fetch(`${server.url}/api/projects`)).json()) as ProjectRow[];
      assert.deepEqual(working, [{ repo: project.repo, waiting: 0, running: 1 }]);

      brain.release.resolve();
      await project.orch.waitIdle();

      const waiting = (await (await fetch(`${server.url}/api/projects`)).json()) as ProjectRow[];
      assert.deepEqual(waiting, [{ repo: project.repo, waiting: 1, running: 0 }]);
    } finally {
      await server.close();
    }
  }

  // validRemoteOrigin table: rejects unsafe/malformed origins, normalizes allowed ones
  const ORIGIN_CASES: readonly [string, string | null][] = [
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
  for (const [input, expected] of ORIGIN_CASES) {
    assert.equal(validRemoteOrigin(input), expected, JSON.stringify(input));
  }

  // /settings remote refuses missing or invalid origins and leaves settings unchanged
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
        assert.match(body.reply, /^usage: \/settings remote/, cmd);
        assert.deepEqual(body.status.remote, { on: false, origins: [] }, cmd);
        assert.deepEqual(project.settings.remote(), { on: false, origins: [] }, cmd);
      }
    } finally {
      await server.close();
    }
  }

  // hand-edited settings.json drops invalid origins and normalizes valid ones
  {
    const file = path.join(tmpDir(), "settings.json");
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

  // CLI --remote enables only its origins when settings.json was turned off via /settings remote off (never resurrects disabled "*")
  {
    freshHome();
    const repo = realDir();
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
      remoteOrigins: ["https://cli.example.com"],
    });
    const server = await startServer(app);
    try {
      const ok = await rawRequest(server.url, "OPTIONS", "/api/mobile/rpc", {
        host: "my-pc.tailnet.ts.net",
        origin: "https://cli.example.com",
      });
      assert.equal(ok.status, 204);
      assert.equal(ok.headers["access-control-allow-origin"], "https://cli.example.com");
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

  // a throwing RemotePolicy logs and fails closed to OwnHostOnly + SameOrigin without crashing
  {
    freshHome();
    const repo = realDir();
    const logged: string[] = [];
    const errorMock = mock.method(
      console,
      "error",
      (...a: unknown[]) => void logged.push(a.join(" ")),
    );
    const { app, projects } = compose(
      {
        auth: new FakeAuth(),
        brain: new EchoBrain(),
        users: null,
        personal: { repo, inbox: null, bots: null, git: null, mcp: null },
      },
      {
        remote: () => {
          throw new Error("corrupt settings.json");
        },
      },
    );
    projects.for("", "").trust.set(true);
    const server = await startServer(app);
    const loopbackHost = new URL(server.url).host;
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
          "content-type": "application/json",
        },
        JSON.stringify({ text: "loopback ok", chat: "web:fail0002" }),
      );
      assert.equal(loopbackPost.status, 200);
      await projects.for("", "").background.waitIdle();
      assert.ok(logged.length >= 2);
      assert.ok(logged.some((line) => line.includes("corrupt settings.json")));
    } finally {
      errorMock.mock.restore();
      await server.close();
    }
  }

  // CLI --remote refuses an invalid origin with exit code 2
  {
    freshHome();
    const err: string[] = [];
    const errorMock = mock.method(
      console,
      "error",
      (...a: unknown[]) => void err.push(a.join(" ")),
    );
    try {
      const code = await main(["--remote", "http://192.168.1.5:8765"]);
      assert.equal(code, 2);
      assert.match(err.join("\n"), /--remote/);
    } finally {
      errorMock.mock.restore();
    }
  }

  // CLI --host rejects empty/whitespace values with exit code 2 and formatHost brackets IPv6
  for (const badHost of ["", "   "]) {
    freshHome();
    const err: string[] = [];
    const errorMock = mock.method(
      console,
      "error",
      (...a: unknown[]) => void err.push(a.join(" ")),
    );
    try {
      const code = await main(["--host", badHost]);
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
