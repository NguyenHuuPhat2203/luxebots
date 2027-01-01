import assert from "node:assert/strict";
import { mkdirSync, realpathSync, writeFileSync } from "node:fs";
import { type IncomingHttpHeaders, request } from "node:http";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { type BrainRequest, type BrainResult, newBrainResult } from "../src/core/domain.ts";
import { home } from "../src/core/home.ts";
import { McpConfig } from "../src/core/mcp.ts";
import { MobileDevices } from "../src/core/mobile.ts";
import { Secrets } from "../src/core/secrets.ts";
import type {
  AreaReply,
  ChannelMsg,
  E2eEnvelope,
  E2eRpcRequest,
  E2eRpcResponse,
  E2eStreamFrame,
  MobileStatus,
  PairingFinishReply,
  PairingPayload,
  PairingStartBody,
  ProjectRow,
  SettingsStatus,
  StatusBody,
} from "../src/core/wire.ts";
import {
  b64uDecode,
  b64uEncode,
  CLOCK_SKEW_MS,
  deriveDeviceKeyBytes,
  generateEcdhKeyPair,
  importAesKey,
  openEnvelope,
  openStreamFrame,
  ReplayError,
  sasCode,
  sealEnvelope,
} from "../src/std/e2e.ts";
import { personalApp, startServer, tmpDir } from "./support/helpers.ts";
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

const realDir = (): string => realpathSync.native(tmpDir());

/** Send a raw HTTP request via `node:http` so arbitrary `Host`, `Origin`, and proxy headers work. */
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

class EchoBrain extends FakeBrain {
  override async run(request: BrainRequest): Promise<BrainResult> {
    this.requests.push(request);
    if (!request.claude_code) {
      return newBrainResult({ session_id: "s-route", text: "", structured: ROUTE });
    }
    return newBrainResult({ session_id: "s-dev", text: "done" });
  }
}

interface PairedClient {
  deviceId: string;
  key: Awaited<ReturnType<typeof importAesKey>>;
  sas: string;
  nextSeq: number;
  rpc(
    req: E2eRpcRequest,
    opts?: { seq?: number; ts?: number; mutate?: (env: E2eEnvelope) => E2eEnvelope },
  ): Promise<{ httpStatus: number; inner?: E2eRpcResponse; rawBody: string }>;
}

async function pairPhone(
  serverUrl: string,
  mobileOrigin: string,
  pcUrl: string,
  deviceName = "iPhone Test",
): Promise<PairedClient> {
  const urlCmd = await fetch(`${serverUrl}/api/mobile`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ command: `/mobile url ${pcUrl}` }),
  });
  assert.equal(urlCmd.status, 200);
  const urlReply = (await urlCmd.json()) as AreaReply<MobileStatus>;
  assert.equal(urlReply.ok, true);
  assert.equal(urlReply.status.public_url, pcUrl);

  const startRes = await fetch(`${serverUrl}/api/mobile/pair/start`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({}),
  });
  assert.equal(startRes.status, 200);
  const started = (await startRes.json()) as PairingStartBody;
  assert.ok(started.qr_svg.startsWith("<svg "));
  assert.ok(started.pair_url.startsWith(`${mobileOrigin}/#pair=`));

  const encoded = started.pair_url.slice(`${mobileOrigin}/#pair=`.length);
  const payload = JSON.parse(new TextDecoder().decode(b64uDecode(encoded))) as PairingPayload;
  assert.equal(payload.v, 1);
  assert.equal(payload.url, pcUrl);

  const phone = await generateEcdhKeyPair();
  const phonePubB64 = b64uEncode(phone.publicRaw);
  const finishRes = await rawRequest(
    serverUrl,
    "POST",
    "/api/mobile/pair/finish",
    {
      host: new URL(pcUrl).host,
      origin: mobileOrigin,
      "x-forwarded-for": "100.64.0.9",
      "x-forwarded-host": new URL(pcUrl).host,
      "content-type": "application/json",
    },
    JSON.stringify({
      v: 1,
      token: payload.token,
      pub: phonePubB64,
      device_name: deviceName,
    }),
  );
  assert.equal(finishRes.status, 200, finishRes.body);
  assert.equal(finishRes.headers["access-control-allow-origin"], mobileOrigin);
  const finished = JSON.parse(finishRes.body) as PairingFinishReply;

  const rawKey = await deriveDeviceKeyBytes(
    phone.privateKey,
    b64uDecode(payload.pub),
    b64uDecode(payload.token),
    finished.device_id,
  );
  const key = await importAesKey(rawKey, false);
  const expectedSas = await sasCode(payload.token, payload.pub, phonePubB64, finished.device_id);
  assert.equal(finished.sas, expectedSas);

  const confirm = await openEnvelope<{ ok: boolean; host: string; device_id: string }>(
    key,
    "s2c:confirm",
    finished.confirm,
  );
  assert.equal(confirm.ok, true);
  assert.equal(confirm.device_id, finished.device_id);

  const client: PairedClient = {
    deviceId: finished.device_id,
    key,
    sas: expectedSas,
    nextSeq: 1,
    async rpc(rpcReq, opts = {}) {
      const seq = opts.seq ?? client.nextSeq++;
      const ts = opts.ts ?? Date.now();
      let env = await sealEnvelope(
        key,
        { device_id: finished.device_id, dir: "c2s:rpc", seq, ts },
        rpcReq,
      );
      if (opts.mutate) env = opts.mutate(env);
      const res = await rawRequest(
        serverUrl,
        "POST",
        "/api/mobile/rpc",
        {
          host: new URL(pcUrl).host,
          origin: mobileOrigin,
          "x-forwarded-for": "100.64.0.9",
          "content-type": "application/json",
        },
        JSON.stringify(env),
      );
      if (res.status !== 200) {
        return { httpStatus: res.status, rawBody: res.body };
      }
      const replyEnv = JSON.parse(res.body) as E2eEnvelope;
      const inner = await openEnvelope<E2eRpcResponse>(key, "s2c:rpc", replyEnv);
      return { httpStatus: res.status, inner, rawBody: res.body };
    },
  };
  return client;
}

