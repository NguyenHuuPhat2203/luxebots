import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { home } from "../src/core/home.ts";
import { Users } from "../src/core/users.ts";
import {
  chatsOf,
  companyApp,
  FakeAuth,
  personalApp,
  startServer,
  tmpDir,
} from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";

// biome-ignore lint/suspicious/noExplicitAny: bodies are JSON, read by key
type Json = Record<string, any>;

const SLACK = "https://hooks.slack.com/services/T000/B000/SECRETSECRET";
const AREAS = ["account", "settings", "inbox", "routines", "scorecard", "secrets"];

const post = (url: string, route: string, body: unknown, headers: Record<string, string> = {}) =>
  fetch(url + route, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
const get = async (url: string, route: string) => (await (await fetch(url + route)).json()) as Json;

async function personal() {
  const brain = new FakeBrain();
  const auth = new FakeAuth();
  const { project, app } = personalApp(tmpDir(), brain, { ...chatsOf(brain), auth });
  const server = await startServer(app);
  return { project, auth, server };
}

/** A company server with an admin and a plain user. */
async function company() {
  const users = new Users(path.join(tmpDir(), "users.json"));
  const admin = { authorization: `Bearer ${users.add("alice", true)}` };
  const plain = { authorization: `Bearer ${users.add("bob", false)}` };
  const server = await startServer(companyApp(users).app);
  return { server, admin, plain };
}

test("test_the_areas_have_their_shape_and_a_posted_line_runs_in_its_area_only_for_the_right_caller", async () => {
  {
    // get of each area has its shape
    freshHome();
    const { server, auth } = await personal();
    try {
      const account = await get(server.url, "/api/account");
      assert.deepEqual(Object.keys(account), [
        "logged_in",
        "method",
        "email",
        "rate_limit",
        "claude_code",
        "luxebots",
      ]);
      assert.equal(account.logged_in, true);
      assert.equal(account.method, "subscription");
      auth.holdKey("sk-ant-SECRETKEY");
      const keyed = await get(server.url, "/api/account");
      assert.equal(keyed.method, "api key");
      assert.ok(!JSON.stringify(keyed).includes("SECRETKEY"));

      const s = await get(server.url, "/api/settings");
      assert.deepEqual(Object.keys(s), [
        "roles",
        "readers",
        "efforts",
        "cache",
        "flows",
        "approval",
        "watchdog",
        "cost",
        "daily",
        "spent_today",
        "parallel",
      ]);
      assert.equal(s.flows, true); // the helper turns it on: the real default is off
      assert.equal(s.approval, "yolo");
      assert.equal(s.watchdog, null);
      assert.ok(s.roles.some((r: Json) => r.name === "tech-lead" && !r.subagent));
      assert.ok(s.roles.some((r: Json) => r.name === "review" && r.subagent));
      // `reader` = may use OpenAI or Google (the /settings rule), not "is on one now"
      const may = (name: string) => s.roles.find((r: Json) => r.name === name).reader;
      assert.equal(may("tech-lead"), true);
      assert.equal(may("software-engineer"), false);
      assert.equal(may("review"), false);
      assert.deepEqual(Object.keys(s.roles[0]), ["name", "subagent", "reader", "model", "effort"]);
      assert.ok(s.readers.includes("openai") && s.readers.includes("google/gemini-4-hydrogen"));
      assert.deepEqual(s.efforts, ["low", "medium", "high", "xhigh", "max"]);
      assert.equal(s.cache, null);

      const inbox = await get(server.url, "/api/inbox");
      assert.deepEqual(Object.keys(inbox), [
        "mailboxes",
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
      assert.deepEqual(Object.keys(card), ["stats", "retro"]);
      assert.equal(card.stats, null);
      assert.deepEqual(card.retro, []);
    } finally {
      await server.close();
    }
  }
  {
    // post runs the line and answers with reply and new status
    freshHome();
    const { project, server } = await personal();
    const q = project.channels.subscribe();
    try {
      const r = await post(server.url, "/api/settings", {
        command: "/settings tech-lead sonnet high",
      });
      assert.equal(r.status, 200);
      let body = (await r.json()) as Json;
      assert.ok(body.reply.includes("tech-lead: sonnet / high"));
      const row = body.status.roles.find((x: Json) => x.name === "tech-lead");
      assert.equal(row.model, "sonnet");
      assert.equal(row.effort, "high");
      body = (await (
        await post(server.url, "/api/settings", { command: "/settings cache 1h" })
      ).json()) as Json;
      assert.equal(body.status.cache, "1h");

      // what a feature may cost and how many agents work at once: a number, or back to the default
      for (const [line, key, want] of [
        ["cost $12.5", "cost", 12.5],
        ["cost 0", "cost", 12.5],
        ["cost lots", "cost", 12.5],
        ["cost default", "cost", null],
        ["daily 25", "daily", 25],
        ["daily 0", "daily", 25],
        ["daily off", "daily", null],
        ["parallel 2", "parallel", 2],
        ["parallel 0", "parallel", 2],
        ["parallel 1.5", "parallel", 2],
        ["parallel", "parallel", 2],
        ["parallel default", "parallel", null],
      ] as const) {
        body = (await (
          await post(server.url, "/api/settings", { command: `/settings ${line}` })
        ).json()) as Json;
        assert.equal(body.status[key], want, line);
        const refused = /0$|lots|1\.5$|parallel$/.test(line) && !/12\.5/.test(line);
        assert.equal(body.reply.startsWith("usage: "), refused, line);
      }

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

      body = (await (
        await post(server.url, "/api/scorecard", { command: "/retro" })
      ).json()) as Json;
      assert.ok(body.reply.startsWith("retro:"));

      body = (await (
        await post(server.url, "/api/account", { command: "/login anthropic subscription" })
      ).json()) as Json;
      assert.ok(body.reply.includes("anthropic: using the subscription"));
      assert.equal(body.status.method, "subscription");

      // collected, not posted: nothing reached the chat, nothing in its log
      assert.equal(q.size, 0);
      assert.deepEqual(project.log.load(""), []);
    } finally {
      project.channels.unsubscribe(q);
      await server.close();
    }
  }
  {
    // a line outside the area is a 400 and runs nothing
    freshHome();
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
        ["scorecard", "/retro apply 1"],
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
        project.settings.describe(),
        "no overrides: every role uses the model picked in the composer\n" +
          "approval: yolo: every tool call runs without asking\nflows: feature flow on",
      );
      assert.deepEqual(project.routines?.status(), []);
    } finally {
      await server.close();
    }
  }
  {
    // admin areas are 403 for others and personal areas 404 on a company server
    freshHome();
    const { server, admin, plain } = await company();
    try {
      for (const area of ["account", "settings"]) {
        const route = `/api/${area}`;
        const line = area === "account" ? "/logout" : "/settings";
        assert.equal((await fetch(server.url + route, { headers: plain })).status, 403);
        assert.equal((await post(server.url, route, { command: line }, plain)).status, 403);
        assert.equal((await fetch(server.url + route, { headers: admin })).status, 200);
      }
      assert.equal((await fetch(`${server.url}/api/secrets`, { headers: plain })).status, 403);
      for (const [area, line] of [
        ["inbox", "/inbox keep 3"],
        ["routines", "/routine"],
        ["secrets", "/secret"],
      ]) {
        const route = `/api/${area}`;
        assert.equal((await fetch(server.url + route, { headers: admin })).status, 404);
        assert.equal((await post(server.url, route, { command: line }, admin)).status, 404);
      }
      // scorecard is for everyone
      assert.equal((await fetch(`${server.url}/api/scorecard`, { headers: plain })).status, 200);
      for (const area of AREAS)
        assert.equal((await fetch(`${server.url}/api/${area}`)).status, 401);
    } finally {
      await server.close();
    }
  }
  {
    // a command typed in the chat still posts its reply there
    freshHome();
    const { project, server } = await personal();
    const q = project.channels.subscribe();
    try {
      const r = await post(server.url, "/api/lobby", { text: "/settings", chat: "" });
      assert.equal(r.status, 200);
      const msg = (await q.get()) as Json;
      assert.equal(msg.type, "notify");
      assert.ok(msg.text.includes("no overrides"));
    } finally {
      project.channels.unsubscribe(q);
      await server.close();
    }
  }
});

test("test_no_body_holds_a_key_and_the_secrets_area_lists_sets_and_drops_without_a_value", async () => {
  {
    // no body holds a key or a slack url
    freshHome();
    const { server, auth } = await personal();
    const real = globalThis.fetch;
    // the Slack test message goes here; everything else (this server) goes through
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) =>
      String(input).includes("hooks.slack.com")
        ? new Response("ok")
        : real(input, init)) as typeof fetch;
    try {
      auth.holdKey("sk-ant-SECRETKEY");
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
  }
  {
    // vscode refuses a slack url and runs nothing
    freshHome();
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
  }
  {
    // the secrets area lists every key and token without a value and sets and drops one
    freshHome();
    const { server, auth } = await personal();
    const HEADERS = '{"Authorization": "Bearer HEADERVALUE"}';
    try {
      let body = await get(server.url, "/api/secrets");
      assert.deepEqual(Object.keys(body), ["secrets", "subscription"]);
      assert.equal(body.subscription, true);
      assert.deepEqual(Object.keys(body.secrets[0]), [
        "name",
        "label",
        "set",
        "updated_at",
        "verified_at",
        "where",
        "needs_reset",
      ]);
      const names = body.secrets.map((r: Json) => r.name);
      for (const n of ["anthropic.api_key", "google.api_key", "gitlab.token", "slack.bot_token"]) {
        assert.ok(names.includes(n), n);
      }
      const row = (name: string) => body.secrets.find((r: Json) => r.name === name);
      assert.equal(row("inbox.mcp_headers").set, false);
      assert.equal(row("inbox.mcp_headers").where, null); // the card sets this one
      assert.equal(row("discord.token").where, "/discord token <token>"); // this one has its own flow

      const set = (await (
        await post(server.url, "/api/secrets", {
          command: `/secret set inbox.mcp_headers ${HEADERS}`,
        })
      ).json()) as Json;
      assert.equal(set.reply, "inbox.mcp_headers kept");
      body = set.status;
      assert.equal(row("inbox.mcp_headers").set, true);
      assert.ok(!JSON.stringify(set).includes("HEADERVALUE")); // not in the reply, not in the status

      const bad = (await (
        await post(server.url, "/api/secrets", { command: "/secret set inbox.mcp_headers nope" })
      ).json()) as Json;
      assert.match(bad.reply, /failed: .*JSON object/);
      assert.equal(bad.status.secrets.find((r: Json) => r.name === "inbox.mcp_headers").set, true); // the kept one stays
      assert.match(
        (
          (await (
            await post(server.url, "/api/secrets", { command: "/secret set made.up x" })
          ).json()) as Json
        ).reply,
        /unknown secret made\.up/,
      );

      const dropped = (await (
        await post(server.url, "/api/secrets", { command: "/secret drop inbox.mcp_headers" })
      ).json()) as Json;
      assert.equal(dropped.reply, "inbox.mcp_headers dropped");
      assert.equal(
        dropped.status.secrets.find((r: Json) => r.name === "inbox.mcp_headers").set,
        false,
      );

      // a key set by anyone is "api key" on the account card, and the secrets card says no subscription
      auth.holdKey("sk-ant-SECRETKEY");
      const keyed = await get(server.url, "/api/secrets");
      assert.equal(keyed.subscription, false);
      assert.ok(!JSON.stringify(keyed).includes("SECRETKEY"));
      assert.equal((await post(server.url, "/api/secrets", { command: "/status" })).status, 400); // another area's line
    } finally {
      await server.close();
    }
  }
  {
    // vscode refuses the secret command and runs nothing
    freshHome();
    const { server } = await personal();
    try {
      const r = await post(server.url, "/v1/chat/completions", {
        stream: false,
        messages: [{ role: "user", content: "/secret set inbox.mcp_headers {}" }],
      });
      assert.equal(r.status, 400);
      assert.match(JSON.stringify(await r.json()), /web UI/);
      assert.equal(
        (await get(server.url, "/api/secrets")).secrets.find(
          (x: Json) => x.name === "inbox.mcp_headers",
        ).set,
        false,
      );
    } finally {
      await server.close();
    }
  }
});

