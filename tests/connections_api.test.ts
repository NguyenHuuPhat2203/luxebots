import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { type BrainResult, newBrainResult } from "../src/core/domain.ts";
import { Secrets } from "../src/core/secrets.ts";
import { Users } from "../src/core/users.ts";
import type { AreaReply, BotStatus, Connections } from "../src/core/wire.ts";
import type { WebApi } from "../src/integrations/slack_bot.ts";
import { State } from "../src/orchestrator/state.ts";
import type { Hub } from "../src/server/chat_apps/hub.ts";
import { ChatTranscriber } from "../src/server/lines.ts";
import type { Project } from "../src/server/project.ts";
import { sleep } from "../src/std/aio.ts";
import type { Json } from "../src/std/compat.ts";
import { eventually } from "./support/hand.ts";
import {
  companyApp,
  offlineChatParts,
  personalApp,
  startServer,
  temporaryFolder,
} from "./support/helpers.ts";
import { SlackProbe } from "./support/probes.ts";

type ErrorBody = { error: string };
type CommandReply = AreaReply<BotStatus>;
type SlackButton = { action_id: string };
type SlackMessage = { channel: string; text: string; blocks: { elements: SlackButton[] }[] };

interface PersonalServer {
  project: Project;
  server: Awaited<ReturnType<typeof startServer>>;
}

interface SlackWeb {
  api: WebApi;
  posted: SlackMessage[];
  ephemerals: SlackMessage[];
}

const post = (url: string, route: string, body: unknown): Promise<Response> =>
  fetch(url + route, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

async function personal(): Promise<PersonalServer> {
  const brain = new FakeBrain();
  const { project, app } = personalApp(temporaryFolder(), brain, offlineChatParts(brain));
  const server = await startServer(app);
  return { project, server };
}

test("test_the_personal_card_lists_both_apps_refuses_a_token_in_the_editor_runs_a_command_and_refuses_what_is_unknown", async () => {
  const { project, server } = await personal();
  try {
    const response = await fetch(`${server.url}/api/connections`);
    assert.equal(response.status, 200);
    const got = (await response.json()) as Connections;
    assert.deepEqual(Object.keys(got), ["telegram", "discord"]);
    for (const [app, appStatus] of Object.entries(got)) {
      assert.equal(appStatus.app, app);
      assert.ok(!("token" in appStatus));
    }

    for (const said of ["/telegram token 123:abc", "/discord  token abc.def"]) {
      const bad = await post(server.url, "/v1/chat/completions", {
        stream: false,
        messages: [{ role: "user", content: said }],
      });
      assert.equal(
        bad.status,
        400,
        "the editor refuses a bot token and runs nothing; the other subcommands still run from it",
      );
      const error = ((await bad.json()) as ErrorBody).error;
      assert.ok(
        error.startsWith("luxebots: bot tokens go in the web UI (Connections), not the editor."),
      );
      assert.ok(error.endsWith("to title the chat: replace it."));
    }
    const after = (await (await fetch(`${server.url}/api/connections`)).json()) as Connections;
    assert.ok(Object.values(after).every((appStatus) => !appStatus.connected));
    const ok = await post(server.url, "/v1/chat/completions", {
      stream: false,
      messages: [{ role: "user", content: "/telegram" }],
    });
    assert.equal(ok.status, 200);

    assert.equal(
      (await post(server.url, "/api/connections/slack", { command: "on" })).status,
      404,
      "an unknown app and a bad body are refused",
    );
    assert.equal(
      (await post(server.url, "/api/connections/toString", { command: "on" })).status,
      404,
    );
    for (const body of [{}, { command: 5 }, { command: null }]) {
      assert.equal(
        (await post(server.url, "/api/connections/discord", body)).status,
        400,
        JSON.stringify(body),
      );
    }

    const subscription = project.channels.subscribe();
    try {
      let reply = await post(server.url, "/api/connections/telegram", { command: "allow 7" });
      assert.equal(reply.status, 200, "a command answers with the new status and a live message");
      let body = (await reply.json()) as CommandReply;
      assert.ok(body.reply.length > 0);
      assert.deepEqual(
        body.status.allow.map((user: BotStatus["allow"][number]) => user.id),
        ["7"],
      );
      const message = await subscription.get();
      assert.deepEqual(
        message,
        { type: "connections", channel: "" },
        "`changed` pushed one message, live: no row id, nothing in the UI log",
      );
      assert.deepEqual(project.log.load(""), []);

      reply = await post(server.url, "/api/connections/telegram", { command: "token 123:abc" });
      body = (await reply.json()) as CommandReply;
      assert.equal(body.status.connected, true);
      assert.equal(body.status.name, "crewbot");
      assert.ok(!JSON.stringify(body).includes("123:abc"));

      for (const chat of ["", "telegram:7", "vscode:x"]) {
        assert.equal(
          new ChatTranscriber(new Set(), { chat, box: true }).textOf({
            type: "connections",
            channel: "",
          }),
          null,
          "never a line in a VS Code / Telegram / Discord transcript",
        );
      }
    } finally {
      project.channels.unsubscribe(subscription);
    }
  } finally {
    await server.close();
  }
});

test("test_a_company_server_has_no_connections", async () => {
  const users = new Users(path.join(temporaryFolder(), "users.json"));
  const key = users.add("alice", { admin: true });
  const server = await startServer(companyApp(users).app);
  try {
    const headers = { authorization: `Bearer ${key}` };
    assert.equal((await fetch(`${server.url}/api/connections`, { headers })).status, 404);
    const response = await fetch(`${server.url}/api/connections/telegram`, {
      method: "POST",
      headers: { ...headers, "content-type": "application/json" },
      body: JSON.stringify({ command: "on" }),
    });
    assert.equal(response.status, 404);
    assert.equal((await fetch(`${server.url}/api/connections`)).status, 401, "authed");
  } finally {
    await server.close();
  }
});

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
  title: "T",
  userStories: ["s"],
  acceptanceCriteria: [{ text: "ac1", verify: "read" }],
  questions: [],
};
const PLAN = {
  tasks: [{ id: "api", role: "software-engineer", instruction: "i", dependsOn: [] }],
};
const ALICE_CHAT = "slack:D0ALICE";
const GENERAL_THREAD = "slack:C0GENERAL:1700000000.000100";
const OWNER_ANSWERS = "only the owner of this bot answers this, in the web UI";