test("test_strict_local_lockdown_blocks_proxied_and_remote_access_to_all_original_routes", async () => {
  freshHome();
  const { app } = personalApp(realDir(), new EchoBrain());
  const server = await startServer(app);
  const loopbackHost = new URL(server.url).host;

  try {
    // Enable remote access live for https://mobile.example.com
    const enable = await fetch(`${server.url}/api/settings`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: "/settings remote on https://mobile.example.com" }),
    });
    assert.equal(enable.status, 200);
    assert.equal(((await enable.json()) as { ok: boolean }).ok, true);

    const lockedPaths: readonly [string, string][] = [
      ["GET", "/"],
      ["GET", "/api/status"],
      ["GET", "/api/projects"],
      ["GET", "/api/secrets"],
      ["POST", "/api/lobby"],
      ["GET", "/api/mobile"],
      ["POST", "/api/mobile/pair/start"],
    ];

    // Even with Host rewritten to 127.0.0.1:<port>, X-Forwarded-For or X-Forwarded-Host -> 403
    const proxyHeaders: readonly Record<string, string>[] = [
      { "x-forwarded-for": "100.64.0.5" },
      { "x-forwarded-host": "pc.tailnet.ts.net" },
    ];
    for (const [method, reqPath] of lockedPaths) {
      const body = method === "POST" ? JSON.stringify({ text: "hi" }) : undefined;
      for (const proxyHeader of proxyHeaders) {
        const headers: Record<string, string> = {
          host: loopbackHost,
          origin: "https://mobile.example.com",
          ...proxyHeader,
        };
        if (body) headers["content-type"] = "application/json";
        const res = await rawRequest(server.url, method, reqPath, headers, body);
        assert.equal(res.status, 403, `${method} ${reqPath} with ${Object.keys(proxyHeader)[0]}`);
        assert.deepEqual(JSON.parse(res.body), { error: "this route is local only" });
      }

      // Foreign Host without proxy headers -> 403 OwnHostOnly
      const foreign = await rawRequest(
        server.url,
        method,
        reqPath,
        {
          host: "pc.tailnet.ts.net",
          origin: "https://mobile.example.com",
          ...(body ? { "content-type": "application/json" } : {}),
        },
        body,
      );
      assert.equal(foreign.status, 403, `foreign host ${method} ${reqPath}`);
      assert.deepEqual(JSON.parse(foreign.body), {
        error: "this server answers only its own address",
      });
    }

    // Non-proxied Electron desktop loopback requests succeed 200
    for (const [method, reqPath, body] of [
      ["GET", "/api/status", undefined],
      ["GET", "/api/projects", undefined],
      ["GET", "/api/mobile", undefined],
      ["POST", "/api/lobby", JSON.stringify({ text: "/help", chat: "web:desk0001" })],
    ] as const) {
      const res = await rawRequest(
        server.url,
        method,
        reqPath,
        {
          host: loopbackHost,
          origin: `http://${loopbackHost}`,
          ...(body ? { "content-type": "application/json" } : {}),
        },
        body,
      );
      assert.equal(res.status, 200, `desktop loopback ${method} ${reqPath}`);
    }

    // OPTIONS preflight returns 204 ONLY on the 3 remote mobile paths for allowed origin
    for (const remotePath of ["/api/mobile/pair/finish", "/api/mobile/rpc", "/api/mobile/stream"]) {
      const okPre = await rawRequest(server.url, "OPTIONS", remotePath, {
        host: "pc.tailnet.ts.net",
        origin: "https://mobile.example.com",
        "x-forwarded-for": "100.64.0.5",
      });
      assert.equal(okPre.status, 204, remotePath);
      assert.equal(okPre.headers["access-control-allow-origin"], "https://mobile.example.com");
      assert.equal(okPre.headers["access-control-allow-methods"], "POST, OPTIONS");
      assert.equal(okPre.headers["access-control-allow-headers"], "content-type");
      assert.equal(okPre.headers.vary, "Origin");

      const evilPre = await rawRequest(server.url, "OPTIONS", remotePath, {
        host: "pc.tailnet.ts.net",
        origin: "https://evil.example.com",
      });
      assert.equal(evilPre.status, 403, `evil origin ${remotePath}`);
      assert.deepEqual(JSON.parse(evilPre.body), { error: "origin not allowed" });
    }

    // OPTIONS on /api/projects is rejected with 403 even for allowed mobile origin
    const lockedPre = await rawRequest(server.url, "OPTIONS", "/api/projects", {
      host: "pc.tailnet.ts.net",
      origin: "https://mobile.example.com",
    });
    assert.equal(lockedPre.status, 403);
  } finally {
    await server.close();
  }
});

