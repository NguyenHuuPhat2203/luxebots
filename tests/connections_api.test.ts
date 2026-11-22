import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brain.ts";
import { buildProject, createApp, Lines } from "../src/ui/server.ts";
import { Users } from "../src/users.ts";
import { FakeAuth, startServer, tmpDir } from "./helpers.ts";

// biome-ignore lint/suspicious/noExplicitAny: bodies are JSON, read by key
type Json = Record<string, any>;

const post = (url: string, route: string, body: unknown) =>
  fetch(url + route, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

async function personal() {
  const dir = tmpDir();
  const repo = path.join(dir, "repo");
  mkdirSync(repo, { recursive: true });
  const home = path.join(dir, "home");
  const brain = new FakeBrain();
  const project = buildProject(repo, brain, home);
  const server = await startServer(createApp(project, new FakeAuth(), brain, home));
  return { project, server };
}

test("test_get_connections_lists_both_apps_without_a_token", async () => {
  const { server } = await personal();
  try {
    const r = await fetch(`${server.url}/api/connections`);
    assert.equal(r.status, 200);
    const got = (await r.json()) as Json;
    assert.deepEqual(Object.keys(got), ["telegram", "discord"]);
    for (const [app, s] of Object.entries<Json>(got)) {
      assert.equal(s.app, app);
      assert.ok(!("token" in s));
    }
  } finally {
    await server.close();
  }
});

test("test_post_runs_a_command_and_answers_with_the_new_status_and_a_live_message", async () => {
  const { project, server } = await personal();
  const q = project.channel.subscribe();
  const real = globalThis.fetch;
  // the Telegram Bot API answers here; everything else (this server) goes through
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) =>
    String(input).includes("api.telegram.org")
      ? Response.json({ ok: true, result: { username: "crewbot" } })
      : real(input, init)) as typeof fetch;
  try {
    let r = await post(server.url, "/api/connections/telegram", { command: "allow 7" });
    assert.equal(r.status, 200);
    let body = (await r.json()) as Json;
    assert.ok(body.reply.length > 0);
    assert.deepEqual(
      body.status.allow.map((p: Json) => p.id),
      ["7"],
    );
    // `changed` pushed one message, live: no row id, nothing in the UI log
    const msg = await q.get();
    assert.deepEqual(msg, { type: "connections", feature_id: "" });
    assert.deepEqual(project.log.load(""), []);

    r = await post(server.url, "/api/connections/telegram", { command: "token 123:abc" });
    body = (await r.json()) as Json;
    assert.equal(body.status.connected, true);
    assert.equal(body.status.name, "crewbot");
    assert.ok(!JSON.stringify(body).includes("123:abc"));

    // never a line in a VS Code / Telegram / Discord transcript
    for (const chat of ["", "telegram:7", "vscode:x"]) {
      assert.equal(
        new Lines(new Set(), chat, true).call({ type: "connections", feature_id: "" }),
        null,
      );
    }
  } finally {
    globalThis.fetch = real;
    project.channel.unsubscribe(q);
    await server.close();
  }
});

test("test_unknown_app_and_a_bad_body_are_refused", async () => {
  const { server } = await personal();
  try {
    assert.equal((await post(server.url, "/api/connections/slack", { command: "on" })).status, 404);
    assert.equal(
      (await post(server.url, "/api/connections/toString", { command: "on" })).status,
      404,
    );
    for (const body of [{}, { command: 5 }, { command: null }]) {
      assert.equal((await post(server.url, "/api/connections/discord", body)).status, 400);
    }
  } finally {
    await server.close();
  }
});

test("test_a_company_server_has_no_connections", async () => {
  const home = path.join(tmpDir(), "home");
  const users = new Users(path.join(home, "users.json"));
  const key = users.add("alice", true);
  const server = await startServer(createApp(null, new FakeAuth(), new FakeBrain(), home, users));
  try {
    const h = { authorization: `Bearer ${key}` };
    assert.equal((await fetch(`${server.url}/api/connections`, { headers: h })).status, 404);
    const r = await fetch(`${server.url}/api/connections/telegram`, {
      method: "POST",
      headers: { ...h, "content-type": "application/json" },
      body: JSON.stringify({ command: "on" }),
    });
    assert.equal(r.status, 404);
    assert.equal((await fetch(`${server.url}/api/connections`)).status, 401); // authed
  } finally {
    await server.close();
  }
});

test("test_vscode_refuses_a_bot_token_and_runs_nothing", async () => {
  const { server } = await personal();
  const real = globalThis.fetch;
  let hit = false;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    if (String(input).startsWith(server.url)) return real(input, init);
    hit = true; // a regressed guard: answer here, never on the network
    return Response.json({ ok: false, description: "stubbed" }, { status: 401 });
  }) as typeof fetch;
  try {
    for (const said of ["/telegram token 123:abc", "/discord  token abc.def"]) {
      const r = await post(server.url, "/v1/chat/completions", {
        stream: false,
        messages: [{ role: "user", content: said }],
      });
      assert.equal(r.status, 400);
      const error = ((await r.json()) as Json).error as string;
      assert.ok(
        error.startsWith("luxebots: bot tokens go in the web UI (Connections), not the editor."),
      );
      assert.ok(error.endsWith("to title the chat: replace it."));
    }
    assert.equal(hit, false);
    const got = (await (await fetch(`${server.url}/api/connections`)).json()) as Json;
    assert.ok(Object.values<Json>(got).every((s) => !s.connected));
    // the other subcommands still run from the editor
    const ok = await post(server.url, "/v1/chat/completions", {
      stream: false,
      messages: [{ role: "user", content: "/telegram" }],
    });
    assert.equal(ok.status, 200);
  } finally {
    globalThis.fetch = real;
    await server.close();
  }
});
