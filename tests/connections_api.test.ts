import assert from "node:assert/strict";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { newBrainResult } from "../src/core/domain.ts";
import { Secrets } from "../src/core/secrets.ts";
import { Users } from "../src/core/users.ts";
import type { WebApi } from "../src/ui/chat_apps/slack_chat.ts";
import { Lines } from "../src/ui/lines.ts";
import { chatsOf, companyApp, personalApp, startServer, tmpDir } from "./support/helpers.ts";
import { SlackProbe } from "./support/probes.ts";

// biome-ignore lint/suspicious/noExplicitAny: bodies are JSON, read by key
type Json = Record<string, any>;

const post = (url: string, route: string, body: unknown) =>
  fetch(url + route, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

async function personal() {
  const brain = new FakeBrain();
  const { project, app } = personalApp(tmpDir(), brain, chatsOf(brain));
  const server = await startServer(app);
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
  const q = project.channels.subscribe();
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
    assert.deepEqual(msg, { type: "connections", channel: "" });
    assert.deepEqual(project.log.load(""), []);

    r = await post(server.url, "/api/connections/telegram", { command: "token 123:abc" });
    body = (await r.json()) as Json;
    assert.equal(body.status.connected, true);
    assert.equal(body.status.name, "crewbot");
    assert.ok(!JSON.stringify(body).includes("123:abc"));

    // never a line in a VS Code / Telegram / Discord transcript
    for (const chat of ["", "telegram:7", "vscode:x"]) {
      assert.equal(
        new Lines(new Set(), chat, true).call({ type: "connections", channel: "" }),
        null,
      );
    }
  } finally {
    project.channels.unsubscribe(q);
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
  const users = new Users(path.join(tmpDir(), "users.json"));
  const key = users.add("alice", true);
  const server = await startServer(companyApp(users).app);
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
    const got = (await (await fetch(`${server.url}/api/connections`)).json()) as Json;
    assert.ok(Object.values<Json>(got).every((s) => !s.connected));
    // the other subcommands still run from the editor
    const ok = await post(server.url, "/v1/chat/completions", {
      stream: false,
      messages: [{ role: "user", content: "/telegram" }],
    });
    assert.equal(ok.status, 200);
  } finally {
    await server.close();
  }
});