test("test_full_e2e_pairing_rpc_allowlist_known_repo_and_mobile_slash_commands", async () => {
  freshHome();
  const root = realDir();
  const repoA = path.join(root, "repo-a");
  const repoB = path.join(root, "Dự án B");
  const unknownRepo = path.join(root, "unregistered-secret-dir");
  mkdirSync(repoA, { recursive: true });
  mkdirSync(repoB, { recursive: true });
  mkdirSync(unknownRepo, { recursive: true });

  const secrets = Secrets.in(home());
  const mcp = new McpConfig(path.join(root, "mcp.json"), secrets);
  const {
    app,
    projects,
    project: projectA,
  } = personalApp(root, new EchoBrain(), {
    repo: repoA,
    mcp,
    secrets,
  });
  const projectB = projects.for("", repoB);
  projectB.trust.set(true);
  const server = await startServer(app);
  let pairedPhone: PairedClient | null = null;

  try {
    // pair/start requires remote.on, public_url, and concrete non-* origin
    const beforeRemote = await fetch(`${server.url}/api/mobile/pair/start`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(beforeRemote.status, 400);

    await fetch(`${server.url}/api/settings`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: "/settings remote on https://mobile.example.com" }),
    });

    const beforeUrl = await fetch(`${server.url}/api/mobile/pair/start`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(beforeUrl.status, 400);

    const phone = await pairPhone(
      server.url,
      "https://mobile.example.com",
      "https://pc.tailnet.ts.net",
      "Pixel 9",
    );
    pairedPhone = phone;

    // Local GET /api/mobile shows paired device with SAS and never leaks key; /mobile rename updates it
    const mobileStatus = (await (await fetch(`${server.url}/api/mobile`)).json()) as MobileStatus;
    assert.equal(mobileStatus.devices.length, 1);
    assert.equal(mobileStatus.devices[0].id, phone.deviceId);
    assert.equal(mobileStatus.devices[0].sas, phone.sas);
    assert.equal(mobileStatus.devices[0].name, "Pixel 9");

    const renameRes = await fetch(`${server.url}/api/mobile`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: `/mobile rename ${phone.deviceId} Work Phone` }),
    });
    assert.equal(renameRes.status, 200);
    const renamed = (await renameRes.json()) as AreaReply<MobileStatus>;
    assert.equal(renamed.ok, true);
    assert.equal(renamed.status.devices[0].name, "Work Phone");

    // Encrypted RPCs: GET /api/projects, GET /api/status, GET /api/settings (out-of-order seqs!)
    const [rProjects, rStatus, rSettings] = await Promise.all([
      phone.rpc({ method: "GET", path: "/api/projects" }, { seq: 3 }),
      phone.rpc({ method: "GET", path: "/api/status" }, { seq: 1 }),
      phone.rpc({ method: "GET", path: "/api/settings" }, { seq: 2 }),
    ]);
    phone.nextSeq = 4;

    assert.equal(rProjects.httpStatus, 200);
    assert.equal(rProjects.inner?.status, 200);
    const rows = rProjects.inner?.body as ProjectRow[];
    assert.deepEqual(rows.map((r) => r.repo).sort(), [projectA.repo, projectB.repo].sort());

    assert.equal(rStatus.httpStatus, 200);
    assert.ok(rStatus.inner !== undefined);
    assert.equal((rStatus.inner.body as StatusBody).repo, projectA.repo);

    assert.equal(rSettings.httpStatus, 200);
    assert.ok(rSettings.inner !== undefined);
    assert.equal((rSettings.inner.body as SettingsStatus).remote.on, true);

    // Replay of already-used seq -> 409; stale timestamp -> 409; tampered ciphertext -> 401
    const replayed = await phone.rpc({ method: "GET", path: "/api/status" }, { seq: 2 });
    assert.equal(replayed.httpStatus, 409);

    const stale = await phone.rpc(
      { method: "GET", path: "/api/status" },
      { seq: 50, ts: Date.now() - CLOCK_SKEW_MS - 10_000 },
    );
    assert.equal(stale.httpStatus, 409);

    const tampered = await phone.rpc(
      { method: "GET", path: "/api/status" },
      {
        seq: 51,
        mutate: (env) => ({ ...env, ct: `${env.ct.slice(0, -2)}AA` }),
      },
    );
    assert.equal(tampered.httpStatus, 401);

    // Encrypted POST /api/lobby targeting known repoB without flipping projects.current("")
    const lobbyB = await phone.rpc({
      method: "POST",
      path: "/api/lobby",
      repo: repoB,
      body: { text: "hello from encrypted phone", chat: "web:e2e00001" },
    });
    assert.equal(lobbyB.httpStatus, 200);
    assert.equal(lobbyB.inner?.status, 200);
    await projectB.orch.waitIdle();
    assert.equal(projects.current("").repo, projectA.repo);
    assert.ok(projectB.log.load("web:e2e00001").some((m) => m.type === "human"));
    assert.deepEqual(projectA.log.load("web:e2e00001"), []);

    // Binary QA screenshot GET /api/features/<id>/shots/<name> round-trips exact PNG bytes via body_b64
    const pngBytes = Buffer.from([
      0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x00, 0x00, 0x0d, 0x49, 0x48, 0x44,
      0x52, 0xff, 0x00, 0xab, 0xcd,
    ]);
    assert.ok(projectA.orch.shots !== null);
    const shotDir = path.join(projectA.orch.shots, "deadbeef");
    mkdirSync(shotDir, { recursive: true });
    writeFileSync(path.join(shotDir, "home-page.png"), pngBytes);

    const shotRes = await phone.rpc({
      method: "GET",
      path: "/api/features/deadbeef/shots/home-page.png",
      repo: repoA,
    });
    assert.equal(shotRes.httpStatus, 200);
    assert.equal(shotRes.inner?.status, 200);
    assert.equal(shotRes.inner?.content_type, "image/png");
    assert.equal(typeof shotRes.inner?.body_b64, "string");
    assert.deepEqual(Buffer.from(shotRes.inner?.body_b64 ?? "", "base64"), pngBytes);

    // Allowlist enforcement: blocked routes return encrypted 403
    const blockedRpcs: E2eRpcRequest[] = [
      { method: "GET", path: "/api/secrets" },
      { method: "POST", path: "/api/settings", body: { command: "/settings approval yolo" } },
      { method: "POST", path: "/api/project", body: { repo: repoB } },
      { method: "GET", path: "/api/export?chat=web:e2e00001&format=md&raw=1" },
      { method: "GET", path: "/api/account" },
      { method: "GET", path: "/api/mcp" },
      { method: "GET", path: "/api/mobile" },
    ];
    for (const req of blockedRpcs) {
      const res = await phone.rpc(req);
      assert.equal(res.httpStatus, 200, `${req.method} ${req.path} outer 200`);
      assert.equal(res.inner?.status, 403, `${req.method} ${req.path} inner 403`);
      assert.deepEqual(res.inner?.body, { error: "route not allowed for mobile" });
    }

    // Known-project boundary: unknown repo dir gets encrypted 403 and is NEVER added to projects.known("")
    const unknownRes = await phone.rpc({
      method: "GET",
      path: "/api/chats",
      repo: unknownRepo,
    });
    assert.equal(unknownRes.httpStatus, 200);
    assert.equal(unknownRes.inner?.status, 403);
    assert.deepEqual(unknownRes.inner?.body, {
      error: "unknown project: add it on the computer first",
    });
    assert.ok(!projects.known("").includes(unknownRepo));

    // Mobile slash-command allowlist: dangerous commands refused without mutating state
    projectA.trust.set(false);
    const approvalBefore = projectA.settings.approval();
    const refusedCmds = [
      "/mcp add evil echo hi",
      "/settings approval yolo",
      "/export md --raw",
      "/secret list",
      "/trust on",
      "/mobile",
    ];
    for (const cmd of refusedCmds) {
      const res = await phone.rpc({
        method: "POST",
        path: "/api/lobby",
        repo: repoA,
        body: { text: cmd, chat: "web:cmdblock" },
      });
      assert.equal(res.httpStatus, 200, cmd);
      assert.equal(res.inner?.status, 200, cmd);
    }
    assert.equal(mcp.status().servers.length, 0);
    assert.equal(projectA.settings.approval(), approvalBefore);
    assert.equal(projectA.trust.on, false);
    const blockedNotes = projectA.log
      .load("web:cmdblock")
      .filter((m) => m.type === "notify")
      .map((m) => m.text);
    assert.equal(blockedNotes.length, refusedCmds.length);
    for (const note of blockedNotes) {
      assert.match(note, /is not allowed from mobile$/);
    }

    // Allowed mobile slash commands (/help, /new) succeed
    for (const allowedCmd of ["/help", "/new"]) {
      const res = await phone.rpc({
        method: "POST",
        path: "/api/lobby",
        repo: repoA,
        body: { text: allowedCmd, chat: "web:cmdok" },
      });
      assert.equal(res.httpStatus, 200, allowedCmd);
      assert.equal(res.inner?.status, 200, allowedCmd);
    }
    const okNotes = projectA.log
      .load("web:cmdok")
      .filter((m) => m.type === "notify")
      .map((m) => m.text);
    assert.equal(okNotes.length, 2);
    assert.match(okNotes[0], /^commands:/);
    assert.match(okNotes[1], /^fresh session/);

    // Wildcard "*" remote origin requires explicit concrete mobile_origin for pair/start
    await fetch(`${server.url}/api/settings`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: "/settings remote on *" }),
    });
    const starNoOrigin = await fetch(`${server.url}/api/mobile/pair/start`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({}),
    });
    assert.equal(starNoOrigin.status, 400);
    const starWithOrigin = await fetch(`${server.url}/api/mobile/pair/start`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ mobile_origin: "https://mobile.example.com" }),
    });
    assert.equal(starWithOrigin.status, 200);
  } finally {
    await server.close();
  }

  // App.stop() flushed replay_floor to mobile.json so restarting rejects old seqs
  assert.ok(pairedPhone !== null);
  const restarted = new MobileDevices({
    file: path.join(home(), "mobile.json"),
    secrets,
  });
  assert.equal(restarted.status().devices.length, 1);
  assert.ok(restarted.status().devices[0].last_seen_at !== null);
  const staleAfterRestart = await sealEnvelope(
    pairedPhone.key,
    { device_id: pairedPhone.deviceId, dir: "c2s:rpc", seq: 1, ts: Date.now() },
    { method: "GET", path: "/api/status" },
  );
  await assert.rejects(restarted.openDeviceEnvelope("c2s:rpc", staleAfterRestart), ReplayError);
});

