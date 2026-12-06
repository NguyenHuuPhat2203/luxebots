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
import { sleep } from "../src/std/aio.ts";
import type { Hub } from "../src/ui/chat_apps/hub.ts";
import { Lines } from "../src/ui/lines.ts";
import { until } from "./support/hand.ts";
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
        new Lines(new Set(), { chat, box: true }).call({ type: "connections", channel: "" }),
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
  user_stories: ["s"],
  acceptance_criteria: [{ text: "ac1", verify: "read" }],
  questions: [],
};
const PLAN = {
  tasks: [{ id: "api", role: "software-engineer", instruction: "i", depends_on: [] }],
};
const ALICE_CHAT = "slack:D0ALICE";
const GENERAL_THREAD = "slack:C0GENERAL:1700000000.000100";
const OWNER_ANSWERS = "only the owner of this bot answers this, in the web UI";

const result = (session_id: string, text: string, structured: Json | null = null) =>
  newBrainResult({ session_id, text, structured });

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

test("test_a_non_admin_is_refused_the_connections_card_and_its_commands", async () => {
  await inCompany(async (c) => {
    assert.equal((await fetch(`${c.server.url}/api/connections`, { headers: c.bobH })).status, 403);
    assert.equal((await c.connections(c.bobH, "on")).status, 403);
  });
});

test("test_the_admin_sees_slack_connected_with_no_mapped_users_yet", async () => {
  await inCompany(async (c) => {
    const get = await fetch(`${c.server.url}/api/connections`, { headers: c.adminH });
    assert.equal(get.status, 200);
    const body = (await get.json()) as Json;
    assert.equal(body.slack.connected, true);
    assert.deepEqual(body.slack.users, {});
  });
});

test("test_map_refuses_a_server_user_that_does_not_exist", async () => {
  await inCompany(async (c) => {
    assert.ok(
      ((await c.admin("map U0ALICE ghost")).reply as string).includes("no server user ghost"),
    );
  });
});

test("test_map_links_a_slack_member_to_a_server_user", async () => {
  await inCompany(async (c) => {
    const mapped = await c.admin("map U0ALICE alice");
    assert.deepEqual(mapped.status.users, { U0ALICE: "alice" });
  });
});

test("test_an_allowed_member_who_is_not_mapped_is_told_to_ask_the_admin", async () => {
  await inCompany(async (c) => {
    await c.admin("allow U0BOB");
    await dm(c.slack, "U0BOB", "D0BOB", "hi");
    assert.ok(c.web.posted.some((m) => (m.text as string).includes("not mapped to a server user")));
  });
});

test("test_allowing_a_member_who_is_not_mapped_says_an_admin_still_has_to_map_them", async () => {
  await inCompany(async (c) => {
    await dm(c.slack, "U0BOB", "D0BOB", "hi"); // a stranger: kept as a request
    await c.admin("allow U0BOB");
    const welcome = String(
      c.web.posted.find((m) => m.channel === "D0BOB" && /allowed/.test(m.text))?.text,
    );
    assert.ok(welcome.includes("an admin still has to map you"));
    assert.ok(!welcome.includes("you're in"));
  });
});

test("test_mapping_a_waiting_member_greets_them_as_linked", async () => {
  await inCompany(async (c) => {
    await dm(c.slack, "U0BOB", "D0BOB", "hi");
    await c.admin("map U0BOB bob");
    assert.ok(c.web.posted.some((m) => (m.text as string).includes("you're linked to bob")));
  });
});

test("test_a_channel_mention_on_a_company_server_is_refused", async () => {
  await inCompany(async (c) => {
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
  });
});

test("test_a_mapped_member_chats_in_their_own_project_and_their_developer_has_no_disk_tools", async () => {
  await inCompany(async (c) => {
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
  });
});

test("test_owner_and_reports_are_refused_on_a_company_server", async () => {
  await inCompany(async (c) => {
    assert.ok(((await c.admin("owner U0ALICE")).reply as string).startsWith("usage:"));
    assert.ok(((await c.admin("reports on")).reply as string).startsWith("usage:"));
  });
});

test("test_a_non_admins_project_gets_no_connections_broadcast", async () => {
  await inCompany(async (c) => {
    const bobProject = c.projects.for("bob", "");
    const queue = bobProject.channels.subscribe();
    await c.admin("allow U0BOB");
    assert.equal(queue.size, 0);
    bobProject.channels.unsubscribe(queue);
  });
});

test("test_removing_a_server_user_stops_output_to_their_dm_at_once", async () => {
  await inCompany(async (c) => {
    await c.admin("map U0ALICE alice");
    await dm(c.slack, "U0ALICE", "D0ALICE", "/repo");
    c.slack.startPumps();
    await settle(c.slack); // what the command said is out
    const aliceProject = c.projects.current("alice");
    c.users.remove("alice");
    const before = c.web.posted.length;
    await aliceProject.channels.notify(ALICE_CHAT, "secret output after revocation");
    await settle(c.slack);
    assert.equal(c.web.posted.length, before);
  });
});

