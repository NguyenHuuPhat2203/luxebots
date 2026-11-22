import assert from "node:assert/strict";
import { mkdirSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { KEY_ENV } from "../src/auth.ts";
import { FakeBrain } from "../src/brain.ts";
import { buildProject } from "../src/ui/project.ts";
import { createApp } from "../src/ui/server.ts";
import { Users } from "../src/users.ts";
import { chatsFor, FakeAuth, startServer, tmpDir } from "./helpers.ts";

// biome-ignore lint/suspicious/noExplicitAny: bodies are JSON, read by key
type Json = Record<string, any>;

const SLACK = "https://hooks.slack.com/services/T000/B000/SECRETSECRET";
const AREAS = ["account", "settings", "inbox", "routines", "scorecard"];

const post = (url: string, route: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(url + route, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
const get = async (url: string, route: string) => (await (await fetch(url + route)).json()) as Json;

async function personal() {
  const dir = tmpDir();
  const repo = path.join(dir, "repo");
  mkdirSync(repo, { recursive: true });
  const home = path.join(dir, "home");
  const brain = new FakeBrain();
  const project = buildProject(repo, brain, home);
  const auth = new FakeAuth();
  const server = await startServer(
    createApp(project, auth, brain, home, null, chatsFor(home, brain)),
  );
  return { project, auth, server };
}

/** A company server with an admin and a plain user. */
async function company() {
  const home = path.join(tmpDir(), "home");
  const users = new Users(path.join(home, "users.json"));
  const admin = { authorization: `Bearer ${users.add("alice", true)}` };
  const plain = { authorization: `Bearer ${users.add("bob", false)}` };
  const server = await startServer(createApp(null, new FakeAuth(), new FakeBrain(), home, users));
  return { server, admin, plain };
}

test("test_get_of_each_area_has_its_shape", async () => {
  const { server, auth } = await personal();
  try {
    const account = await get(server.url, "/api/account");
    assert.deepEqual(Object.keys(account), ["logged_in", "method", "email", "rate_limit"]);
    assert.equal(account.logged_in, true);
    assert.equal(account.method, "subscription");
    auth.env[KEY_ENV] = "sk-ant-SECRETKEY";
    const keyed = await get(server.url, "/api/account");
    assert.equal(keyed.method, "api key");
    assert.ok(!JSON.stringify(keyed).includes("SECRETKEY"));

    const s = await get(server.url, "/api/settings");
    assert.deepEqual(Object.keys(s), ["roles", "models", "efforts", "cache"]);
    assert.ok(s.roles.some((r: Json) => r.name === "tech-lead" && !r.subagent));
    assert.ok(s.roles.some((r: Json) => r.name === "review" && r.subagent));
    // `codex` = may use Codex (the /settings rule), not "is on Codex now"
    const may = (name: string) => s.roles.find((r: Json) => r.name === name).codex;
    assert.equal(may("tech-lead"), true);
    assert.equal(may("software-engineer"), false);
    assert.equal(may("review"), false);
    assert.deepEqual(Object.keys(s.roles[0]), ["name", "subagent", "codex", "model", "effort"]);
    assert.deepEqual(s.efforts, ["low", "medium", "high"]);
    assert.equal(s.cache, null);

    const inbox = await get(server.url, "/api/inbox");
    assert.deepEqual(Object.keys(inbox), [
      "source",
      "owner",
      "on",
      "digest_at",
      "interval_s",
      "keep_days",
      "skip",
      "slack",
      "cost_usd",
    ]);
    assert.deepEqual(await get(server.url, "/api/routines"), []);
    const card = await get(server.url, "/api/scorecard");
    assert.deepEqual(Object.keys(card), ["stats", "steer"]);
    assert.equal(card.stats, null);
    assert.deepEqual(card.steer, []);
  } finally {
    await server.close();
  }
});

test("test_post_runs_the_line_and_answers_with_reply_and_new_status", async () => {
  const { project, server } = await personal();
  const q = project.channel.subscribe();
  try {
    const r = await post(server.url, "/api/settings", {
      command: "/settings tech-lead sonnet high",
    });
    assert.equal(r.status, 200);
    let body = (await r.json()) as Json;
    assert.ok(body.reply.includes("tech-lead: claude-sonnet-5-5 / high"));
    const row = body.status.roles.find((x: Json) => x.name === "tech-lead");
    assert.equal(row.model, "claude-sonnet-5-5");
    assert.equal(row.effort, "high");
    body = (await (
      await post(server.url, "/api/settings", { command: "/settings cache 1h" })
    ).json()) as Json;
    assert.equal(body.status.cache, "1h");

    body = (await (
      await post(server.url, "/api/inbox", { command: "/inbox keep 7" })
    ).json()) as Json;
    assert.ok(body.reply.includes("7 days"));
    assert.equal(body.status.keep_days, 7);

    body = (await (
      await post(server.url, "/api/routines", { command: "/routine add daily 09:00 look" })
    ).json()) as Json;
    assert.ok(body.reply.includes("added"));
    assert.equal(body.status.length, 1);
    assert.equal(body.status[0].prompt, "look");
    const id = body.status[0].id;
    body = (await (
      await post(server.url, "/api/routines", { command: `/routine pause ${id}` })
    ).json()) as Json;
    assert.equal(body.status[0].paused, true);

    body = (await (await post(server.url, "/api/scorecard", { command: "/steer" })).json()) as Json;
    assert.ok(body.reply.startsWith("steer:"));

    body = (await (
      await post(server.url, "/api/account", { command: "/login subscription" })
    ).json()) as Json;
    assert.ok(body.reply.includes("using the subscription"));
    assert.equal(body.status.method, "subscription");

    // collected, not posted: nothing reached the chat, nothing in its log
    assert.equal(q.size, 0);
    assert.deepEqual(project.log.load(""), []);
  } finally {
    project.channel.unsubscribe(q);
    await server.close();
  }
});

test("test_a_line_outside_the_area_is_a_400_and_runs_nothing", async () => {
  const { project, server } = await personal();
  try {
    const refused: [string, string][] = [
      ["account", "/settings tech-lead sonnet"],
      ["account", "/status"],
      ["settings", "/login subscription"],
      ["settings", "settings"],
      ["inbox", "/routine"],
      ["inbox", "/inbox"], // a bare /inbox is a fetch
      ["routines", "/inbox keep 3"],
      ["scorecard", "/steer apply 1"],
      ["scorecard", "/stats"],
      ["scorecard", "/routine"],
    ];
    for (const [area, command] of refused) {
      const r = await post(server.url, `/api/${area}`, { command });
      assert.equal(r.status, 400, `${area}: ${command}`);
    }
    assert.equal((await post(server.url, "/api/settings", { command: 7 })).status, 400);
    assert.equal((await post(server.url, "/api/settings", {})).status, 400);
    assert.deepEqual(
      project.orch.settings.describe(),
      "no overrides: every role uses the model picked in the composer",
    );
    assert.deepEqual(project.routines?.status(), []);
  } finally {
    await server.close();
  }
});

test("test_admin_areas_are_403_for_others_and_personal_areas_404_on_a_company_server", async () => {
  const { server, admin, plain } = await company();
  try {
    for (const area of ["account", "settings"]) {
      const route = `/api/${area}`;
      const line = area === "account" ? "/logout" : "/settings";
      assert.equal((await fetch(server.url + route, { headers: plain })).status, 403);
      assert.equal((await post(server.url, route, { command: line }, plain)).status, 403);
      assert.equal((await fetch(server.url + route, { headers: admin })).status, 200);
    }
    for (const [area, line] of [
      ["inbox", "/inbox keep 3"],
      ["routines", "/routine"],
    ]) {
      const route = `/api/${area}`;
      assert.equal((await fetch(server.url + route, { headers: admin })).status, 404);
      assert.equal((await post(server.url, route, { command: line }, admin)).status, 404);
    }
    // scorecard is for everyone
    assert.equal((await fetch(`${server.url}/api/scorecard`, { headers: plain })).status, 200);
    for (const area of AREAS) assert.equal((await fetch(`${server.url}/api/${area}`)).status, 401);
  } finally {
    await server.close();
  }
});

test("test_no_body_holds_a_key_or_a_slack_url", async () => {
  const { server, auth } = await personal();
  const real = globalThis.fetch;
  // the Slack test message goes here; everything else (this server) goes through
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) =>
    String(input).includes("hooks.slack.com")
      ? new Response("ok")
      : real(input, init)) as typeof fetch;
  try {
    auth.env[KEY_ENV] = "sk-ant-SECRETKEY";
    const added = (await (
      await post(server.url, "/api/routines", { command: "/routine report daily 09:00" })
    ).json()) as Json;
    const id = added.status[0].id;
    const seen = [
      await (await post(server.url, "/api/inbox", { command: `/inbox slack ${SLACK}` })).text(),
      await (
        await post(server.url, "/api/routines", { command: `/routine slack ${id} ${SLACK}` })
      ).text(),
      JSON.stringify(await get(server.url, "/api/inbox")),
      JSON.stringify(await get(server.url, "/api/routines")),
      JSON.stringify(await get(server.url, "/api/account")),
      JSON.stringify(await get(server.url, "/api/settings")),
      JSON.stringify(await get(server.url, "/api/scorecard")),
    ];
    assert.equal((await get(server.url, "/api/inbox")).slack, true);
    assert.equal((await get(server.url, "/api/routines"))[0].slack, true);
    for (const body of seen) {
      assert.ok(!body.includes("SECRET"), body);
      assert.ok(!body.includes("hooks.slack.com"), body);
    }
  } finally {
    globalThis.fetch = real;
    await server.close();
  }
});

test("test_vscode_refuses_a_slack_url_and_runs_nothing", async () => {
  const { project, server } = await personal();
  const real = globalThis.fetch;
  let hit = false;
  globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
    if (String(input).startsWith(server.url)) return real(input, init);
    hit = true; // a regressed guard: answer here, never on the network
    return new Response("ok");
  }) as typeof fetch;
  try {
    const id = (project.routines?.status()[0] ?? { id: "abcd" }).id;
    for (const said of [
      `/inbox slack ${SLACK}`,
      `/routine slack ${id} ${SLACK}`,
      `use ${SLACK} please`,
    ]) {
      const r = await post(server.url, "/v1/chat/completions", {
        stream: false,
        messages: [{ role: "user", content: said }],
      });
      assert.equal(r.status, 400);
      const error = ((await r.json()) as Json).error as string;
      assert.ok(
        error.startsWith(
          "luxebots: Slack webhook URLs go in the web UI (Settings), not the editor.",
        ),
      );
      assert.ok(error.includes("Copilot may already have sent it to GitHub"));
      assert.ok(!error.includes("SECRET"));
    }
    assert.equal(hit, false);
    assert.equal((await get(server.url, "/api/inbox")).slack, false);
    // every secret guard says what to do about the title leak
    for (const said of ["/login api sk-ant-x", "/telegram token 1:a"]) {
      const r = await post(server.url, "/v1/chat/completions", {
        stream: false,
        messages: [{ role: "user", content: said }],
      });
      assert.equal(r.status, 400);
      assert.ok((((await r.json()) as Json).error as string).endsWith("replace it."));
    }
  } finally {
    globalThis.fetch = real;
    await server.close();
  }
});

test("test_a_command_typed_in_the_chat_still_posts_its_reply_there", async () => {
  const { project, server } = await personal();
  const q = project.channel.subscribe();
  try {
    const r = await post(server.url, "/api/lobby", { text: "/settings", chat: "" });
    assert.equal(r.status, 200);
    const msg = (await q.get()) as Json;
    assert.equal(msg.type, "notify");
    assert.ok(msg.text.includes("no overrides"));
  } finally {
    project.channel.unsubscribe(q);
    await server.close();
  }
});