const result = (sessionId: string, text: string, structured: Json | null = null): BrainResult =>
  newBrainResult({ sessionId, text, structured });

const talk = (): FakeBrain => new FakeBrain(result("r1", "", ROUTE), result("d1", "Hello"));

const gated = (): FakeBrain => new FakeBrain(result("s-ba", "", SPEC), result("s-plan", "", PLAN));

function slackWeb(): SlackWeb {
  const posted: SlackMessage[] = [];
  const ephemerals: SlackMessage[] = [];
  const api: WebApi = {
    async call(method: string, params: Json = {}): Promise<Json> {
      if (method === "auth.test") {
        return { ok: true, user: "corpbot", user_id: "U0BOT", bot_id: "B1", team_id: "T1" };
      }
      if (method === "apps.connections.open") return { ok: true, url: "wss://x" };
      if (method === "bots.info") return { ok: true, bot: { app_id: "A1" } };
      if (method === "users.info") return { ok: true, user: { real_name: String(params.user) } };
      if (method === "chat.postMessage") {
        posted.push(params as SlackMessage);
        return { ok: true, ts: `t${posted.length}`, channel: params.channel };
      }
      if (method === "chat.postEphemeral") ephemerals.push(params as SlackMessage);
      return { ok: true };
    },
    async download(): Promise<Uint8Array> {
      return new Uint8Array();
    },
    async respond(): Promise<void> {},
  };
  return { api, posted, ephemerals };
}

function slackOver(folder: string, hub: Hub, secrets: Secrets, web: SlackWeb): SlackProbe {
  return new SlackProbe(folder, hub, {
    web: () => web.api,
    socket: () => ({ error: "", run: async () => {} }),
    secrets,
  });
}

interface Company {
  folder: string;
  users: Users;
  secrets: Secrets;
  brain: FakeBrain;
  projects: ReturnType<typeof companyApp>["projects"];
  slack: SlackProbe;
  hub: Hub;
  server: Awaited<ReturnType<typeof startServer>>;
  web: SlackWeb;
  adminHeaders: Record<string, string>;
  bobHeaders: Record<string, string>;
  admin: (command: string) => Promise<CommandReply>;
  connections: (headers: Record<string, string>, command: string) => Promise<Response>;
}