test("test_a_member_whose_server_user_was_removed_is_told_they_are_not_mapped", async () => {
  await inCompany(async (c) => {
    await c.admin("map U0ALICE alice");
    c.users.remove("alice");
    await dm(c.slack, "U0ALICE", "D0ALICE", "still there?");
    assert.ok(c.web.posted.some((m) => (m.text as string).includes("not mapped to a server user")));
  });
});

// -- one user cannot reach another's chats ------------------------------------------------

/** Bob's web turn into `chat`, and what the bot posted to Slack once it ended. */
async function webTurnPosts(c: Company, chat: string): Promise<void> {
  await c.admin("map U0ALICE alice");
  await c.admin("map U0BOB bob");
  c.projects.current("bob"); // built before the bridge looks for projects to follow
  c.slack.startPumps();
  const sent = await fetch(`${c.server.url}/api/lobby`, {
    method: "POST",
    headers: c.bobH,
    body: JSON.stringify({ text: "hello", chat }),
  });
  assert.equal(sent.status, 200);
  await until(() => c.brain.requests.length >= 2);
  await settle(c.slack);
}

test("test_a_server_user_cannot_make_the_bot_post_into_a_slack_channel_thread_from_the_web", async () => {
  await inCompany(async (c) => {
    await webTurnPosts(c, GENERAL_THREAD);
    assert.ok(!c.web.posted.some((m) => m.channel === "C0GENERAL"));
  });
});

test("test_a_server_user_cannot_make_the_bot_post_into_another_users_dm_from_the_web", async () => {
  await inCompany(async (c) => {
    await webTurnPosts(c, ALICE_CHAT);
    assert.ok(!c.web.posted.some((m) => m.channel === "D0ALICE"));
  });
});

test("test_a_mapped_members_dm_still_gets_output_after_a_restart", async () => {
  await inCompany(async (c) => {
    await c.admin("map U0ALICE alice");
    await dm(c.slack, "U0ALICE", "D0ALICE", "/repo");
    const web2 = slackWeb();
    const restarted = slackOver(c.dir, c.hub, c.secrets, web2);
    restarted.startPumps();
    await c.projects.current("alice").channels.notify(ALICE_CHAT, "after the restart");
    await settle(restarted);
    assert.ok(web2.posted.some((m) => m.channel === "D0ALICE" && /after the restart/.test(m.text)));
  });
});

test("test_a_mapped_member_cannot_press_another_users_slip", async () => {
  await inCompany(async (c) => {
    const { p, fid, approve } = await aliceGate(c);
    await click(c.slack, "U0BOB", "D0ALICE", approve.action_id);
    assert.equal(c.web.ephemerals.at(-1)?.text, OWNER_ANSWERS);
    assert.equal(p.orch.feature(fid).state, State.SPEC_GATE);
  }, gated());
});

test("test_a_mapped_member_cannot_submit_another_users_reject_modal", async () => {
  await inCompany(async (c) => {
    const { p, fid, key } = await aliceGate(c);
    await submit(c.slack, "U0BOB", "D0ALICE", key);
    assert.equal(c.web.ephemerals.at(-1)?.text, OWNER_ANSWERS);
    assert.equal(p.orch.feature(fid).state, State.SPEC_GATE);
  }, gated());
});

test("test_the_user_a_slip_belongs_to_answers_it_after_a_restart_without_a_repost", async () => {
  await inCompany(async (c) => {
    const { p, fid, approve } = await aliceGate(c);
    const web2 = slackWeb();
    const restarted = slackOver(c.dir, c.hub, c.secrets, web2);
    restarted.startPumps();
    await settle(restarted);
    assert.equal(web2.posted.length, 0); // the waiting slip is not posted again
    await click(restarted, "U0ALICE", "D0ALICE", approve.action_id);
    await p.orch.waitIdle();
    assert.equal(p.orch.feature(fid).state, State.PLAN_GATE);
  }, gated());
});

test("test_a_slip_restored_after_a_restart_still_refuses_another_user", async () => {
  await inCompany(async (c) => {
    const { p, fid, approve } = await aliceGate(c);
    const web2 = slackWeb();
    const restarted = slackOver(c.dir, c.hub, c.secrets, web2);
    await click(restarted, "U0BOB", "D0ALICE", approve.action_id); // before any pump: restored from the file
    assert.equal(web2.ephemerals.at(-1)?.text, OWNER_ANSWERS);
    assert.equal(p.orch.feature(fid).state, State.SPEC_GATE);
  }, gated());
});

test("test_a_slip_of_a_server_user_removed_before_a_restart_is_dropped_not_restored", async () => {
  await inCompany(async (c) => {
    const { p, fid, approve } = await aliceGate(c);
    c.users.remove("alice");
    const web2 = slackWeb();
    const restarted = slackOver(c.dir, c.hub, c.secrets, web2);
    await click(restarted, "U0BOB", "D0ALICE", approve.action_id);
    assert.equal(web2.ephemerals.length, 0); // gone, not a refusal and not a restart's notice
    assert.equal(p.orch.feature(fid).state, State.SPEC_GATE);
    assert.deepEqual(JSON.parse(readFileSync(path.join(c.dir, "slack.json"), "utf-8")).slips, []);
  }, gated());
});