test("test_the_page_asks_how_much_the_agents_may_do_once_and_a_company_server_tells_nothing_of_its_machine", async () => {
  freshHome();
  const { project, app } = personalApp(tmpDir(), new FakeBrain());
  rmSync(path.join(home(), "settings.json")); // as at the first start: nobody has picked
  const server = await startServer(app);
  try {
    assert.equal((await get(server.url, "/api/status")).approval, null);
    assert.equal(project.settings.approval(), "exec"); // asked meanwhile, a chat app's too
    const picked = await post(server.url, "/api/settings", { command: "/settings approval yolo" });
    assert.equal(((await picked.json()) as Json).ok, true);
    assert.equal((await get(server.url, "/api/status")).approval, "yolo"); // picked: not asked again
    // a Claude Code that names no models leaves the short names, and says why
    const { models, why } = await get(server.url, "/api/models");
    assert.deepEqual(
      models.map((m: Json) => m.alias),
      ["sonnet", "opus", "haiku"],
    );
    assert.notEqual(why, "");
  } finally {
    await server.close();
  }
  freshHome();
  const own = await company();
  try {
    const as = (route: string) => fetch(own.server.url + route, { headers: own.admin });
    assert.equal((await as("/api/usage")).status, 404);
    assert.equal(((await (await as("/api/status")).json()) as Json).approval, "yolo"); // it never asks
  } finally {
    await own.server.close();
  }
});