async function companyWithSlack(brain: FakeBrain = talk()): Promise<Company> {
  const folder = temporaryFolder();
  const users = new Users(path.join(folder, "users.json"));
  const adminKey = users.add("alice", { admin: true });
  const bobKey = users.add("bob", { admin: false });
  const secrets = Secrets.inHome(folder);
  const web = slackWeb();
  let hub!: Hub;
  let slack!: SlackProbe;
  const { app, projects } = companyApp(users, brain, undefined, {
    secrets,
    bots: (lent: Hub): SlackProbe[] => {
      hub = lent;
      slack = slackOver(folder, lent, secrets, web);
      return [slack];
    },
  });
  const server = await startServer(app);
  const headers = (key: string): Record<string, string> => ({
    authorization: `Bearer ${key}`,
    "content-type": "application/json",
  });
  const adminHeaders = headers(adminKey);
  const bobHeaders = headers(bobKey);
  const connections = (headers: Record<string, string>, command: string): Promise<Response> =>
    fetch(`${server.url}/api/connections/slack`, {
      method: "POST",
      headers,
      body: JSON.stringify({ command }),
    });
  const admin = async (command: string): Promise<CommandReply> =>
    (await (await connections(adminHeaders, command)).json()) as CommandReply;
  await admin("token xapp-1-a xoxb-1-b");
  return {
    folder,
    users,
    secrets,
    brain,
    projects,
    slack,
    hub,
    server,
    web,
    adminHeaders,
    bobHeaders,
    admin,
    connections,
  };
}

async function inCompany(
  work: (company: Company) => Promise<void>,
  brain?: FakeBrain,
): Promise<void> {
  const company = await companyWithSlack(brain);
  try {
    await work(company);
  } finally {
    await company.server.close();
  }
}

async function sendDirectMessage(
  slack: SlackProbe,
  user: string,
  channel: string,
  text: string,
): Promise<void> {
  slack.event("events_api", {
    event: { type: "message", channel_type: "im", channel, user, text },
  });
  await slack.settled();
}

async function click(
  slack: SlackProbe,
  user: string,
  channel: string,
  action_id: string,
): Promise<void> {
  slack.event("interactive", {
    type: "block_actions",
    user: { id: user },
    trigger_id: "trig",
    channel: { id: channel },
    container: { channel_id: channel, message_ts: "7" },
    message: { ts: "7", text: "slip" },
    actions: [{ action_id }],
  });
  await slack.settled();
}

async function submit(
  slack: SlackProbe,
  user: string,
  channel: string,
  key: string,
): Promise<void> {
  slack.event("interactive", {
    type: "view_submission",
    user: { id: user },
    view: {
      callback_id: `why${key}`,
      private_metadata: channel,
      state: { values: { why: { why: { type: "plain_text_input", value: "add caching" } } } },
    },
  });
  await slack.settled();
}

async function settle(slack: SlackProbe): Promise<void> {
  await sleep(50);
  await slack.flushAll();
}

function buttons(posted: SlackMessage[]): SlackButton[] {
  const slipPost = [...posted]
    .reverse()
    .find((b) => b.blocks?.[1]?.elements?.[0]?.action_id?.startsWith("a"));
  return (slipPost as SlackMessage).blocks[1].elements;
}

interface AliceGate {
  project: Project;
  featureId: string;
  approve: SlackButton;
  reject: SlackButton;
  key: string;
}

async function aliceGate(company: Company): Promise<AliceGate> {
  await company.admin("map U0ALICE alice");
  await company.admin("map U0BOB bob");
  await sendDirectMessage(company.slack, "U0ALICE", "D0ALICE", "/repo");
  const project = company.projects.shownTo("alice");
  company.slack.startPumps();
  const featureId = await project.orch.startFeature("gate", { chat: ALICE_CHAT });
  await project.orch.waitIdle();
  await settle(company.slack);
  const [approve, reject] = buttons(company.web.posted);
  return { project, featureId, approve, reject, key: reject.action_id.slice(1) };
}

