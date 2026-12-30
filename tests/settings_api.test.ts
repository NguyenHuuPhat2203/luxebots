import assert from "node:assert/strict";
import { rmSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { homeDir } from "../src/core/home.ts";
import { Users } from "../src/core/users.ts";
import type {
  AccountStatus,
  AreaReply,
  InboxStatus,
  ModelChoice,
  ModelsBody,
  RoleSetting,
  RoutineStatus,
  ScorecardBody,
  SecretRow,
  SecretsStatus,
  SettingsStatus,
  StatusBody,
} from "../src/core/wire.ts";
import {
  companyApp,
  FakeAuth,
  offlineChatParts,
  type PersonalApp,
  personalApp,
  startServer,
  temporaryFolder,
} from "./support/helpers.ts";
import { freshHome } from "./support/lobby_kit.ts";

const SLACK = "https://hooks.slack.com/services/T000/B000/SECRETSECRET";
const AREAS = ["account", "settings", "inbox", "routines", "scorecard", "secrets"];

type Refusal = { error: string };
type Running = {
  project: PersonalApp["project"];
  auth: FakeAuth;
  server: Awaited<ReturnType<typeof startServer>>;
};
type Company = {
  server: Running["server"];
  admin: Record<string, string>;
  plain: Record<string, string>;
};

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
const bodyOf = async <Body>(response: Response): Promise<Body> => (await response.json()) as Body;
const get = async <Body>(url: string, route: string): Promise<Body> =>
  bodyOf<Body>(await fetch(url + route));
const run = async <Status>(
  url: string,
  route: string,
  command: string,
): Promise<AreaReply<Status>> => bodyOf<AreaReply<Status>>(await post(url, route, { command }));

async function personal(): Promise<Running> {
  const brain = new FakeBrain();
  const auth = new FakeAuth();
  const { project, app } = personalApp(temporaryFolder(), brain, {
    ...offlineChatParts(brain),
    auth,
  });
  const server = await startServer(app);
  return { project, auth, server };
}

async function company(): Promise<Company> {
  const users = new Users(path.join(temporaryFolder(), "users.json"));
  const admin = { authorization: `Bearer ${users.add("alice", { admin: true })}` };
  const plain = { authorization: `Bearer ${users.add("bob", { admin: false })}` };
  const server = await startServer(companyApp(users).app);
  return { server, admin, plain };
}

test("test_the_areas_have_their_shape_and_a_posted_line_runs_in_its_area_only_for_the_right_caller", async () => {
  {
    freshHome();
    const { server, auth } = await personal();
    try {
      const account = await get<AccountStatus>(server.url, "/api/account");
      assert.deepEqual(
        Object.keys(account),
        ["loggedIn", "method", "email", "rateLimit", "claudeCode", "luxebots"],
        "get of each area has its shape",
      );
      assert.equal(account.loggedIn, true);
      assert.equal(account.method, "subscription");
      auth.holdKey("sk-ant-SECRETKEY");
      const keyed = await get<AccountStatus>(server.url, "/api/account");
      assert.equal(keyed.method, "api key");
      assert.ok(!JSON.stringify(keyed).includes("SECRETKEY"));

      const settings = await get<SettingsStatus>(server.url, "/api/settings");
      assert.deepEqual(Object.keys(settings), [
        "roles",
        "readers",
        "efforts",
        "cache",
        "flows",
        "approval",
        "watchdog",
        "cost",
        "daily",
        "spentToday",
        "parallel",
      ]);
      assert.equal(settings.flows, true, "the helper turns it on: the real default is off");
      assert.equal(settings.approval, "yolo");
      assert.equal(settings.watchdog, null);
      assert.ok(settings.roles.some((role) => role.name === "tech-lead" && !role.subagent));
      assert.ok(settings.roles.some((role) => role.name === "review" && role.subagent));
      const may = (name: string): boolean | undefined =>
        settings.roles.find((role: RoleSetting) => role.name === name)?.reader;
      assert.equal(
        may("tech-lead"),
        true,
        '`reader` = may use OpenAI or Google (the /settings rule), not "is on one now"',
      );
      assert.equal(may("software-engineer"), false);
      assert.equal(may("review"), false);
      assert.deepEqual(Object.keys(settings.roles[0]), [
        "name",
        "subagent",
        "reader",
        "model",
        "effort",
      ]);
      assert.ok(
        settings.readers.includes("openai") &&
          settings.readers.includes("google/gemini-4-hydrogen"),
      );
      assert.deepEqual(settings.efforts, ["low", "medium", "high", "xhigh", "max"]);
      assert.equal(settings.cache, null);

      const inbox = await get<InboxStatus>(server.url, "/api/inbox");
      assert.deepEqual(Object.keys(inbox), [
        "mailboxes",
        "on",
        "digestAt",
        "intervalS",
        "keepDays",
        "skip",
        "slack",
        "costUsd",
      ]);
      assert.deepEqual(await get(server.url, "/api/routines"), []);
      const card = await get<ScorecardBody>(server.url, "/api/scorecard");
      assert.deepEqual(Object.keys(card), ["stats", "retro"]);
      assert.equal(card.stats, null);
      assert.deepEqual(card.retro, []);
    } finally {
      await server.close();
    }
  }
  {
    freshHome();
    const { project, server } = await personal();
    const feed = project.channels.subscribe();
    try {
      const response = await post(server.url, "/api/settings", {
        command: "/settings tech-lead sonnet high",
      });
      assert.equal(
        response.status,
        200,
        "post runs the line and answers with reply and new status",
      );
      const tuned = await bodyOf<AreaReply<SettingsStatus>>(response);
      assert.ok(tuned.reply.includes("tech-lead: sonnet / high"));
      const row = tuned.status.roles.find((role) => role.name === "tech-lead");
      assert.equal(row?.model, "sonnet");
      assert.equal(row?.effort, "high");
      const cached = await run<SettingsStatus>(server.url, "/api/settings", "/settings cache 1h");
      assert.equal(cached.status.cache, "1h");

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
        const body = await run<SettingsStatus>(server.url, "/api/settings", `/settings ${line}`);
        assert.equal(body.status[key], want, line);
        const refused = /0$|lots|1\.5$|parallel$/.test(line) && !/12\.5/.test(line);
        assert.equal(body.reply.startsWith("usage: "), refused, line);
      }

      const kept = await run<InboxStatus>(server.url, "/api/inbox", "/inbox keep 7");
      assert.ok(kept.reply.includes("7 days"));
      assert.equal(kept.status.keepDays, 7);

      const added = await run<RoutineStatus[]>(
        server.url,
        "/api/routines",
        "/routine add daily 09:00 look",
      );
      assert.ok(added.reply.includes("added"));
      assert.equal(added.status.length, 1);
      assert.equal(added.status[0].prompt, "look");
      const id = added.status[0].id;
      const paused = await run<RoutineStatus[]>(
        server.url,
        "/api/routines",
        `/routine pause ${id}`,
      );
      assert.equal(paused.status[0].paused, true);

      const retro = await run<ScorecardBody>(server.url, "/api/scorecard", "/retro");
      assert.ok(retro.reply.startsWith("retro:"));

      const login = await run<AccountStatus>(
        server.url,
        "/api/account",
        "/login anthropic subscription",
      );
      assert.ok(login.reply.includes("anthropic: using the subscription"));
      assert.equal(login.status.method, "subscription");

      assert.equal(
        feed.size,
        0,
        "collected, not posted: nothing reached the chat, nothing in its log",
      );
      assert.deepEqual(project.log.load(""), []);
    } finally {
      project.channels.unsubscribe(feed);
      await server.close();
    }
  }
  {
    freshHome();
    const { project, server } = await personal();
    try {
      const refused: [string, string][] = [
        ["account", "/settings tech-lead sonnet"],
        ["account", "/status"],
        ["settings", "/login subscription"],
        ["settings", "settings"],
        ["inbox", "/routine"],
        ["inbox", "/inbox"],
        ["routines", "/inbox keep 3"],
        ["scorecard", "/retro apply 1"],
        ["scorecard", "/stats"],
        ["scorecard", "/routine"],
      ];
      for (const [area, command] of refused) {
        const response = await post(server.url, `/api/${area}`, { command });
        assert.equal(response.status, 400, `${area}: ${command}`);
      }
      assert.equal((await post(server.url, "/api/settings", { command: 7 })).status, 400);
      assert.equal((await post(server.url, "/api/settings", {})).status, 400);
      assert.deepEqual(
        project.settings.describe(),
        "no overrides: every role uses the model picked in the composer\n" +
          "approval: yolo: every tool call runs without asking\nflows: feature flow on",
      );
      assert.deepEqual(
        project.routines?.status(),
        [],
        "a line outside its area runs nothing, a bare /inbox included, since it is a fetch",
      );
    } finally {
      await server.close();
    }
  }
  {
    freshHome();
    const { server, admin, plain } = await company();
    try {
      for (const area of ["account", "settings"]) {
        const route = `/api/${area}`;
        const line = area === "account" ? "/logout" : "/settings";
        assert.equal(
          (await fetch(server.url + route, { headers: plain })).status,
          403,
          "admin areas are 403 for others and personal areas 404 on a company server",
        );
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
      assert.equal(
        (await fetch(`${server.url}/api/scorecard`, { headers: plain })).status,
        200,
        "scorecard is for everyone",
      );
      for (const area of AREAS)
        assert.equal((await fetch(`${server.url}/api/${area}`)).status, 401);
    } finally {
      await server.close();
    }
  }
  {
    freshHome();
    const { project, server } = await personal();
    const feed = project.channels.subscribe();
    try {
      const response = await post(server.url, "/api/lobby", { text: "/settings", chat: "" });
      assert.equal(response.status, 200, "a command typed in the chat still posts its reply there");
      const message = await feed.get();
      assert.ok(message.type === "notify");
      assert.ok(message.text.includes("no overrides"));
    } finally {
      project.channels.unsubscribe(feed);
      await server.close();
    }
  }
});

test("test_no_body_holds_a_key_and_the_secrets_area_lists_sets_and_drops_without_a_value", async () => {
  {
    freshHome();
    const { server, auth } = await personal();
    const realFetch = globalThis.fetch;
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) =>
      String(input).includes("hooks.slack.com")
        ? new Response("ok")
        : realFetch(input, init)) as typeof fetch;
    try {
      auth.holdKey("sk-ant-SECRETKEY");
      const added = await run<RoutineStatus[]>(
        server.url,
        "/api/routines",
        "/routine report daily 09:00",
      );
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
      assert.equal(
        (await get<InboxStatus>(server.url, "/api/inbox")).slack,
        true,
        "no body holds a key or a slack url",
      );
      assert.equal((await get<RoutineStatus[]>(server.url, "/api/routines"))[0].slack, true);
      for (const body of seen) {
        assert.ok(!body.includes("SECRET"), body);
        assert.ok(!body.includes("hooks.slack.com"), body);
      }
    } finally {
      globalThis.fetch = realFetch;
      await server.close();
    }
  }
  {
    freshHome();
    const { project, server } = await personal();
    const realFetch = globalThis.fetch;
    let reachedNetwork = false;
    globalThis.fetch = (async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      if (String(input).startsWith(server.url)) return realFetch(input, init);
      reachedNetwork = true;
      return new Response("ok");
    }) as typeof fetch;
    try {
      const id = (project.routines?.status()[0] ?? { id: "abcd" }).id;
      for (const said of [
        `/inbox slack ${SLACK}`,
        `/routine slack ${id} ${SLACK}`,
        `use ${SLACK} please`,
      ]) {
        const response = await post(server.url, "/v1/chat/completions", {
          stream: false,
          messages: [{ role: "user", content: said }],
        });
        assert.equal(response.status, 400, "vscode refuses a slack url and runs nothing");
        const { error } = await bodyOf<Refusal>(response);
        assert.ok(
          error.startsWith(
            "luxebots: Slack webhook URLs go in the web UI (Settings), not the editor.",
          ),
        );
        assert.ok(error.includes("Copilot may already have sent it to GitHub"));
        assert.ok(!error.includes("SECRET"));
      }
      assert.equal(
        reachedNetwork,
        false,
        "a regressed guard is answered by the stub, never by the network",
      );
      assert.equal((await get<InboxStatus>(server.url, "/api/inbox")).slack, false);
      for (const said of ["/login api sk-ant-x", "/telegram token 1:a"]) {
        const response = await post(server.url, "/v1/chat/completions", {
          stream: false,
          messages: [{ role: "user", content: said }],
        });
        assert.equal(
          response.status,
          400,
          "every secret guard says what to do about the title leak",
        );
        assert.ok((await bodyOf<Refusal>(response)).error.endsWith("replace it."));
      }
    } finally {
      globalThis.fetch = realFetch;
      await server.close();
    }
  }
  {
    freshHome();
    const { server, auth } = await personal();
    const HEADERS = '{"Authorization": "Bearer HEADERVALUE"}';
    try {
      let body = await get<SecretsStatus>(server.url, "/api/secrets");
      assert.deepEqual(
        Object.keys(body),
        ["secrets", "subscription"],
        "the secrets area lists every key and token without a value and sets and drops one",
      );
      assert.equal(body.subscription, true);
      assert.deepEqual(Object.keys(body.secrets[0]), [
        "name",
        "label",
        "set",
        "updatedAt",
        "verifiedAt",
        "where",
        "needsReset",
      ]);
      const names = body.secrets.map((secret) => secret.name);
      for (const secretName of [
        "anthropic.api_key",
        "google.api_key",
        "gitlab.token",
        "slack.bot_token",
      ]) {
        assert.ok(names.includes(secretName), secretName);
      }
      const row = (name: string): SecretRow | undefined =>
        body.secrets.find((secret) => secret.name === name);
      assert.equal(row("inbox.mcp_headers")?.set, false);
      assert.equal(row("inbox.mcp_headers")?.where, null, "the card sets this one");
      assert.equal(
        row("discord.token")?.where,
        "/discord token <token>",
        "this one has its own flow",
      );

      const set = await run<SecretsStatus>(
        server.url,
        "/api/secrets",
        `/secret set inbox.mcp_headers ${HEADERS}`,
      );
      assert.equal(set.reply, "inbox.mcp_headers kept");
      body = set.status;
      assert.equal(row("inbox.mcp_headers")?.set, true);
      assert.ok(
        !JSON.stringify(set).includes("HEADERVALUE"),
        "not in the reply, not in the status",
      );

      const bad = await run<SecretsStatus>(
        server.url,
        "/api/secrets",
        "/secret set inbox.mcp_headers nope",
      );
      assert.match(bad.reply, /failed: .*JSON object/);
      assert.equal(
        bad.status.secrets.find((secret) => secret.name === "inbox.mcp_headers")?.set,
        true,
        "the kept one stays",
      );
      assert.match(
        (await run<SecretsStatus>(server.url, "/api/secrets", "/secret set made.up x")).reply,
        /unknown secret made\.up/,
      );

      const dropped = await run<SecretsStatus>(
        server.url,
        "/api/secrets",
        "/secret drop inbox.mcp_headers",
      );
      assert.equal(dropped.reply, "inbox.mcp_headers dropped");
      assert.equal(
        dropped.status.secrets.find((secret) => secret.name === "inbox.mcp_headers")?.set,
        false,
      );

      auth.holdKey("sk-ant-SECRETKEY");
      const keyed = await get<SecretsStatus>(server.url, "/api/secrets");
      assert.equal(
        keyed.subscription,
        false,
        'a key set by anyone is "api key" on the account card, and the secrets card says no subscription',
      );
      assert.ok(!JSON.stringify(keyed).includes("SECRETKEY"));
      assert.equal(
        (await post(server.url, "/api/secrets", { command: "/status" })).status,
        400,
        "another area's line",
      );
    } finally {
      await server.close();
    }
  }
  {
    freshHome();
    const { server } = await personal();
    try {
      const response = await post(server.url, "/v1/chat/completions", {
        stream: false,
        messages: [{ role: "user", content: "/secret set inbox.mcp_headers {}" }],
      });
      assert.equal(response.status, 400, "vscode refuses the secret command and runs nothing");
      assert.match(JSON.stringify(await response.json()), /web UI/);
      assert.equal(
        (await get<SecretsStatus>(server.url, "/api/secrets")).secrets.find(
          (secret) => secret.name === "inbox.mcp_headers",
        )?.set,
        false,
      );
    } finally {
      await server.close();
    }
  }
});