test("test_a_company_server_with_slack_restricts_connections_to_admins_and_maps_users_to_their_projects", async () => {
  const dir = tmpDir();
  const users = new Users(path.join(dir, "users.json"));
  const adminKey = users.add("alice", true);
  const userKey = users.add("bob", false);
  const brain = new FakeBrain(
    newBrainResult({
      session_id: "r1",
      text: "",
      structured: {
        department: "it-department",
        model: "sonnet",
        effort: "medium",
        flow: "none",
        feature_id: "",
        approved: false,
        reason: "",
      },
    }),
    newBrainResult({ session_id: "d1", text: "Hello Alice" }),
  );
  const secrets = Secrets.in(dir);
  let slack!: SlackProbe;
  const posted: Json[] = [];
  const fakeWeb: WebApi = {
    async call(method, params = {}) {
      if (method === "auth.test") {
        return { ok: true, user: "corpbot", user_id: "U0BOT", bot_id: "B1", team_id: "T1" };
      }
      if (method === "apps.connections.open") return { ok: true, url: "wss://x" };
      if (method === "bots.info") return { ok: true, bot: { app_id: "A1" } };
      if (method === "users.info") return { ok: true, user: { real_name: String(params.user) } };
      if (method === "chat.postMessage") {
        posted.push(params);
        return { ok: true, ts: `t${posted.length}`, channel: params.channel };
      }
      return { ok: true };
    },
    async download() {
      return new Uint8Array();
    },
    async respond() {},
  };
  const { app, projects } = companyApp(users, brain, undefined, {
    secrets,
    bots: (hub) => {
      slack = new SlackProbe(dir, hub, {
        web: () => fakeWeb,
        socket: () => ({ error: "", run: async () => {} }),
        secrets,
      });
      return [slack];
    },
  });
  const server = await startServer(app);
  try {
    const adminH = { authorization: `Bearer ${adminKey}`, "content-type": "application/json" };
    const userH = { authorization: `Bearer ${userKey}`, "content-type": "application/json" };

    // Non-admin is refused /api/connections (403); admin gets Slack status with `users` map
    assert.equal((await fetch(`${server.url}/api/connections`, { headers: userH })).status, 403);
    assert.equal(
      (
        await fetch(`${server.url}/api/connections/slack`, {
          method: "POST",
          headers: userH,
          body: JSON.stringify({ command: "on" }),
        })
      ).status,
      403,
    );
    const get = await fetch(`${server.url}/api/connections`, { headers: adminH });
    assert.equal(get.status, 200);
    const body = (await get.json()) as Json;
    assert.deepEqual(body.slack.users, {});

    // Admin connects bot and maps U0ALICE -> alice; unknown user refused
    let r = await fetch(`${server.url}/api/connections/slack`, {
      method: "POST",
      headers: adminH,
      body: JSON.stringify({ command: "token xapp-1-a xoxb-1-b" }),
    });
    assert.equal(r.status, 200);
    assert.equal(((await r.json()) as Json).status.connected, true);

    r = await fetch(`${server.url}/api/connections/slack`, {
      method: "POST",
      headers: adminH,
      body: JSON.stringify({ command: "map U0ALICE ghost" }),
    });
    assert.ok(((await r.json()) as Json).reply.includes("no server user ghost"));

    r = await fetch(`${server.url}/api/connections/slack`, {
      method: "POST",
      headers: adminH,
      body: JSON.stringify({ command: "map U0ALICE alice" }),
    });
    const mapped = (await r.json()) as Json;
    assert.deepEqual(mapped.status.users, { U0ALICE: "alice" });

    // Allow U0BOB without mapping: told they are not mapped yet
    await fetch(`${server.url}/api/connections/slack`, {
      method: "POST",
      headers: adminH,
      body: JSON.stringify({ command: "allow U0BOB" }),
    });
    slack.event("events_api", {
      event: { type: "message", channel_type: "im", channel: "D0BOB", user: "U0BOB", text: "hi" },
    });
    await slack.settled();
    assert.ok(posted.some((m) => (m.text as string).includes("not mapped to a server user")));

    // Channel mention on a company server is refused
    slack.event("events_api", {
      event: {
        type: "app_mention",
        channel: "C0TEAM",
        user: "U0ALICE",
        ts: "1.1",
        text: "<@U0BOT> hi",
      },
    });
    await slack.settled();
    assert.ok(posted.some((m) => (m.text as string).includes("not available on a company server")));

    // Mapped user U0ALICE chats into alice's own project, with NO_TOOLS (readonly)
    const aliceProject = projects.for("alice", "/work/alice-app");
    projects.use(aliceProject);
    slack.event("events_api", {
      event: {
        type: "message",
        channel_type: "im",
        channel: "D0ALICE",
        user: "U0ALICE",
        text: "hello from slack",
      },
    });
    await slack.settled();
    await slack.peek("slack:D0ALICE")?.turn?.promise;
    await slack.flushAll();
    assert.ok(aliceProject.log.load("slack:D0ALICE").some((m) => m.type === "human"));
    assert.equal(projects.for("bob", "/work/bob-app").log.load("slack:D0ALICE").length, 0);
    // Developer turn received NO_TOOLS (no disk/shell tools) on company server
    const diskTools = new Set(["Read", "Edit", "Write", "Bash", "Glob", "Grep"]);
    assert.ok(brain.requests.length >= 2);
    assert.ok(brain.requests.every((req) => req.tools.every((t) => !diskTools.has(t))));

    // Personal-only subcommands (`owner`, `reports`) are refused on a company server
    r = await fetch(`${server.url}/api/connections/slack`, {
      method: "POST",
      headers: adminH,
      body: JSON.stringify({ command: "owner U0ALICE" }),
    });
    assert.ok(((await r.json()) as Json).reply.startsWith("usage:"));

    // Non-admin project does not receive `{ type: "connections" }` SSE broadcasts
    const bobProject = projects.for("bob", "/work/bob-app");
    const bobQueue = bobProject.channels.subscribe();
    await fetch(`${server.url}/api/connections/slack`, {
      method: "POST",
      headers: adminH,
      body: JSON.stringify({ command: "allow U0BOB" }),
    });
    assert.equal(bobQueue.size, 0);
    bobProject.channels.unsubscribe(bobQueue);

    // Removing the server user revokes Slack access and stops project output to their DM immediately
    users.remove("alice");
    const before = posted.length;
    await aliceProject.channels.notify("slack:D0ALICE", "secret output after revocation");
    await slack.flushAll();
    assert.equal(posted.length, before); // nothing leaked to Slack after revocation

    slack.event("events_api", {
      event: {
        type: "message",
        channel_type: "im",
        channel: "D0ALICE",
        user: "U0ALICE",
        text: "still there?",
      },
    });
    await slack.settled();
    assert.ok(
      posted.slice(before).some((m) => (m.text as string).includes("not mapped to a server user")),
    );
  } finally {
    await server.close();
  }
});