test("test_the_connections_card_and_its_commands_are_the_admins_alone_and_map_links_a_member_to_a_server_user", async () => {
  await inCompany(async (company) => {
    assert.equal(
      (await fetch(`${company.server.url}/api/connections`, { headers: company.bobHeaders }))
        .status,
      403,
      "a non-admin is refused the card and its commands",
    );
    assert.equal((await company.connections(company.bobHeaders, "on")).status, 403);

    const get = await fetch(`${company.server.url}/api/connections`, {
      headers: company.adminHeaders,
    });
    assert.equal(get.status, 200, "the admin sees Slack connected with no mapped users yet");
    const body = (await get.json()) as Connections;
    assert.equal(body.slack.connected, true);
    assert.deepEqual(body.slack.users, {});

    assert.ok(
      (await company.admin("owner U0ALICE")).reply.startsWith("usage:"),
      "owner and reports are refused on a company server",
    );
    assert.ok((await company.admin("reports on")).reply.startsWith("usage:"));

    const bobProject = company.projects.projectOf("bob", "");
    const queue = bobProject.channels.subscribe();
    await company.admin("allow U0BOB");
    assert.equal(queue.size, 0, "a non-admin's project gets no connections broadcast");
    bobProject.channels.unsubscribe(queue);

    assert.ok(
      (await company.admin("map U0ALICE ghost")).reply.includes("no server user ghost"),
      "map refuses a server user that does not exist, and links a Slack member to one that does",
    );
    const mapped = await company.admin("map U0ALICE alice");
    assert.deepEqual(mapped.status.users, { U0ALICE: "alice" });
  });
});

test("test_a_member_dm_on_a_company_server_needs_a_mapping_runs_in_their_own_project_and_stops_with_their_server_user", async () => {
  await inCompany(
    async (company) => {
      await company.admin("allow U0BOB");
      await sendDirectMessage(company.slack, "U0BOB", "D0BOB", "hi");
      assert.ok(
        company.web.posted.some((message) => message.text.includes("not mapped to a server user")),
        "an allowed member who is not mapped is told to ask the admin",
      );

      await sendDirectMessage(company.slack, "U0EVE", "D0EVE", "hi");
      await company.admin("allow U0EVE");
      const welcome = String(
        company.web.posted.find(
          (message) => message.channel === "D0EVE" && /allowed/.test(message.text),
        )?.text,
      );
      assert.ok(
        welcome.includes("an admin still has to map you"),
        "allowing a member who is not mapped says an admin still has to map them",
      );
      assert.ok(!welcome.includes("you're in"));

      await sendDirectMessage(company.slack, "U0FAY", "D0FAY", "hi");
      await company.admin("map U0FAY bob");
      assert.ok(
        company.web.posted.some((message) => message.text.includes("you're linked to bob")),
        "mapping a waiting member greets them as linked",
      );

      company.slack.event("events_api", {
        event: {
          type: "app_mention",
          channel: "C0TEAM",
          user: "U0ALICE",
          ts: "1.1",
          text: "<@U0BOT> hi",
        },
      });
      await company.slack.settled();
      assert.ok(
        company.web.posted.some((message) =>
          message.text.includes("not available on a company server"),
        ),
      );

      await company.admin("map U0ALICE alice");
      await sendDirectMessage(company.slack, "U0ALICE", "D0ALICE", "hello from slack");
      await company.slack.outboxIfAny(ALICE_CHAT)?.turn?.promise;
      await company.slack.flushAll();
      assert.ok(
        company.projects
          .shownTo("alice")
          .log.load(ALICE_CHAT)
          .some((message) => message.type === "human"),
        "a mapped member chats in their own project and their developer has no disk tools",
      );
      assert.equal(company.projects.projectOf("bob", "").log.load(ALICE_CHAT).length, 0);
      const disk = new Set(["Read", "Edit", "Write", "Bash", "Glob", "Grep"]);
      assert.ok(company.brain.requests.length >= 2);
      assert.ok(
        company.brain.requests.every((request) => request.access.tools.every((t) => !disk.has(t))),
      );

      const restartedWeb = slackWeb();
      const restarted = slackOver(company.folder, company.hub, company.secrets, restartedWeb);
      restarted.startPumps();
      await company.projects.shownTo("alice").channels.notify(ALICE_CHAT, "after the restart");
      await settle(restarted);
      assert.ok(
        restartedWeb.posted.some(
          (message) => message.channel === "D0ALICE" && /after the restart/.test(message.text),
        ),
        "a mapped member's DM still gets output after a restart",
      );

      company.slack.startPumps();
      await settle(company.slack);
      const aliceProject = company.projects.shownTo("alice");
      company.users.remove("alice");
      const before = company.web.posted.length;
      await aliceProject.channels.notify(ALICE_CHAT, "secret output after revocation");
      await settle(company.slack);
      assert.equal(company.web.posted.length, before);
      await sendDirectMessage(company.slack, "U0ALICE", "D0ALICE", "still there?");
      assert.ok(
        company.web.posted
          .slice(before)
          .some((message) => message.text.includes("not mapped to a server user")),
      );
    },
    new FakeBrain(result("r1", "", ROUTE), result("d1", "Hello"), result("r2", "", ROUTE)),
  );
});

