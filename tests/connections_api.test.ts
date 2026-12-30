import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { newBrainResult } from "../src/core/domain.ts";
import { Secrets } from "../src/core/secrets.ts";
import { Users } from "../src/core/users.ts";
import type { WebApi } from "../src/integrations/slack_bot.ts";
import { State } from "../src/orchestrator/state.ts";
import type { Hub } from "../src/server/chat_apps/hub.ts";
import { Lines } from "../src/server/lines.ts";
import { sleep } from "../src/std/aio.ts";
import { eventually } from "./support/hand.ts";
import {
  companyApp,
  offlineChatParts,
  personalApp,
  startServer,
  tmpDir,
} from "./support/helpers.ts";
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
  const { project, app } = personalApp(tmpDir(), brain, offlineChatParts(brain));
  const server = await startServer(app);
  return { project, server };
}

test("test_the_personal_card_lists_both_apps_refuses_a_token_in_the_editor_runs_a_command_and_refuses_what_is_unknown", async () => {
  const { project, server } = await personal();
  try {
    const r = await fetch(`${server.url}/api/connections`);
    assert.equal(r.status, 200);
    const got = (await r.json()) as Json;
    assert.deepEqual(Object.keys(got), ["telegram", "discord"]);
    for (const [app, s] of Object.entries<Json>(got)) {
      assert.equal(s.app, app);
      assert.ok(!("token" in s));
    }

    // the editor refuses a bot token and runs nothing; the other subcommands still run from it
    for (const said of ["/telegram token 123:abc", "/discord  token abc.def"]) {
      const bad = await post(server.url, "/v1/chat/completions", {
        stream: false,
        messages: [{ role: "user", content: said }],
      });
      assert.equal(bad.status, 400);
      const error = ((await bad.json()) as Json).error as string;
      assert.ok(
        error.startsWith("luxebots: bot tokens go in the web UI (Connections), not the editor."),
      );
      assert.ok(error.endsWith("to title the chat: replace it."));
    }
    const after = (await (await fetch(`${server.url}/api/connections`)).json()) as Json;
    assert.ok(Object.values<Json>(after).every((s) => !s.connected));
    const ok = await post(server.url, "/v1/chat/completions", {
      stream: false,
      messages: [{ role: "user", content: "/telegram" }],
    });
    assert.equal(ok.status, 200);

    // an unknown app and a bad body are refused
    assert.equal((await post(server.url, "/api/connections/slack", { command: "on" })).status, 404);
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

    // a command answers with the new status and a live message
    const q = project.channels.subscribe();
    try {
      let reply = await post(server.url, "/api/connections/telegram", { command: "allow 7" });
      assert.equal(reply.status, 200);
      let body = (await reply.json()) as Json;
      assert.ok(body.reply.length > 0);
      assert.deepEqual(
        body.status.allow.map((p: Json) => p.id),
        ["7"],
      );
      // `changed` pushed one message, live: no row id, nothing in the UI log
      const msg = await q.get();
      assert.deepEqual(msg, { type: "connections", channel: "" });
      assert.deepEqual(project.log.load(""), []);

      reply = await post(server.url, "/api/connections/telegram", { command: "token 123:abc" });
      body = (await reply.json()) as Json;
      assert.equal(body.status.connected, true);
      assert.equal(body.status.name, "crewbot");
      assert.ok(!JSON.stringify(body).includes("123:abc"));

      // never a line in a VS Code / Telegram / Discord transcript
      for (const chat of ["", "telegram:7", "vscode:x"]) {
        assert.equal(
          new Lines(new Set(), { chat, box: true }).call({ type: "connections", channel: "" }),
          null,
        );
      }
    } finally {
      project.channels.unsubscribe(q);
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

// -- a company server with Slack ---------------------------------------------------------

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

const result = (sessionId: string, text: string, structured: Json | null = null) =>
  newBrainResult({ sessionId, text, structured });

/** A router answer, then one reply: what one developer turn takes. */
const talk = () => new FakeBrain(result("r1", "", ROUTE), result("d1", "Hello"));

/** A gated feature's brain: its spec, then its plan. */
const gated = () => new FakeBrain(result("s-ba", "", SPEC), result("s-plan", "", PLAN));

/** Slack's Web API in memory: what was posted, and what was said privately. */
function slackWeb() {
  const posted: Json[] = [];
  const ephemerals: Json[] = [];
  const api: WebApi = {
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
      if (method === "chat.postEphemeral") ephemerals.push(params);
      return { ok: true };
    },
    async download() {
      return new Uint8Array();
    },
    async respond() {},
  };
  return { api, posted, ephemerals };
}

type Web = ReturnType<typeof slackWeb>;

/** The Slack bridge over `web`, with no socket: `dir` is its home, so a second one is a restart. */
function slackOver(dir: string, hub: Hub, secrets: Secrets, web: Web): SlackProbe {
  return new SlackProbe(dir, hub, {
    web: () => web.api,
    socket: () => ({ error: "", run: async () => {} }),
    secrets,
  });
}

/** A company server with Slack connected by its admin `alice`; `bob` is a plain user. Nobody is mapped yet. */
async function company(brain: FakeBrain = talk()) {
  const dir = tmpDir();
  const users = new Users(path.join(dir, "users.json"));
  const adminKey = users.add("alice", true);
  const bobKey = users.add("bob", false);
  const secrets = Secrets.in(dir);
  const web = slackWeb();
  let hub!: Hub;
  let slack!: SlackProbe;
  const { app, projects } = companyApp(users, brain, undefined, {
    secrets,
    bots: (h) => {
      hub = h;
      slack = slackOver(dir, h, secrets, web);
      return [slack];
    },
  });
  const server = await startServer(app);
  const headers = (key: string) => ({
    authorization: `Bearer ${key}`,
    "content-type": "application/json",
  });
  const adminH = headers(adminKey);
  const bobH = headers(bobKey);
  const connections = (h: Record<string, string>, command: string) =>
    fetch(`${server.url}/api/connections/slack`, {
      method: "POST",
      headers: h,
      body: JSON.stringify({ command }),
    });
  const admin = async (command: string): Promise<Json> =>
    (await (await connections(adminH, command)).json()) as Json;
  await admin("token xapp-1-a xoxb-1-b");
  return {
    dir,
    users,
    secrets,
    brain,
    projects,
    slack,
    hub,
    server,
    web,
    adminH,
    bobH,
    admin,
    connections,
  };
}

type Company = Awaited<ReturnType<typeof company>>;

async function inCompany(fn: (c: Company) => Promise<void>, brain?: FakeBrain): Promise<void> {
  const c = await company(brain);
  try {
    await fn(c);
  } finally {
    await c.server.close();
  }
}

/** One message in a member's DM, and the work it started done. */
async function dm(slack: SlackProbe, user: string, channel: string, text: string): Promise<void> {
  slack.event("events_api", {
    event: { type: "message", channel_type: "im", channel, user, text },
  });
  await slack.settled();
}

/** A click on a button of the slip posted in `channel`. */
async function click(slack: SlackProbe, user: string, channel: string, action_id: string) {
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

/** The Reject modal of the slip `key`, submitted with `value`. */
async function submit(slack: SlackProbe, user: string, channel: string, key: string) {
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

/** Let the followers take what was pushed, then send it. */
async function settle(slack: SlackProbe): Promise<void> {
  await sleep(50);
  await slack.flushAll();
}

/** The buttons of the last slip posted: Approve, Reject. */
function buttons(posted: Json[]): Json[] {
  const m = [...posted]
    .reverse()
    .find((b) => b.blocks?.[1]?.elements?.[0]?.action_id?.startsWith("a"));
  return (m as Json).blocks[1].elements;
}

/** Alice and Bob mapped, Alice's DM bound to her, and her feature's spec gate waiting in it. */
async function aliceGate(c: Company) {
  await c.admin("map U0ALICE alice");
  await c.admin("map U0BOB bob");
  await dm(c.slack, "U0ALICE", "D0ALICE", "/repo"); // her DM is hers: a command takes no turn
  const p = c.projects.current("alice");
  c.slack.startPumps();
  const fid = await p.orch.startFeature("gate", { chat: ALICE_CHAT });
  await p.orch.waitIdle();
  await settle(c.slack);
  const [approve, reject] = buttons(c.web.posted);
  return { p, fid, approve, reject, key: (reject.action_id as string).slice(1) };
}

test("test_the_connections_card_and_its_commands_are_the_admins_alone_and_map_links_a_member_to_a_server_user", async () => {
  await inCompany(async (c) => {
    // a non-admin is refused the card and its commands
    assert.equal((await fetch(`${c.server.url}/api/connections`, { headers: c.bobH })).status, 403);
    assert.equal((await c.connections(c.bobH, "on")).status, 403);

    // the admin sees Slack connected with no mapped users yet
    const get = await fetch(`${c.server.url}/api/connections`, { headers: c.adminH });
    assert.equal(get.status, 200);
    const body = (await get.json()) as Json;
    assert.equal(body.slack.connected, true);
    assert.deepEqual(body.slack.users, {});

    // owner and reports are refused on a company server
    assert.ok(((await c.admin("owner U0ALICE")).reply as string).startsWith("usage:"));
    assert.ok(((await c.admin("reports on")).reply as string).startsWith("usage:"));

    // a non-admin's project gets no connections broadcast
    const bobProject = c.projects.for("bob", "");
    const queue = bobProject.channels.subscribe();
    await c.admin("allow U0BOB");
    assert.equal(queue.size, 0);
    bobProject.channels.unsubscribe(queue);

    // map refuses a server user that does not exist, and links a Slack member to one that does
    assert.ok(
      ((await c.admin("map U0ALICE ghost")).reply as string).includes("no server user ghost"),
    );
    const mapped = await c.admin("map U0ALICE alice");
    assert.deepEqual(mapped.status.users, { U0ALICE: "alice" });
  });
});

test("test_a_member_dm_on_a_company_server_needs_a_mapping_runs_in_their_own_project_and_stops_with_their_server_user", async () => {
  await inCompany(
    async (c) => {
      // an allowed member who is not mapped is told to ask the admin
      await c.admin("allow U0BOB");
      await dm(c.slack, "U0BOB", "D0BOB", "hi");
      assert.ok(
        c.web.posted.some((m) => (m.text as string).includes("not mapped to a server user")),
      );

      // allowing a member who is not mapped says an admin still has to map them
      await dm(c.slack, "U0EVE", "D0EVE", "hi"); // a stranger: kept as a request
      await c.admin("allow U0EVE");
      const welcome = String(
        c.web.posted.find((m) => m.channel === "D0EVE" && /allowed/.test(m.text))?.text,
      );
      assert.ok(welcome.includes("an admin still has to map you"));
      assert.ok(!welcome.includes("you're in"));

      // mapping a waiting member greets them as linked
      await dm(c.slack, "U0FAY", "D0FAY", "hi");
      await c.admin("map U0FAY bob");
      assert.ok(c.web.posted.some((m) => (m.text as string).includes("you're linked to bob")));

      // a channel mention is refused
      c.slack.event("events_api", {
        event: {
          type: "app_mention",
          channel: "C0TEAM",
          user: "U0ALICE",
          ts: "1.1",
          text: "<@U0BOT> hi",
        },
      });
      await c.slack.settled();
      assert.ok(
        c.web.posted.some((m) => (m.text as string).includes("not available on a company server")),
      );

      // a mapped member chats in their own project and their developer has no disk tools
      await c.admin("map U0ALICE alice");
      await dm(c.slack, "U0ALICE", "D0ALICE", "hello from slack");
      await c.slack.peek(ALICE_CHAT)?.turn?.promise;
      await c.slack.flushAll();
      assert.ok(
        c.projects
          .current("alice")
          .log.load(ALICE_CHAT)
          .some((m) => m.type === "human"),
      );
      assert.equal(c.projects.for("bob", "").log.load(ALICE_CHAT).length, 0);
      const disk = new Set(["Read", "Edit", "Write", "Bash", "Glob", "Grep"]);
      assert.ok(c.brain.requests.length >= 2);
      assert.ok(c.brain.requests.every((req) => req.tools.every((t) => !disk.has(t))));

      // a mapped member's DM still gets output after a restart
      const web2 = slackWeb();
      const restarted = slackOver(c.dir, c.hub, c.secrets, web2);
      restarted.startPumps();
      await c.projects.current("alice").channels.notify(ALICE_CHAT, "after the restart");
      await settle(restarted);
      assert.ok(
        web2.posted.some((m) => m.channel === "D0ALICE" && /after the restart/.test(m.text)),
      );

      // removing a server user stops output to their DM at once, and the member is told they are not mapped
      c.slack.startPumps();
      await settle(c.slack); // what was said so far is out
      const aliceProject = c.projects.current("alice");
      c.users.remove("alice");
      const before = c.web.posted.length;
      await aliceProject.channels.notify(ALICE_CHAT, "secret output after revocation");
      await settle(c.slack);
      assert.equal(c.web.posted.length, before);
      await dm(c.slack, "U0ALICE", "D0ALICE", "still there?");
      assert.ok(
        c.web.posted
          .slice(before)
          .some((m) => (m.text as string).includes("not mapped to a server user")),
      );
    },
    new FakeBrain(result("r1", "", ROUTE), result("d1", "Hello"), result("r2", "", ROUTE)),
  );
});

test("test_a_server_user_cannot_make_the_bot_post_into_a_slack_channel_thread_or_another_users_dm_from_the_web", async () => {
  await inCompany(
    async (c) => {
      await c.admin("map U0ALICE alice");
      await c.admin("map U0BOB bob");
      c.projects.current("bob"); // built before the bridge looks for projects to follow
      c.slack.startPumps();
      let turns = 0;
      for (const chat of [GENERAL_THREAD, ALICE_CHAT]) {
        const sent = await fetch(`${c.server.url}/api/lobby`, {
          method: "POST",
          headers: c.bobH,
          body: JSON.stringify({ text: "hello", chat }),
        });
        assert.equal(sent.status, 200);
        turns += 2;
        await eventually(() => c.brain.requests.length >= turns);
        await settle(c.slack);
      }
      assert.ok(!c.web.posted.some((m) => m.channel === "C0GENERAL"));
      assert.ok(!c.web.posted.some((m) => m.channel === "D0ALICE"));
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
  await inCompany(async (c) => {
    const { p, fid, approve, reject, key } = await aliceGate(c);

    // a mapped member cannot press another user's slip, nor submit their reject modal
    await click(c.slack, "U0BOB", "D0ALICE", approve.action_id);
    assert.equal(c.web.ephemerals.at(-1)?.text, OWNER_ANSWERS);
    assert.equal(p.orch.feature(fid).state, State.SPEC_GATE);
    await submit(c.slack, "U0BOB", "D0ALICE", key);
    assert.equal(c.web.ephemerals.at(-1)?.text, OWNER_ANSWERS);
    assert.equal(c.web.ephemerals.length, 2);
    assert.equal(p.orch.feature(fid).state, State.SPEC_GATE);
    assert.ok(reject.action_id.endsWith(key));

    // a slip restored after a restart (before any pump, from the file) still refuses another user
    const web2 = slackWeb();
    const restarted = slackOver(c.dir, c.hub, c.secrets, web2);
    await click(restarted, "U0BOB", "D0ALICE", approve.action_id);
    assert.equal(web2.ephemerals.at(-1)?.text, OWNER_ANSWERS);
    assert.equal(p.orch.feature(fid).state, State.SPEC_GATE);

    // the user a slip belongs to answers it after a restart, without a repost
    const web3 = slackWeb();
    const again = slackOver(c.dir, c.hub, c.secrets, web3);
    again.startPumps();
    await settle(again);
    assert.equal(web3.posted.length, 0); // the waiting slip is not posted again
    await click(again, "U0ALICE", "D0ALICE", approve.action_id);
    await p.orch.waitIdle();
    assert.equal(p.orch.feature(fid).state, State.PLAN_GATE);

    // a slip of a server user removed before a restart is dropped, not restored
    await settle(again); // the plan gate's slip is posted by `again`
    const [planApprove] = buttons(web3.posted);
    c.users.remove("alice");
    const web4 = slackWeb();
    const last = slackOver(c.dir, c.hub, c.secrets, web4);
    await click(last, "U0BOB", "D0ALICE", planApprove.action_id);
    assert.equal(web4.ephemerals.length, 0); // gone, not a refusal and not a restart's notice
    assert.equal(p.orch.feature(fid).state, State.PLAN_GATE);
    assert.deepEqual(JSON.parse(readFileSync(path.join(c.dir, "slack.json"), "utf-8")).slips, []);
  }, gated());
});