test("test_commands_are_asked_about_until_a_human_picks_otherwise_and_a_company_server_tells_nothing_of_its_machine", async () => {
  freshHome();
  const { project, app } = personalApp(temporaryFolder(), new FakeBrain());
  rmSync(path.join(homeDir(), "settings.json"));
  const server = await startServer(app);
  try {
    assert.equal(
      (await get<StatusBody>(server.url, "/api/status")).approval,
      "exec",
      "as at the first start: nobody has picked",
    );
    assert.equal(project.settings.approval(), "exec", "a chat app's too");
    const picked = await post(server.url, "/api/settings", { command: "/settings approval yolo" });
    assert.equal((await bodyOf<AreaReply>(picked)).ok, true);
    assert.equal((await get<StatusBody>(server.url, "/api/status")).approval, "yolo");
    const { models, why } = await get<ModelsBody>(server.url, "/api/models");
    assert.deepEqual(
      models.map((model: ModelChoice) => model.alias),
      ["sonnet", "opus", "haiku"],
      "a Claude Code that names no models leaves the short names, and says why",
    );
    assert.notEqual(why, "");
  } finally {
    await server.close();
  }
  freshHome();
  const own = await company();
  try {
    const requestAs = (route: string): Promise<Response> =>
      fetch(own.server.url + route, { headers: own.admin });
    assert.equal((await requestAs("/api/usage")).status, 404);
    assert.equal((await bodyOf<StatusBody>(await requestAs("/api/status"))).approval, "yolo");
  } finally {
    await own.server.close();
  }
});