test("test_encrypted_stream_delivers_channel_msgs_and_revoke_kills_stream_immediately", async () => {
  freshHome();
  const root = realDir();
  const repoA = path.join(root, "repo-a");
  const unknownRepo = path.join(root, "not-registered");
  mkdirSync(repoA, { recursive: true });
  mkdirSync(unknownRepo, { recursive: true });

  const { app, project: projectA } = personalApp(root, new EchoBrain(), { repo: repoA });
  const server = await startServer(app);

  try {
    await fetch(`${server.url}/api/settings`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: "/settings remote on https://mobile.example.com" }),
    });
    const phone = await pairPhone(
      server.url,
      "https://mobile.example.com",
      "https://pc.tailnet.ts.net",
      "iPhone Stream",
    );

    // Unknown repo on POST /api/mobile/stream is rejected with 403
    const badStreamEnv = await sealEnvelope(
      phone.key,
      { device_id: phone.deviceId, dir: "c2s:stream", seq: phone.nextSeq++, ts: Date.now() },
      { repo: unknownRepo, stream_id: "0123456789abcdef" },
    );
    const badStreamRes = await rawRequest(
      server.url,
      "POST",
      "/api/mobile/stream",
      {
        host: "pc.tailnet.ts.net",
        origin: "https://mobile.example.com",
        "x-forwarded-for": "100.64.0.9",
        "content-type": "application/json",
      },
      JSON.stringify(badStreamEnv),
    );
    assert.equal(badStreamRes.status, 403);

    // Open encrypted stream for known repoA
    const streamId = "abcdef0123456789";
    const openEnv = await sealEnvelope(
      phone.key,
      { device_id: phone.deviceId, dir: "c2s:stream", seq: phone.nextSeq++, ts: Date.now() },
      { repo: repoA, stream_id: streamId },
    );

    const { port } = new URL(server.url);
    const opened = Promise.withResolvers<{
      status: number;
      nextData: () => Promise<string>;
      ended: Promise<void>;
    }>();

    const streamReq = request(
      {
        host: "127.0.0.1",
        port: Number(port),
        method: "POST",
        path: "/api/mobile/stream",
        headers: {
          host: "pc.tailnet.ts.net",
          origin: "https://mobile.example.com",
          "x-forwarded-for": "100.64.0.9",
          "content-type": "application/json",
        },
      },
      (res) => {
        let buf = "";
        const lines: string[] = [];
        const waiters: ((line: string) => void)[] = [];
        const ended = Promise.withResolvers<void>();

        res.setEncoding("utf-8");
        res.on("data", (chunk: string) => {
          buf += chunk;
          for (;;) {
            const idx = buf.indexOf("\r\n\r\n");
            if (idx < 0) break;
            const block = buf.slice(0, idx);
            buf = buf.slice(idx + 4);
            if (block.startsWith("data: ")) {
              const payload = block.slice(6);
              const w = waiters.shift();
              if (w) w(payload);
              else lines.push(payload);
            }
          }
        });
        res.on("end", () => ended.resolve());
        res.on("close", () => ended.resolve());

        opened.resolve({
          status: res.statusCode ?? 0,
          nextData: () => {
            const existing = lines.shift();
            if (existing !== undefined) return Promise.resolve(existing);
            return new Promise<string>((resolve) => waiters.push(resolve));
          },
          ended: ended.promise,
        });
      },
    );
    streamReq.end(JSON.stringify(openEnv));

    const stream = await opened.promise;
    assert.equal(stream.status, 200);

    // Push a Vietnamese ChannelMsg and assert encrypted E2eStreamFrame seq=1 decrypts verbatim
    const text = "Xin chào từ máy tính — triển khai xong!";
    projectA.channels.push({ type: "notify", channel: "web:s1", text });

    const frameJson = await stream.nextData();
    const frame = JSON.parse(frameJson) as E2eStreamFrame;
    assert.equal(frame.v, 1);
    assert.equal(frame.seq, 1);
    const decrypted = await openStreamFrame<ChannelMsg>(
      phone.key,
      { device_id: phone.deviceId, stream_id: streamId, expected_seq: 1 },
      frame,
    );
    assert.equal(decrypted.type, "notify");
    assert.equal(decrypted.channel, "web:s1");
    assert.equal(decrypted.text, text);

    // Revoke device locally: open SSE stream MUST close immediately
    const revokeRes = await fetch(`${server.url}/api/mobile/devices/${phone.deviceId}`, {
      method: "DELETE",
    });
    assert.equal(revokeRes.status, 200);
    const revokeBody = (await revokeRes.json()) as { ok: boolean; status: MobileStatus };
    assert.equal(revokeBody.ok, true);
    assert.equal(revokeBody.status.devices.length, 0);

    // Stream terminates cleanly right away (timeout guard ensures it doesn't hang)
    const closedInTime = await Promise.race([
      stream.ended.then(() => true),
      new Promise<boolean>((resolve) => setTimeout(() => resolve(false), 2000)),
    ]);
    assert.equal(closedInTime, true, "live SSE stream must close immediately on revoke");

    // Next RPC from revoked device returns 401
    const afterRevoke = await phone.rpc({ method: "GET", path: "/api/status" });
    assert.equal(afterRevoke.httpStatus, 401);
  } finally {
    await server.close();
  }
});