test("test_a_server_user_cannot_make_the_bot_post_into_a_slack_channel_thread_or_another_users_dm_from_the_web", async () => {
  await inCompany(
    async (company) => {
      await company.admin("map U0ALICE alice");
      await company.admin("map U0BOB bob");
      company.projects.shownTo("bob");
      company.slack.startPumps();
      let turns = 0;
      for (const chat of [GENERAL_THREAD, ALICE_CHAT]) {
        const sent = await fetch(`${company.server.url}/api/lobby`, {
          method: "POST",
          headers: company.bobHeaders,
          body: JSON.stringify({ text: "hello", chat }),
        });
        assert.equal(sent.status, 200);
        turns += 2;
        await eventually(() => company.brain.requests.length >= turns);
        await settle(company.slack);
      }
      assert.ok(!company.web.posted.some((message) => message.channel === "C0GENERAL"));
      assert.ok(!company.web.posted.some((message) => message.channel === "D0ALICE"));
    },
    new FakeBrain(
      result("r1", "", ROUTE),
      result("d1", "Hello"),
      result("r2", "", ROUTE),
      result("d2", "Hello"),
    ),
  );
});

test("test_a_slip_belongs_to_its_server_user_alone_before_and_after_a_restart_and_goes_with_a_removed_user", async () => {
  await inCompany(async (company) => {
    const { project, featureId, approve, reject, key } = await aliceGate(company);

    await click(company.slack, "U0BOB", "D0ALICE", approve.action_id);
    assert.equal(
      company.web.ephemerals.at(-1)?.text,
      OWNER_ANSWERS,
      "a mapped member cannot press another user's slip, nor submit their reject modal",
    );
    assert.equal(project.orch.feature(featureId).state, State.SPEC_GATE);
    await submit(company.slack, "U0BOB", "D0ALICE", key);
    assert.equal(company.web.ephemerals.at(-1)?.text, OWNER_ANSWERS);
    assert.equal(company.web.ephemerals.length, 2);
    assert.equal(project.orch.feature(featureId).state, State.SPEC_GATE);
    assert.ok(reject.action_id.endsWith(key));

    const restartedWeb = slackWeb();
    const restarted = slackOver(company.folder, company.hub, company.secrets, restartedWeb);
    await click(restarted, "U0BOB", "D0ALICE", approve.action_id);
    assert.equal(
      restartedWeb.ephemerals.at(-1)?.text,
      OWNER_ANSWERS,
      "a slip restored after a restart (before any pump, from the file) still refuses another user",
    );
    assert.equal(project.orch.feature(featureId).state, State.SPEC_GATE);

    const answeringWeb = slackWeb();
    const again = slackOver(company.folder, company.hub, company.secrets, answeringWeb);
    again.startPumps();
    await settle(again);
    assert.equal(
      answeringWeb.posted.length,
      0,
      "the user a slip belongs to answers it after a restart, without a repost; the waiting slip is not posted again",
    );
    await click(again, "U0ALICE", "D0ALICE", approve.action_id);
    await project.orch.waitIdle();
    assert.equal(project.orch.feature(featureId).state, State.PLAN_GATE);

    await settle(again);
    const [planApprove] = buttons(answeringWeb.posted);
    company.users.remove("alice");
    const lastWeb = slackWeb();
    const last = slackOver(company.folder, company.hub, company.secrets, lastWeb);
    await click(last, "U0BOB", "D0ALICE", planApprove.action_id);
    assert.equal(lastWeb.ephemerals.length, 0, "gone, not a refusal and not a restart's notice");
    assert.equal(project.orch.feature(featureId).state, State.PLAN_GATE);
    assert.deepEqual(
      JSON.parse(readFileSync(path.join(company.folder, "slack.json"), "utf-8")).slips,
      [],
    );
  }, gated());
});
