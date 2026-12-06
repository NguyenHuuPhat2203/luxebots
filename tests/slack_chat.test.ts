import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { mock, test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { newBrainResult } from "../src/core/domain.ts";
import { Secrets } from "../src/core/secrets.ts";
import type { SocketApi, WebApi } from "../src/integrations/slack_bot.ts";
import { SlackError } from "../src/integrations/slack_bot.ts";
import { INBOX_CHAT } from "../src/mail/inbox.ts";
import { State } from "../src/orchestrator/state.ts";
import { type Handle, sleep, spawn } from "../src/std/aio.ts";
import { OSError } from "../src/std/compat.ts";
import type { Hub } from "../src/ui/chat_apps/hub.ts";
import type { Out } from "../src/ui/chat_apps/outbox.ts";
import { SlackChat } from "../src/ui/chat_apps/slack_chat.ts";
import type { Project } from "../src/ui/project.ts";
import { BASH, EDIT, handApp, until, waiting } from "./support/hand.ts";
import { personalApp, tmpDir, writeBotFile } from "./support/helpers.ts";
import { SlackProbe } from "./support/probes.ts";

// biome-ignore lint/suspicious/noExplicitAny: Slack payloads are JSON, read by key
type Json = Record<string, any>;

const ME = "U0ME12345";
const CHANNEL = "D0555";
const CHAT = `slack:${CHANNEL}`;
const TOKENS = "xapp-1-A0APP-good xoxb-1-good";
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

const result = (session_id: string, text: string, structured?: Json) =>
  newBrainResult({ session_id, text, structured: structured ?? null });

/**
 * Slack's Web API in memory: every call recorded; `auth.test` refuses the bot token "xoxb-bad",
 * `apps.connections.open` the app token "xapp-bad".
 */
class FakeWeb implements WebApi {
  calls: [string, Json][] = [];
  downloads: string[] = [];
  limits: (number | undefined)[] = [];
  readonly ts = new Map<Json, string>(); // a posted message -> its ts
  token = "";
  n = 0;
  dmId = "D0DM9"; // the channel `conversations.open` opens
  botId = "B1"; // what `auth.test` says the tokens belong to
  botUserId = "U0BOT"; // the bot's own user id (`U…`)
  dmOf: Record<string, string> = {}; // a user's own DM with the bot, when it is not `dmId`
  replies = new Map<string, { user?: string; bot_id?: string }[]>(); // `<channel>:<ts>` -> thread messages
  responses: [string, Json][] = []; // what went to a command's `response_url`
  noApp = false; // `bots.info` fails
  failPosts = false; // every message call fails
  failNames = false; // `users.info` fails
  failReplies = false; // `conversations.replies` fails
  streaming = false; // when true, `chat.startStream` succeeds and returns a `ts`
  failStream = ""; // when set, `chat.startStream` throws a SlackError with this code
  failDelete = false; // `chat.delete` fails

  /** A client for `token`: a new object over the same record, as `new Web(token)` is. */
  make = (token: string): FakeWeb => {
    const client: FakeWeb = Object.create(this);
    client.token = token;
    return client;
  };

  async call(method: string, params: Json = {}): Promise<Json> {
    if (this.failPosts && method.startsWith("chat.")) throw new OSError("Slack answered 500 down");
    if (method === "auth.test" && this.token === "xoxb-bad") {
      throw new OSError("Slack answered invalid_auth");
    }
    if (method === "apps.connections.open" && this.token === "xapp-bad") {
      throw new OSError("Slack answered invalid_auth");
    }
    this.calls.push([method, params]);
    switch (method) {
      case "auth.test":
        return {
          ok: true,
          user: "crewbot",
          user_id: this.botUserId,
          bot_id: this.botId,
          team_id: "T1",
        };
      case "apps.connections.open":
        return { ok: true, url: "wss://x" };
      case "bots.info":
        if (this.noApp) throw new OSError("Slack answered bot_not_found");
        return { ok: true, bot: { app_id: "A1" } };
      case "users.info":
        if (this.failNames) throw new OSError("Slack answered missing_scope");
        return { ok: true, user: { real_name: `name of ${params.user}` } };
      case "conversations.open":
        return { ok: true, channel: { id: this.dmOf[params.users] ?? this.dmId } };
      case "conversations.replies":
        if (this.failReplies) throw new OSError("Slack answered channel_not_found");
        return {
          ok: true,
          messages: (this.replies.get(`${params.channel}:${params.ts}`) ?? []).slice(
            0,
            params.limit,
          ),
        };
      case "chat.startStream":
        if (!params.thread_ts) {
          throw new SlackError("invalid_thread_ts", "Slack answered invalid_thread_ts"); // a DM has none
        }
        if (this.failStream) {
          throw new SlackError(this.failStream, `Slack answered ${this.failStream}`);
        }
        if (!this.streaming)
          throw new SlackError("unknown_method", "Slack answered unknown_method");
        return { ok: true, ts: `s${++this.n}`, channel: params.channel };
      case "chat.postMessage": {
        const ts = `t${++this.n}`;
        this.ts.set(params, ts);
        return { ok: true, ts, channel: params.channel };
      }
      case "chat.delete":
        if (this.failDelete)
          throw new SlackError("cant_delete_message", "Slack answered cant_delete_message");
        return { ok: true };
      default:
        return { ok: true };
    }
  }

  async download(url: string, _signal?: AbortSignal, limit?: number): Promise<Uint8Array> {
    this.downloads.push(url);
    this.limits.push(limit);
    return new Uint8Array([1, 2, 3]);
  }

  async respond(url: string, body: Json): Promise<void> {
    this.responses.push([url, body]);
  }

  /** The params of every call to `method`. */
  to(method: string): Json[] {
    return this.calls.filter(([m]) => m === method).map(([, p]) => p);
  }

  posts(): Json[] {
    return this.to("chat.postMessage");
  }
  updates(): Json[] {
    return this.to("chat.update");
  }
  ephemerals(): Json[] {
    return this.to("chat.postEphemeral");
  }
  /** The text of every message posted, in order. */
  said(): string {
    return this.posts()
      .map((m) => m.text as string)
      .join("\n");
  }
}

/** A Socket Mode session as the fake drives it: its `error` can be set, as the real one sets its own. */
interface Session extends SocketApi {
  error: string;
}

/** A socket that opens nothing: `feed` plays envelopes as Slack would, `run` ends on abort. */
class FakeSocket {
  made = 0;
  closed = 0;
  appTokens: string[] = [];
  feed: ((type: string, payload: Json) => Json | undefined) | null = null;
  last: Session | null = null; // the session made last
  failWith = "";

  make = (token: string, onEvent: (type: string, payload: Json) => Json | undefined): Session => {
    this.made++;
    this.appTokens.push(token);
    this.feed = onEvent;
    const s: Session = {
      error: "",
      run: async (signal) => {
        if (this.failWith) {
          s.error = this.failWith;
          return;
        }
        const { promise, resolve } = Promise.withResolvers<void>();
        if (signal.aborted) resolve();
        else signal.addEventListener("abort", () => resolve());
        await promise;
        this.closed++;
      },
    };
    this.last = s;
    return s;
  };
}

interface Options {
  clock?: () => number;
  command?: Hub["command"];
  tokens?: string;
  owner?: string | null;
}

function bridge(
  dir: string,
  p: Project,
  allow: string[],
  opts: Options = {},
): [SlackProbe, FakeWeb, FakeSocket] {
  const home = path.join(dir, "home");
  mkdirSync(home, { recursive: true });
  writeBotFile(home, "slack", {
    token: opts.tokens ?? TOKENS,
    allow,
    owner: opts.owner === undefined ? (allow.includes(ME) ? ME : null) : opts.owner,
  });
  const hub: Hub = {
    current: () => p,
    projects: () => [p],
    command: opts.command ?? (async (p_, text, chat) => p_.channels.notify(chat, `ran ${text}`)),
    known: () => [p.repo],
    switch: () => {},
    loggedIn: async () => true,
    changed: () => {},
  };
  const web = new FakeWeb();
  const socket = new FakeSocket();
  return [
    new SlackProbe(home, hub, { web: web.make, socket: socket.make, clock: opts.clock }),
    web,
    socket,
  ];
}

/** A message in a DM, as an `events_api` envelope carries it. */
const dm = (user: string, text: string, extra: Json = {}): Json => ({
  event: { type: "message", channel_type: "im", channel: CHANNEL, user, text, ...extra },
});

/** One envelope in, and the work it started done. */
async function feed(dc: SlackProbe, type: string, payload: Json): Promise<Json | undefined> {
  const ack = dc.event(type, payload);
  await dc.settled();
  return ack;
}

/** Let the followers take what was pushed, then send it. */
async function settle(dc: SlackProbe): Promise<void> {
  await sleep(50);
  await dc.flushAll();
}

function repoProject(dir: string, brain: FakeBrain): Project {
  return personalApp(dir, brain).project;
}

/** A click on a button of the message `7`. */
const press = (action_id: string, extra: Json = {}): Json => ({
  type: "block_actions",
  user: { id: ME },
  trigger_id: "trig",
  channel: { id: CHANNEL },
  container: { channel_id: CHANNEL, message_ts: "7" },
  message: { ts: "7", text: "slip" },
  actions: [{ action_id }],
  ...extra,
});

/** The Reject modal of the slip `key`, submitted with `value`. */
const submit = (key: string, value: string, user = ME): Json => ({
  type: "view_submission",
  user: { id: user },
  view: {
    callback_id: `why${key}`,
    private_metadata: CHANNEL,
    state: { values: { why: { why: { type: "plain_text_input", value } } } },
  },
});

/** The buttons of the last slip posted. */
function slipButtons(rest: FakeWeb): Json[] {
  const m = [...rest.posts()]
    .reverse()
    .find((b) => b.blocks?.[1]?.elements?.[0]?.action_id?.startsWith("a"));
  return (m as Json).blocks[1].elements;
}

test("test_a_slack_dm_is_a_lobby_chat_its_owner_alone_can_use", async () => {
  const dir = tmpDir();
  const brain = new FakeBrain(result("s-route", "", ROUTE), result("s-dev", "**Chào** @everyone"));
  const p = repoProject(dir, brain);
  const [dc, rest] = bridge(dir, p, [ME]);

  await feed(dc, "events_api", dm("U999", "hi"));
  await feed(dc, "events_api", dm("U999", "again"));
  assert.equal(rest.posts().length, 1); // told once
  assert.ok(brain.requests.length === 0);
  assert.ok(rest.posts()[0].text.startsWith("luxebots: I asked the owner of this bot"));
  assert.deepEqual(rest.posts()[0].blocks, [{ type: "markdown", text: rest.posts()[0].text }]);
  assert.equal(rest.posts()[0].channel, CHANNEL);
  assert.deepEqual(
    dc.status().requests.map((r) => [r.id, r.name]),
    [["U999", "name of U999"]],
  );

  // a bot's message, a channel's, an edit of a message and an event of another kind are not for us
  await feed(dc, "events_api", dm(ME, "hi", { bot_id: "B1" }));
  await feed(dc, "events_api", dm(ME, "hi", { channel_type: "channel" }));
  await feed(dc, "events_api", dm(ME, "hi", { subtype: "message_changed" }));
  await feed(dc, "events_api", { event: { type: "reaction_added", user: ME } });
  assert.equal(dc.peek(CHAT), undefined);

  await feed(dc, "events_api", dm(ME, "my key is sk-ant-secret"));
  await feed(dc, "events_api", dm(ME, "here: xoxb-1-secret"));
  await feed(dc, "events_api", dm(ME, "xin chào"));
  const out = dc.peek(CHAT);
  assert.ok(out?.turn);
  await dc.flush(CHAT, out); // the turn has only just started: a live message with a Stop button
  const live = rest.posts().at(-1) as Json;
  assert.deepEqual(live.blocks[1], {
    type: "actions",
    elements: [{ type: "button", text: { type: "plain_text", text: "Stop" }, action_id: "stop" }],
  });
  assert.equal(live.blocks[0].type, "markdown");
  assert.ok(!live.text.includes("sk-ant-secret"));
  await out.turn?.promise;
  await settle(dc);

  // the final reply edits the live message into itself: it shows once, with no button
  const edit = rest.updates().at(-1) as Json;
  assert.equal(edit.ts, rest.ts.get(live));
  assert.ok(edit.text.includes("**Chào** @everyone"), JSON.stringify(rest.calls));
  assert.deepEqual(edit.blocks, [{ type: "markdown", text: edit.text }]);
  assert.equal(rest.posts().filter((m) => m.text.includes("Chào")).length, 0);
  assert.ok(rest.said().includes("not Slack"));
  assert.ok(!JSON.stringify(rest.calls).includes("sk-ant-secret"));
  assert.ok(!JSON.stringify(rest.calls).includes("xoxb-1-secret"));
  const log = p.log.load(CHAT);
  const human = log.find((m) => m.type === "human");
  assert.equal(human?.type === "human" ? human.text : null, "xin chào");
  assert.ok(!JSON.stringify([brain.requests, log]).includes("xoxb-1-secret"));
});

test("test_an_image_is_fetched_with_the_bot_and_a_big_one_is_refused", async () => {
  const dir = tmpDir();
  const p = repoProject(dir, new FakeBrain());
  const [dc, rest] = bridge(dir, p, [ME]);
  const file = (name: string, mimetype: string, size = 10) => ({
    mimetype,
    size,
    url_private_download: `https://files.slack.com/files-pri/T-F/${name}`,
  });
  await feed(
    dc,
    "events_api",
    dm(ME, "", {
      subtype: "file_share",
      files: [file("a.png", "image/png"), file("b.txt", "text/plain")],
    }),
  );
  assert.deepEqual(rest.downloads, ["https://files.slack.com/files-pri/T-F/a.png"]);

  await feed(
    dc,
    "events_api",
    dm(ME, "look", {
      subtype: "file_share",
      files: [file("big.png", "image/png", 6 * 1024 * 1024)],
    }),
  );
  assert.equal(rest.downloads.length, 1); // never fetched
  assert.ok(rest.said().includes("failed: an image of 5 MB at most"));
  assert.ok(dc.error.startsWith("event:"));
});

test("test_a_name_slack_will_not_give_is_the_id_and_the_message_still_runs", async () => {
  const dir = tmpDir();
  const p = repoProject(dir, new FakeBrain());
  const [dc, rest] = bridge(dir, p, [ME]);
  rest.failNames = true;
  await feed(dc, "events_api", dm("U999", "hi"));
  assert.deepEqual(
    dc.status().requests.map((r) => r.name),
    ["U999"],
  );
  assert.ok(rest.said().includes("I asked the owner"));
});

test("test_slash_lux_is_a_command_typed_in_the_dm_and_refused_outside_one", async () => {
  const dir = tmpDir();
  const p = repoProject(dir, new FakeBrain());
  const [dc, rest] = bridge(dir, p, [ME]);
  dc.startPumps();
  rest.dmId = CHANNEL; // the DM with the bot of every user in this test
  const lux = (text: string, channel_id = CHANNEL, user_id = ME): Json => ({
    command: "/lux",
    text,
    channel_id,
    user_id,
    trigger_id: "trig",
  });

  // the ack comes at once, empty: the answer is a message in the DM
  assert.equal(dc.event("slash_commands", lux("approve f1")), undefined);
  await dc.settled();
  await settle(dc);
  assert.ok(rest.said().includes("ran /approve f1"));
  await feed(dc, "slash_commands", lux("")); // /lux alone is /help
  await feed(dc, "slash_commands", lux("/status")); // a slash typed twice is one
  await feed(dc, "slash_commands", lux("echo a &lt; b &amp; <https://x.io|x> <!here>")); // as Slack escapes it
  await settle(dc);
  const said = rest.said();
  assert.ok(said.includes("ran /help") && said.includes("ran /status"));
  assert.ok(said.includes("ran /echo a < b & https://x.io @here"), said);
  // unescaped once: a typed `&lt;b&gt;` reaches the command as the user typed it
  await feed(dc, "slash_commands", lux("echo &amp;lt;b&amp;gt;"));
  await settle(dc);
  assert.ok(rest.said().includes("ran /echo &lt;b&gt;"), rest.said());
  await feed(dc, "slash_commands", lux("stop"));
  await settle(dc);
  assert.ok(rest.said().includes("nothing is running here"));
  assert.equal(
    rest.posts().every((m) => m.channel === CHANNEL),
    true,
  );

  // outside a DM: Slack gets a private answer and nothing runs
  const before = rest.calls.length;
  assert.deepEqual(dc.event("slash_commands", lux("approve f1", "C0CHAN")), {
    response_type: "ephemeral",
    text: "use /lux in a direct message with the bot",
  });
  await dc.settled();
  await settle(dc);
  assert.equal(rest.calls.length, before);

  // a stranger's /lux asks the owner, as a message does
  await feed(dc, "slash_commands", lux("help", CHANNEL, "U999"));
  assert.ok(rest.said().includes("I asked the owner"));
  assert.deepEqual(
    dc.status().requests.map((r) => r.id),
    ["U999"],
  );
});

test("test_commands_and_messages_of_a_chat_run_one_at_a_time_in_order", async () => {
  const dir = tmpDir();
  const p = repoProject(dir, new FakeBrain());
  const ran: string[] = [];
  const gate = Promise.withResolvers<void>();
  const [dc, rest] = bridge(dir, p, [ME], {
    command: async (_p, text) => {
      ran.push(`start ${text}`);
      if (text === "/a") await gate.promise;
      ran.push(`end ${text}`);
    },
  });
  rest.dmId = CHANNEL; // the DM with the bot
  const lux = (text: string): Json => ({ text, channel_id: CHANNEL, user_id: ME });
  dc.event("slash_commands", lux("a"));
  dc.event("slash_commands", lux("b"));
  await sleep(30);
  assert.deepEqual(ran, ["start /a"]); // b waits for a
  gate.resolve();
  await dc.settled();
  assert.deepEqual(ran, ["start /a", "end /a", "start /b", "end /b"]);
});

test("test_the_live_message_is_edited_no_faster_than_every_one_and_a_half_seconds_and_closed", async () => {
  const dir = tmpDir();
  const p = repoProject(dir, new FakeBrain());
  let now = 0;
  const [dc, rest] = bridge(dir, p, [ME], { clock: () => now });
  const out = Object.assign(dc.box(CHAT), { text: "a", live: true });

  await dc.flush(CHAT, out); // opens it
  assert.equal(rest.posts().length, 1);
  out.text = "ab";
  now = 1000;
  await dc.flush(CHAT, out);
  assert.equal(rest.updates().length, 0); // too soon
  now = 1600;
  await dc.flush(CHAT, out);
  assert.equal(rest.updates().length, 1);
  assert.equal(rest.updates()[0].text, "ab");
  assert.equal(rest.updates()[0].channel, CHANNEL);
  assert.equal(rest.updates()[0].ts, rest.ts.get(rest.posts()[0]));
  assert.equal(rest.updates()[0].blocks[1].elements[0].action_id, "stop");
  out.text = "abc";
  now = 2000;
  await dc.flush(CHAT, out);
  assert.equal(rest.updates().length, 1);

  // the turn ends with nothing left to send: the message as it stands, no button
  out.live = false;
  out.text = "";
  await dc.flush(CHAT, out);
  assert.equal(rest.updates().length, 2);
  assert.equal(rest.updates()[1].text, "ab");
  assert.equal(rest.updates()[1].blocks.length, 1);
  await dc.flush(CHAT, out);
  assert.equal(rest.updates().length, 2); // forgotten
  assert.equal(rest.posts().length, 1);
});

test("test_a_failed_preview_edit_is_tried_again", async () => {
  const dir = tmpDir();
  const p = repoProject(dir, new FakeBrain());
  let now = 0;
  const [dc, rest] = bridge(dir, p, [ME], { clock: () => now });
  const out = Object.assign(dc.box(CHAT), { text: "a", live: true });
  await dc.flush(CHAT, out); // opens it
  const call = rest.call.bind(rest);
  let failing = true;
  rest.call = async (method, params) => {
    if (method === "chat.update" && failing) throw new OSError("Slack unreachable: down");
    return call(method, params);
  };
  out.text = "ab";
  now = 2000;
  await dc.flush(CHAT, out); // the edit fails
  assert.equal(rest.updates().length, 0);
  assert.ok(dc.error.startsWith("send:"));
  failing = false;
  now = 2100; // less than 1.5 s later, but the tail never went out
  await dc.flush(CHAT, out);
  assert.equal(rest.updates().at(-1)?.text, "ab");
});

test("test_a_gate_slip_is_answered_with_its_buttons_and_a_modal", async () => {
  const dir = tmpDir();
  const brain = new FakeBrain(
    result("s-ba", "", SPEC),
    result("s-plan", "", PLAN),
    result("s-plan2", "", PLAN),
  );
  const p = repoProject(dir, brain);
  const [dc, rest] = bridge(dir, p, [ME]);
  dc.startPumps();
  const fid = await p.orch.startFeature("build a login API", { chat: CHAT });
  await p.orch.waitIdle();
  await settle(dc);
  const click = (payload: Json) => feed(dc, "interactive", payload);

  const slipPost = rest.posts().at(-1) as Json;
  assert.ok(slipPost.text.includes(`Gate \`spec\` · ${fid}`));
  assert.equal(slipPost.blocks[0].text, slipPost.text);
  const [approve, reject] = slipButtons(rest);
  assert.equal(approve.style, "primary");
  assert.equal(reject.style, "danger");
  assert.equal(approve.text.text, "Approve");
  assert.equal(reject.text.text, "Reject");

  // a stranger's press does nothing but a private "not allowed"
  await click(press(approve.action_id, { user: { id: "U999" } }));
  assert.deepEqual(rest.ephemerals().at(-1), {
    channel: CHANNEL,
    user: "U999",
    text: "not allowed",
  });
  assert.equal(p.orch.feature(fid).state, State.SPEC_GATE);
  assert.equal(rest.updates().length, 0);

  // Approve: the buttons go first, then the gate is decided
  assert.equal(await click(press(approve.action_id)), undefined);
  const gone = rest.updates().at(-1) as Json;
  assert.deepEqual(gone, {
    channel: CHANNEL,
    ts: rest.ts.get(slipPost),
    text: slipPost.text,
    blocks: [{ type: "markdown", text: slipPost.text }],
  });
  const updates = rest.updates().length;
  await click(press(approve.action_id)); // again: the buttons go once more, nothing else happens
  assert.equal(rest.updates().length, updates + 1);
  assert.equal(rest.ephemerals().length, 1);
  await p.orch.waitIdle();
  await settle(dc);
  assert.equal(p.orch.feature(fid).state, State.PLAN_GATE);
  assert.ok(rest.said().includes("spec approved"));
  assert.ok((rest.posts().at(-1) as Json).text.includes(`Gate \`plan\` · ${fid}`));

  // Reject opens a modal; a closed modal leaves the buttons working
  const [, reject2] = slipButtons(rest);
  const key = reject2.action_id.slice(1);
  await click(press(reject2.action_id));
  const open = rest.to("views.open").at(-1) as Json;
  assert.equal(open.trigger_id, "trig");
  assert.equal(open.view.type, "modal");
  assert.equal(open.view.callback_id, `why${key}`);
  assert.equal(open.view.private_metadata, CHANNEL);
  assert.equal(open.view.title.text, "Reject the plan");
  const input = open.view.blocks[0];
  assert.equal(input.block_id, "why");
  assert.equal(input.label.text, "What should change?");
  assert.deepEqual(input.element, { type: "plain_text_input", action_id: "why", multiline: true });
  await click(press(reject2.action_id));
  assert.equal(rest.to("views.open").length, 2);
  assert.equal(p.orch.feature(fid).state, State.PLAN_GATE);
  assert.equal(
    await click({ type: "view_closed", user: { id: ME }, view: { callback_id: `why${key}` } }),
    undefined,
  );
  assert.equal(p.orch.feature(fid).state, State.PLAN_GATE);

  assert.equal(await feed(dc, "interactive", submit(key, "add logout")), undefined);
  await p.orch.waitIdle();
  await settle(dc);
  assert.ok(brain.requests.at(-1)?.instruction.includes("add logout")); // the tech-lead replans with it
  assert.ok(rest.said().includes("plan rejected: add logout"));
  assert.deepEqual(
    (rest.updates().at(-1) as Json).blocks.map((b: Json) => b.type),
    ["markdown"], // the slip's buttons are gone
  );
  await feed(dc, "interactive", submit(key, "again")); // a second submit decides nothing more
  assert.equal(brain.requests.filter((r) => r.instruction.includes("again")).length, 0);

  // a slip from before a restart: told so, only to the user, and its buttons go
  const old = rest.updates().length;
  await click(press(`a${"0".repeat(8)}`));
  const notice = rest.ephemerals().at(-1) as Json;
  assert.equal(notice.user, ME);
  assert.equal(
    notice.text,
    "This slip is from before a restart: /lux approve or /lux reject <what to change> answers what waits now.",
  );
  assert.equal(notice.channel, CHANNEL);
  const stripped = rest.updates().at(-1) as Json;
  assert.equal(rest.updates().length, old + 1);
  assert.deepEqual(
    [stripped.channel, stripped.ts, stripped.text, stripped.blocks.length],
    [CHANNEL, "7", "slip", 1],
  );
});

test("test_a_key_in_the_reject_modal_decides_nothing_and_keeps_the_slip", async () => {
  const dir = tmpDir();
  const brain = new FakeBrain(result("s-ba", "", SPEC), result("s-plan", "", PLAN));
  const p = repoProject(dir, brain);
  const [dc, rest] = bridge(dir, p, [ME]);
  dc.startPumps();
  const fid = await p.orch.startFeature("build a login API", { chat: CHAT });
  await p.orch.waitIdle();
  await settle(dc);
  const key = slipButtons(rest)[1].action_id.slice(1);

  const requests = brain.requests.length;
  const errors = (value: string) => dc.event("interactive", submit(key, value));
  assert.deepEqual(errors("use sk-ant-secret-key please"), {
    response_action: "errors",
    errors: {
      why: "luxebots: /login, /code and keys go in the web UI, not Slack: it would keep it on its servers.",
    },
  });
  assert.equal(
    (errors("my token is xoxb-1-abc") as Json).errors.why,
    "luxebots: Slack tokens go in the web UI (Settings), not Slack: it would keep it on its servers.",
  );
  await dc.settled();
  assert.equal(p.orch.feature(fid).state, State.SPEC_GATE);
  await p.orch.waitIdle();
  await settle(dc);
  assert.equal(brain.requests.length, requests);
  assert.equal(rest.updates().length, 0); // the slip and its buttons are untouched
  const seen = JSON.stringify([brain.requests, p.log.load(fid), p.log.load(CHAT), rest.calls]);
  assert.ok(!seen.includes("sk-ant-secret") && !seen.includes("xoxb-1-abc"));

  // Approve still decides it
  await feed(dc, "interactive", press(`a${key}`));
  await p.orch.waitIdle();
  assert.equal(p.orch.feature(fid).state, State.PLAN_GATE);
});

test("test_the_stop_button_cancels_the_running_turn_of_an_allowed_user_only", async () => {
  const dir = tmpDir();
  const p = repoProject(dir, new FakeBrain());
  const [dc, rest] = bridge(dir, p, [ME]);
  let aborted = 0;
  // a turn handle with only what `stop` touches
  const turn = { done: false, abort: () => aborted++ } as unknown as Out["turn"];
  dc.box(CHAT).turn = turn;
  await feed(dc, "interactive", press("stop", { user: { id: "U999" } }));
  assert.equal(aborted, 0);
  assert.equal(rest.ephemerals().at(-1)?.text, "not allowed");
  await feed(dc, "interactive", press("stop"));
  assert.equal(aborted, 1);
});

test("test_a_click_runs_while_a_message_is_still_being_handled", async () => {
  const dir = tmpDir();
  const p = repoProject(dir, new FakeBrain());
  const [dc, rest] = bridge(dir, p, [ME]);
  const release = Promise.withResolvers<Uint8Array>();
  rest.download = () => release.promise; // a file that is slow to come
  let aborted = 0;
  dc.box(CHAT).turn = { done: false, abort: () => aborted++ } as unknown as Out["turn"];
  const image = {
    mimetype: "image/png",
    size: 1,
    url_private_download: "https://files.slack.com/a.png",
  };
  const ack = dc.event("events_api", dm(ME, "", { subtype: "file_share", files: [image] }));
  assert.equal(ack, undefined); // acked at once, the work goes on
  dc.event("interactive", press("stop"));
  await sleep(20);
  assert.equal(aborted, 1); // the Stop press was handled while the file was still coming
  release.resolve(new Uint8Array([1]));
  await dc.settled();
});

test("test_a_failed_edit_leaves_the_slip_and_a_second_click_decides_once", async () => {
  const dir = tmpDir();
  const p = repoProject(dir, new FakeBrain());
  const decided: [string, boolean][] = [];
  p.orch.decide = (async (fid: string, approved: boolean) => {
    decided.push([fid, approved]);
    return "done";
  }) as typeof p.orch.decide;
  const [dc, rest] = bridge(dir, p, [ME]);
  const ask = {
    type: "ask" as const,
    kind: "gate" as const,
    key: "gate:spec:",
    channel: "f1",
    gate: "spec",
    text: "t",
    task_id: null,
  };
  const out = Object.assign(dc.box(CHAT), { slips: [[p, ask]] as Out["slips"] });
  await dc.flush(CHAT, out);
  const approve = slipButtons(rest)[0].action_id;

  const call = rest.call.bind(rest);
  let failing = true;
  rest.call = async (method, params) => {
    if (failing && method === "chat.update") throw new OSError("Slack unreachable: late");
    return call(method, params);
  };
  await feed(dc, "interactive", press(approve));
  assert.equal(decided.length, 0); // not edited: not decided, and the key is not burned
  assert.ok(dc.error.startsWith("event:"));
  failing = false;
  dc.event("interactive", press(approve));
  dc.event("interactive", press(approve)); // two quick clicks
  await dc.settled();
  assert.deepEqual(decided, [["f1", true]]);
});

test("test_every_interaction_is_answered_and_what_is_not_ours_runs_nothing", async () => {
  const dir = tmpDir();
  const p = repoProject(dir, new FakeBrain());
  const [dc, rest] = bridge(dir, p, [ME]);
  const events: [string, Json][] = [
    ["interactive", press("zzz")], // an id we never made
    ["interactive", press("a")], // too short to be a slip's
    ["interactive", { type: "view_submission", user: { id: ME }, view: { callback_id: "other" } }],
    ["interactive", { type: "shortcut", user: { id: ME } }],
    ["unknown_type", {}],
  ];
  for (const [type, payload] of events) assert.equal(await feed(dc, type, payload), undefined);
  assert.equal(rest.calls.length, 0);
});

test("test_a_report_goes_to_the_dm_of_an_allowed_user", async () => {
  const dir = tmpDir();
  const p = repoProject(dir, new FakeBrain());
  const [dc, rest] = bridge(dir, p, [ME]);
  dc.startPumps();
  await p.channels.notify(INBOX_CHAT, "daily digest · 3 mails");
  await settle(dc);
  assert.deepEqual(rest.to("conversations.open"), [{ users: ME }]);
  const post = rest.posts().find((m) => m.channel === "D0DM9");
  assert.ok(post?.text.endsWith("daily digest · 3 mails\n"));
  await p.channels.notify(INBOX_CHAT, "again");
  await settle(dc);
  assert.equal(rest.to("conversations.open").length, 1); // the DM is remembered
});

test("test_a_token_change_makes_the_next_report_open_a_dm_of_the_new_bot", async () => {
  const dir = tmpDir();
  const p = repoProject(dir, new FakeBrain());
  const [dc, rest] = bridge(dir, p, [ME]);
  dc.startPumps();
  await p.channels.notify(INBOX_CHAT, "first");
  await settle(dc);
  assert.equal(rest.to("conversations.open").length, 1);

  rest.dmId = "D0DM10"; // the new bot's DM is another channel
  await dc.command("token xapp-2-A2 xoxb-2-good");
  await p.channels.notify(INBOX_CHAT, "second");
  await settle(dc);
  assert.equal(rest.to("conversations.open").length, 2);
  assert.ok(rest.posts().some((m) => m.channel === "D0DM10"));

  rest.dmId = "D0DM11"; // a disconnect and a connect again: another bot's DM again
  await dc.command("disconnect");
  await dc.command("token xapp-3-A3 xoxb-3-good");
  await p.channels.notify(INBOX_CHAT, "third");
  await settle(dc);
  assert.ok(rest.posts().some((m) => m.channel === "D0DM11"));
});

function bare(dir: string, secrets?: Secrets): [SlackChat, FakeWeb, FakeSocket] {
  const hub: Hub = {
    current: () => {
      throw new Error("unused");
    },
    projects: () => [],
    command: async () => {},
    known: () => [],
    switch: () => {},
    loggedIn: async () => true,
    changed: () => {},
  };
  const web = new FakeWeb();
  const socket = new FakeSocket();
  return [new SlackChat(dir, hub, { web: web.make, socket: socket.make, secrets }), web, socket];
}

test("test_the_slack_command_wants_both_tokens_checks_each_and_never_echoes_them", async () => {
  const dir = tmpDir();
  const [dc] = bare(dir);
  const none = await dc.command("");
  assert.ok(
    none.includes("slack-app-manifest.json") && none.includes("xapp-") && none.includes("xoxb-"),
  );

  const note = async (arg: string) => await dc.command(arg);
  assert.equal(
    await note("token xapp-1-good"),
    "token refused: missing the bot token (xoxb-…): both tokens are needed",
  );
  assert.equal(
    await note("token xoxb-1-good"),
    "token refused: missing the app-level token (xapp-…): both tokens are needed",
  );
  assert.ok(
    (await note("token nonsense")).includes("the app-level token (xapp-…) and the bot token"),
  );
  assert.ok((await note("token a b c")).startsWith("usage: /slack")); // three words are none of ours

  const bot = await note("token xapp-1-good xoxb-bad");
  assert.ok(bot.includes("refused") && bot.includes("bot token: Slack answered invalid_auth"));
  assert.ok(!bot.includes("xoxb-bad") && !bot.includes("xapp-1-good"));
  const app = await note("token xapp-bad xoxb-1-good");
  assert.ok(app.includes("app-level token: Slack answered invalid_auth"));
  assert.ok(!app.includes("xapp-bad") && !app.includes("xoxb-1-good"));
  assert.ok(!dc.status().connected);

  // either order
  const said = await note("token xoxb-1-good xapp-1-good");
  assert.ok(said.startsWith("connected as @crewbot."));
  assert.ok(said.includes("https://slack.com/app_redirect?app=A1&team=T1"));
  assert.ok(said.includes("Messages tab") && said.includes("/slack allow <member id>"));
  assert.ok(!said.includes("xoxb-1-good") && !said.includes("xapp-1-good"));
  await note("allow U123ABC");
  await note("allow W9ZZ");
  await note("allow U7");
  await note("deny U7");
  await note("allow u123abc"); // not an id: ids are capitals and digits
  await note("allow 12345");
  const saved = JSON.parse(readFileSync(path.join(dir, "slack.json"), "utf-8"));
  assert.ok(!("token" in saved)); // the tokens are in the store, not in the bot's file
  const kept = Secrets.in(dir);
  assert.deepEqual(
    [kept.get("slack.app_token"), kept.get("slack.bot_token")],
    ["xapp-1-good", "xoxb-1-good"],
  );
  assert.deepEqual(saved.allow, ["U123ABC", "W9ZZ"]);
  const status = JSON.stringify(dc.status()) + (await note(""));
  assert.ok(!status.includes("xoxb-1-good") && !status.includes("xapp-1-good"));
  assert.ok(status.includes("Slack @crewbot: on, for U123ABC, W9ZZ"), status);
});

test("test_a_new_token_answers_with_the_link_and_the_steps_and_a_failed_link_keeps_the_token", async () => {
  const dir = tmpDir();
  const [dc, web] = bare(dir);
  const said = await dc.command("token xapp-1-good xoxb-1-good");
  assert.ok(said.includes("Open https://slack.com/app_redirect?app=A1&team=T1"));
  assert.ok((await dc.command("")).includes("To reach it"));
  assert.equal(dc.status().link, "https://slack.com/app_redirect?app=A1&team=T1");

  web.noApp = true; // `bots.info` fails: the token is kept, the steps come without the link
  const link = await dc.command("token xapp-2-good xoxb-2-good");
  assert.ok(!link.includes("app_redirect") && link.includes("Messages tab"));
  assert.equal(dc.status().link, "");
  const kept = Secrets.in(dir);
  assert.deepEqual(
    [kept.get("slack.app_token"), kept.get("slack.bot_token")],
    ["xapp-2-good", "xoxb-2-good"],
  );
});

test("test_the_two_slack_tokens_are_followed_together_once_both_are_in_the_store", async () => {
  const dir = tmpDir();
  const secrets = Secrets.in(dir);
  const [dc, , socket] = bare(dir, secrets);
  const stop = new AbortController();
  const server = dc.run(stop.signal);
  try {
    secrets.set("slack.bot_token", "xoxb-1-good"); // one of two: nothing to connect with
    await dc.adopted();
    assert.equal(dc.status().connected, false);

    secrets.set("slack.app_token", "xapp-1-good");
    await dc.adopted();
    assert.deepEqual([dc.status().connected, dc.status().name], [true, "crewbot"]);
    for (let i = 0; i < 40 && socket.appTokens.length < 1; i++) await sleep(50);
    assert.deepEqual(socket.appTokens, ["xapp-1-good"]);

    secrets.drop("slack.app_token"); // either one missing stops the bot
    await dc.adopted();
    assert.equal(dc.status().connected, false);
    assert.equal(secrets.get("slack.bot_token"), "xoxb-1-good"); // the other stays kept

    // what `/slack token` writes is both tokens in one write: one connection, not two
    await dc.command("token xapp-2-good xoxb-2-good");
    await dc.adopted();
    for (let i = 0; i < 40 && socket.appTokens.length < 2; i++) await sleep(50);
    assert.deepEqual(socket.appTokens, ["xapp-1-good", "xapp-2-good"]);
  } finally {
    stop.abort();
    await server;
  }
});

test("test_the_socket_feeds_the_bot_with_the_app_token_and_stopping_the_server_closes_it", async () => {
  const dir = tmpDir();
  const brain = new FakeBrain(result("s-route", "", ROUTE), result("s-dev", "xong"));
  const p = repoProject(dir, brain);
  // the tokens saved in the other order: the app-level one still opens the socket
  const [dc, rest, socket] = bridge(dir, p, [ME], { tokens: "xoxb-1-good xapp-1-A0APP-good" });
  const stop = new AbortController();
  const server = dc.run(stop.signal);
  await sleep(20);
  assert.equal(socket.made, 1);
  assert.deepEqual(socket.appTokens, ["xapp-1-A0APP-good"]);
  assert.equal(socket.feed?.("events_api", dm(ME, "sửa lỗi đăng nhập")), undefined);
  for (let i = 0; i < 100; i++) {
    // the outbox is sent once a second
    await sleep(50);
    if (JSON.stringify(rest.calls).includes("xong")) break;
  }
  assert.ok(JSON.stringify(rest.calls).includes("xong"), dc.error);

  // a new token: the old session ends and a new one opens
  await dc.command("token xapp-2-good xoxb-2-good");
  for (let i = 0; i < 40 && socket.made < 2; i++) await sleep(50);
  assert.equal(socket.made, 2);
  assert.equal(socket.closed, 1);
  assert.equal(socket.appTokens[1], "xapp-2-good");

  const t = Date.now();
  stop.abort();
  await server;
  assert.ok(Date.now() - t < 1000);
  assert.equal(socket.closed, 2);
});

test("test_a_refused_app_token_is_reported_and_the_socket_is_not_retried", async () => {
  const dir = tmpDir();
  const p = repoProject(dir, new FakeBrain());
  const [dc, , socket] = bridge(dir, p, [ME]);
  socket.failWith = "Slack answered invalid_auth";
  const stop = new AbortController();
  const server = dc.run(stop.signal);
  await sleep(100);
  assert.equal(socket.made, 1);
  assert.ok(dc.error.startsWith("gateway: Slack answered invalid_auth"));
  assert.ok((await dc.command("")).includes("last error: gateway:"));
  await sleep(2300);
  assert.equal(socket.made, 1); // no endless retries
  const t = Date.now();
  stop.abort();
  await server;
  assert.ok(Date.now() - t < 1000);
});

test("test_a_socket_drop_shows_in_the_command_and_a_token_change_still_opens_a_session", async () => {
  const dir = tmpDir();
  const p = repoProject(dir, new FakeBrain());
  const [dc, , socket] = bridge(dir, p, [ME]);
  const stop = new AbortController();
  const server = dc.run(stop.signal);
  await sleep(20);
  (socket.last as Session).error = "closed 1006, reconnecting";
  await sleep(650);
  assert.ok((await dc.command("")).includes("gateway: closed 1006, reconnecting"));
  (socket.last as Session).error = ""; // connected again
  await sleep(650);
  assert.ok(!(await dc.command("")).includes("gateway"));

  // a token change while a drop is being retried: the new session opens (not a refused token)
  (socket.last as Session).error = "closed 1006, reconnecting";
  await dc.command("token xapp-2-good xoxb-2-good");
  for (let i = 0; i < 40 && socket.made < 2; i++) await sleep(50);
  assert.equal(socket.made, 2);
  assert.ok(!dc.error.startsWith("gateway: closed"));
  stop.abort();
  await server;
});

test("test_a_send_error_during_a_socket_reconnect_still_shows", async () => {
  const dir = tmpDir();
  const p = repoProject(dir, new FakeBrain());
  const [dc, rest, socket] = bridge(dir, p, [ME]);
  const stop = new AbortController();
  const server = dc.run(stop.signal);
  await sleep(20);
  await feed(dc, "events_api", dm("U999", "let me in"));
  rest.failPosts = true;
  await dc.command("allow U999"); // the "you're in" message cannot be sent
  assert.ok(dc.error.startsWith("send: "), dc.error);
  (socket.last as Session).error = "closed 1006, reconnecting";
  await sleep(650); // the watch looks at the socket
  assert.ok(dc.error.startsWith("send: "), dc.error);
  (socket.last as Session).error = ""; // connected again: the send error is not the socket's to clear
  await sleep(650);
  assert.ok(dc.error.startsWith("send: "), dc.error);
  stop.abort();
  await server;
});

test("test_a_modal_submitted_after_a_restart_or_by_a_stranger_decides_nothing", async () => {
  const dir = tmpDir();
  const p = repoProject(dir, new FakeBrain());
  const [dc, rest] = bridge(dir, p, [ME]);
  assert.equal(await feed(dc, "interactive", submit("0".repeat(8), "why not")), undefined);
  const notice = rest.ephemerals().at(-1) as Json;
  assert.deepEqual([notice.channel, notice.user], [CHANNEL, ME]);
  assert.ok(notice.text.startsWith("This slip is from before a restart"));
  assert.equal(await feed(dc, "interactive", submit("0".repeat(8), "why not", "U999")), undefined);
  assert.deepEqual(rest.ephemerals().at(-1), {
    channel: CHANNEL,
    user: "U999",
    text: "not allowed",
  });
  assert.equal(rest.ephemerals().length, 2);
  assert.equal(rest.updates().length, 0);
});

test("test_a_lux_from_a_dm_that_is_not_the_bots_runs_nothing_and_answers_through_its_response_url", async () => {
  const dir = tmpDir();
  const p = repoProject(dir, new FakeBrain());
  const ran: string[] = [];
  const [dc, rest] = bridge(dir, p, [ME], {
    command: async (_p, text) => void ran.push(text),
  });
  rest.dmOf[ME] = "D0BOT"; // the DM of ME with the bot
  const url = "https://hooks.slack.com/commands/T1/1/abc";
  const lux = (channel_id: string, user_id = ME): Json => ({
    text: "approve f1",
    channel_id,
    user_id,
    response_url: url,
  });

  // a DM between two colleagues: acked at once, then refused where the bot cannot post
  assert.equal(dc.event("slash_commands", lux("D0COLLEAGUE")), undefined);
  await dc.settled();
  assert.deepEqual(ran, []);
  assert.deepEqual(rest.responses, [
    [url, { response_type: "ephemeral", text: "use /lux in a direct message with the bot" }],
  ]);
  assert.equal(rest.posts().length, 0);
  assert.equal(dc.peek("slack:D0COLLEAGUE"), undefined); // no chat was opened for it

  // the DM with the bot still runs it
  await feed(dc, "slash_commands", lux("D0BOT"));
  assert.deepEqual(ran, ["/approve f1"]);
  assert.equal(rest.responses.length, 1);
  assert.deepEqual(rest.to("conversations.open"), [{ users: ME }]); // asked once, then remembered

  // a DM seen in a message of that user is known without asking
  await feed(dc, "events_api", dm("U0TWO", "hi", { channel: "D0TWO" })); // a stranger: asked, nothing runs
  await feed(dc, "slash_commands", lux("D0TWO", "U0TWO"));
  await feed(dc, "slash_commands", lux("D0COLLEAGUE", "U0TWO"));
  assert.equal(rest.to("conversations.open").length, 1);
  assert.equal(rest.responses.length, 2); // refused in the other DM, not in its own
});

test("test_a_command_that_throws_before_its_ack_is_recorded_and_shows_in_the_command", async () => {
  const dir = tmpDir();
  const p = repoProject(dir, new FakeBrain());
  const [dc] = bridge(dir, p, [ME]);
  assert.equal(dc.event("interactive", null as unknown as Json), undefined); // acked all the same
  assert.ok(dc.error.startsWith("event: "), dc.error);
  assert.ok((await dc.command("")).includes("last error: event: "));
});

test("test_a_decided_slip_is_forgotten_and_a_new_token_clears_what_is_kept", async () => {
  const dir = tmpDir();
  const p = repoProject(dir, new FakeBrain());
  p.orch.decide = (async () => "done") as typeof p.orch.decide;
  const [dc, rest] = bridge(dir, p, [ME]);
  const ask = {
    type: "ask" as const,
    kind: "gate" as const,
    key: "gate:spec:",
    channel: "f1",
    gate: "spec",
    text: "t",
    task_id: null,
  };
  const out = Object.assign(dc.box(CHAT), { slips: [[p, ask]] as Out["slips"] });
  await dc.flush(CHAT, out);
  assert.deepEqual(dc.held(), [1, 0]); // its message is kept while it waits
  await feed(dc, "interactive", press(slipButtons(rest)[0].action_id));
  assert.deepEqual(dc.held(), [0, 1]); // decided: the message goes, the key stays

  rest.botId = "B2"; // tokens of another bot
  await dc.command("token xapp-2-good xoxb-2-good");
  assert.deepEqual(dc.held(), [0, 0]);
  dc.markAnswered("k");
  await dc.command("disconnect");
  assert.deepEqual(dc.held(), [0, 0]);

  // the keys kept are the last 200
  for (let i = 0; i < 250; i++) dc.markAnswered(`k${i}`);
  assert.deepEqual(dc.held(), [0, 200]);
});

test("test_the_same_bot_reconnected_keeps_its_open_slips_and_their_messages", async () => {
  const dir = tmpDir();
  const p = repoProject(dir, new FakeBrain());
  const decided: [string, boolean][] = [];
  p.orch.decide = (async (fid: string, approved: boolean) => {
    decided.push([fid, approved]);
    return "done";
  }) as typeof p.orch.decide;
  const [dc, rest] = bridge(dir, p, [ME]);
  await dc.command("token xapp-1-good xoxb-1-good"); // the bot is known now
  const ask = (fid: string) => ({
    type: "ask" as const,
    kind: "gate" as const,
    key: "gate:spec:",
    channel: fid,
    gate: "spec",
    text: "t",
    task_id: null,
  });
  const out = Object.assign(dc.box(CHAT), { slips: [[p, ask("f1")]] as Out["slips"] });
  await dc.flush(CHAT, out);
  const first = slipButtons(rest)[0].action_id;
  await feed(dc, "interactive", press(first)); // f1 is decided before the reconnect
  out.slips.push(...([[p, ask("f2")]] as Out["slips"]));
  await dc.flush(CHAT, out);
  const open = slipButtons(rest)[0].action_id; // f2 is open
  assert.deepEqual(dc.held(), [1, 1]);

  // the same tokens pasted again, then the app-level one rotated: the same bot
  await dc.command("token xapp-1-good xoxb-1-good");
  await dc.command("token xapp-9-rotated xoxb-1-good");
  assert.deepEqual(dc.held(), [1, 1]);

  const updates = rest.updates().length;
  await feed(dc, "interactive", press(open));
  assert.deepEqual(decided, [
    ["f1", true],
    ["f2", true],
  ]);
  const gone = rest.updates().at(-1) as Json; // the buttons of the open slip went
  assert.equal(rest.updates().length, updates + 1);
  assert.equal(gone.ts, rest.ts.get(rest.posts().at(-1) as Json));
  assert.deepEqual(gone.blocks, [{ type: "markdown", text: gone.text }]);
  assert.equal(rest.ephemerals().length, 0);

  // a click on the slip decided before the reconnect is not "from before a restart"
  await feed(dc, "interactive", press(first));
  assert.equal(rest.ephemerals().length, 0);

  // another bot: its slips are gone, and a late click says so
  rest.botId = "B2";
  await dc.command("token xapp-2-good xoxb-2-good");
  assert.deepEqual(dc.held(), [0, 0]);
  await feed(dc, "interactive", press(first));
  assert.equal(rest.ephemerals().length, 1);
});

/** The slips posted so far: each one's text and its buttons (label, style, id). */
const slipsOf = (rest: FakeWeb) =>
  rest
    .posts()
    .filter((m) => m.blocks?.[1]?.elements?.[0]?.action_id)
    .map((m) => ({
      text: m.text as string,
      buttons: m.blocks[1].elements.map((b: Json) => ({
        label: b.text.text as string,
        style: b.style as string | undefined,
        id: b.action_id as string,
      })),
    }));

test("test_a_tool_slip_has_three_buttons_and_each_answers_its_call", async () => {
  const { dir, project: p, brain, turn } = handApp("always-ask");
  const [dc, rest] = bridge(dir, p, [ME]);
  dc.startPumps();
  brain.plan = [BASH, ["Bash", { command: "ls" }], EDIT];
  const done = await turn(CHAT);
  await settle(dc);
  const [bash, , edit] = slipsOf(rest);
  assert.ok(bash.text.includes("Allow Bash?") && bash.text.includes("npm test"), bash.text);
  assert.ok(!bash.text.includes("Gate"), bash.text);
  assert.deepEqual(
    bash.buttons.map((b: Json) => [b.label, b.style]),
    [
      ["Approve", "primary"],
      ["Approve Bash for this chat", undefined],
      ["Deny", "danger"],
    ],
  );
  await feed(dc, "interactive", press(bash.buttons[1].id));
  await feed(dc, "interactive", press(edit.buttons[2].id));
  await done.promise;
  assert.deepEqual(brain.told, [null, null, "the human denied it"]);
  await settle(dc);
  assert.ok(rest.said().includes("approved Bash for this chat"), rest.said());
  assert.ok(rest.said().includes("denied Edit"), rest.said());
});

test("test_a_change_slip_is_rejected_through_the_modal_and_the_developer_goes_back", async () => {
  const { dir, repo, project: p, brain, turn } = handApp();
  writeFileSync(path.join(repo, "a.txt"), "old");
  const [dc, rest] = bridge(dir, p, [ME]);
  dc.startPumps();
  brain.writes = { "a.txt": "new" };
  await (await turn(CHAT)).promise;
  await settle(dc);
  const [change] = slipsOf(rest);
  assert.ok(change.text.includes("Change #1: 1 file"), change.text);
  assert.deepEqual(
    change.buttons.map((b: Json) => b.label),
    ["Approve", "Reject"],
  );
  const key = change.buttons[1].id.slice(1);
  await feed(dc, "interactive", press(change.buttons[1].id));
  const open = rest.to("views.open").at(-1) as Json;
  assert.equal(open.view.title.text, "Reject the change");
  assert.equal(open.view.callback_id, `why${key}`);
  await feed(dc, "interactive", submit(key, "keep the old one"));
  assert.equal(readFileSync(path.join(repo, "a.txt"), "utf-8"), "old");
  await until(() => brain.asked.length === 2);
  assert.ok(brain.asked[1]?.includes("keep the old one"), brain.asked.join("\n"));
  await settle(dc);
  assert.ok(rest.said().includes("change #1 rejected: keep the old one"), rest.said());
});

test("test_a_message_typed_while_a_tool_call_waits_denies_it_and_steers", async () => {
  const { dir, project: p, brain, turn } = handApp("always-ask");
  const [dc] = bridge(dir, p, [ME]);
  brain.plan = [BASH];
  brain.hear = true;
  const done = await turn(CHAT);
  await feed(dc, "events_api", dm(ME, "use lint instead"));
  await done.promise;
  assert.deepEqual(brain.told, ["the human sent a message instead: use lint instead"]);
  assert.deepEqual(brain.heard, ["use lint instead"]);
});

test("test_a_bridge_that_first_follows_a_project_is_put_the_slips_already_waiting", async () => {
  const { dir, project: p, brain, turn } = handApp("always-ask");
  brain.plan = [BASH];
  const done = await turn(CHAT);
  const [dc, rest] = bridge(dir, p, [ME]);
  dc.startPumps();
  await settle(dc);
  const [call] = slipsOf(rest);
  assert.ok(call.text.includes("Allow Bash?"), call.text);
  await feed(dc, "interactive", press(call.buttons[0].id));
  await done.promise;
  assert.deepEqual(brain.told, [null]);
});

test("test_the_old_buttons_of_a_withdrawn_change_slip_do_not_approve_the_bigger_change_put_up_again", async () => {
  const { dir, repo, project: p, brain, turn } = handApp();
  writeFileSync(path.join(repo, "a.txt"), "old");
  const [dc, rest] = bridge(dir, p, [ME]);
  dc.startPumps();
  brain.writes = { "a.txt": "new" };
  await (await turn(CHAT)).promise;
  await settle(dc);
  const [first] = slipsOf(rest);
  brain.writes = { "b.txt": "b" };
  await (await turn(CHAT)).promise; // the slip is withdrawn, then put up again with two files
  await settle(dc);
  assert.ok(slipsOf(rest).at(-1)?.text.includes("Change #1: 2 files"), rest.said());
  await feed(dc, "interactive", press(first.buttons[0].id));
  assert.equal(rest.ephemerals().length, 0); // answered already, not a restart's slip
  assert.equal(waiting(p, "change").length, 1);
  await feed(dc, "interactive", press(slipsOf(rest).at(-1)?.buttons[0].id ?? ""));
  await settle(dc);
  assert.ok(rest.said().includes("change #1 approved"), rest.said());
});

test("test_a_reject_reason_typed_in_a_modal_for_a_withdrawn_slip_is_answered_not_dropped", async () => {
  const { dir, repo, project: p, brain, turn } = handApp();
  writeFileSync(path.join(repo, "a.txt"), "old");
  const [dc, rest] = bridge(dir, p, [ME]);
  dc.startPumps();
  brain.writes = { "a.txt": "new" };
  await (await turn(CHAT)).promise;
  await settle(dc);
  const [first] = slipsOf(rest);
  const key = first.buttons[1].id.slice(1);
  await feed(dc, "interactive", press(first.buttons[1].id)); // Reject opens the modal
  brain.writes = { "b.txt": "b" };
  await (await turn(CHAT)).promise; // meanwhile a new turn withdraws the slip
  await settle(dc);
  const ack = await feed(dc, "interactive", submit(key, "keep the old one"));
  assert.deepEqual(ack, {
    response_action: "errors",
    errors: {
      why: "that slip is not waiting any more; /lux approve or /lux reject answers what waits now",
    },
  });
  assert.equal(waiting(p, "change").length, 1);
  assert.equal(brain.asked.length, 2); // the reason did not send the developer back
});

const MEMBER = "U0MEMBER1";
const MEMBER_DM = "D0MEM";
const OWNER_ONLY = "only the owner of this bot answers this, in the web UI";

/** The lobby's `say` answered with `turns`, one for each call; the seats it was asked with. */
function lending(p: Project, turns: Handle<void>[]): unknown[] {
  const seats: unknown[] = [];
  mock.method(p.lobby, "say", (_text: string, opts?: { seat?: string }) => {
    seats.push(opts?.seat ?? null);
    return turns.shift() ?? spawn(async () => {});
  });
  return seats;
}

test("test_a_member_dm_is_a_members_and_takes_only_stop", async (t) => {
  const p = repoProject(tmpDir(), new FakeBrain());
  const long = spawn((signal) => sleep(60_000, signal));
  t.after(() => long.abort());
  const seats = lending(p, [spawn(async () => {}), spawn(async () => {}), long]);
  const [dc, rest] = bridge(tmpDir(), p, [ME, MEMBER]);
  dc.startPumps();
  rest.dmOf[MEMBER] = MEMBER_DM;
  rest.dmOf[ME] = CHANNEL;
  await feed(dc, "events_api", dm(MEMBER, "add a button", { channel: MEMBER_DM }));
  await feed(dc, "events_api", dm(ME, "and a link"));
  assert.deepEqual(seats, ["member", null]);

  const lux = (text: string, channel_id: string, user_id: string): Json => ({
    command: "/lux",
    text,
    channel_id,
    user_id,
    trigger_id: "trig",
  });
  await feed(dc, "slash_commands", lux("settings", MEMBER_DM, MEMBER));
  await feed(dc, "slash_commands", lux("settings", CHANNEL, ME));
  await settle(dc);
  const said = rest.said();
  assert.equal(said.split("commands are for the owner of this bot").length - 1, 1);
  assert.equal(said.split("ran /").length - 1, 1); // the owner's alone
  assert.ok(said.includes("ran /settings"));

  await feed(dc, "events_api", dm(MEMBER, "keep going", { channel: MEMBER_DM }));
  const running = dc.peek(`slack:${MEMBER_DM}`)?.turn;
  await feed(dc, "slash_commands", lux("stop", MEMBER_DM, MEMBER));
  assert.ok(running?.signal.aborted);
});

test("test_only_the_owner_presses_a_slip_a_member_is_told_so_privately_and_the_slip_stays", async () => {
  const dir = tmpDir();
  const brain = new FakeBrain(result("s-ba", "", SPEC), result("s-plan", "", PLAN));
  const p = repoProject(dir, brain);
  const [dc, rest] = bridge(dir, p, [ME, MEMBER]);
  dc.startPumps();
  const fid = await p.orch.startFeature("build a login API", { chat: CHAT });
  await p.orch.waitIdle();
  await settle(dc);
  const [approve] = slipButtons(rest);
  const key = (approve.action_id as string).slice(1);

  await feed(dc, "interactive", press(approve.action_id, { user: { id: MEMBER } }));
  assert.deepEqual(rest.ephemerals().at(-1), { channel: CHANNEL, user: MEMBER, text: OWNER_ONLY });
  assert.equal(await feed(dc, "interactive", submit(key, "x", MEMBER)), undefined);
  assert.deepEqual(rest.ephemerals().at(-1), { channel: CHANNEL, user: MEMBER, text: OWNER_ONLY });
  assert.equal(rest.ephemerals().length, 2);
  await p.orch.waitIdle();
  assert.equal(p.orch.feature(fid).state, State.SPEC_GATE);
  assert.equal(rest.updates().length, 0); // the buttons stay

  let aborted = 0;
  dc.box(CHAT).turn = { done: false, abort: () => aborted++ } as unknown as Out["turn"];
  await feed(dc, "interactive", press("stop", { user: { id: MEMBER } })); // Stop stays with any allowed user
  assert.equal(aborted, 1);

  await feed(dc, "interactive", press(approve.action_id));
  await p.orch.waitIdle();
  assert.equal(p.orch.feature(fid).state, State.PLAN_GATE);
});

test("test_a_report_goes_to_the_owners_dm_only_and_nowhere_without_an_owner", async () => {
  const p = repoProject(tmpDir(), new FakeBrain());
  const [dc, rest] = bridge(tmpDir(), p, [ME, MEMBER]);
  dc.startPumps();
  await p.channels.notify(INBOX_CHAT, "daily digest");
  await settle(dc);
  assert.deepEqual(rest.to("conversations.open"), [{ users: ME }]);

  const [none, quiet] = bridge(tmpDir(), p, [ME, MEMBER], { owner: null });
  none.startPumps();
  await p.channels.notify(INBOX_CHAT, "another digest");
  await settle(none);
  assert.equal(quiet.calls.length, 0);
});

// -- Channels, threads, @mention, working channels & guest limits ------------------------

const CHAN = "C0CHAN1";
const GUEST = "U0GUEST9";

/** A channel message of `GUEST`, in the thread `thread_ts` when it has one. */
const channelSays = (ts: string, text: string, thread_ts?: string, type = "message"): Json => ({
  event: {
    type,
    channel_type: "channel",
    channel: CHAN,
    user: GUEST,
    ts,
    text,
    ...(thread_ts ? { thread_ts } : {}),
  },
});
const threadOf = (ts: string) => `slack:${CHAN}:${ts}`;
const THREAD = threadOf("2100.1");

/** A bridge on a project whose brain answers each of `answers` in turn (a route, then a reply). */
function guestChannel(answers: string[], opts: Options = {}): [Project, SlackProbe, FakeWeb] {
  const dir = tmpDir();
  const brain = new FakeBrain(
    ...answers.flatMap((a, i) => [result(`s-r${i}`, "", ROUTE), result(`s-d${i}`, a)]),
  );
  const p = repoProject(dir, brain);
  const [dc, rest] = bridge(dir, p, [ME], opts);
  dc.startPumps();
  return [p, dc, rest];
}

/** The turn of `chat` finished and what it wrote sent. */
async function answered(dc: SlackProbe, chat: string): Promise<void> {
  await dc.peek(chat)?.turn?.promise;
  await settle(dc);
}

const MENTION = "<@U0BOT> how does auth work?";

test("test_slack_sending_app_mention_and_message_for_one_ts_runs_one_turn", async () => {
  const [p, dc] = guestChannel(["First answer"]);
  await feed(dc, "events_api", channelSays("1700.1", MENTION, undefined, "app_mention"));
  await feed(dc, "events_api", channelSays("1700.1", MENTION));
  await answered(dc, threadOf("1700.1"));
  const asked = p.log.load(threadOf("1700.1")).filter((m) => m.type === "human");
  assert.equal(asked.length, 1);
});

test("test_a_mention_in_a_channel_is_answered_in_its_thread", async () => {
  const [, dc, rest] = guestChannel(["First answer"]);
  await feed(dc, "events_api", channelSays("1700.1", MENTION, undefined, "app_mention"));
  await answered(dc, threadOf("1700.1"));
  const reply = rest.posts().find((m) => (m.text as string).includes("First answer"));
  assert.equal(reply?.channel, CHAN);
  assert.equal(reply?.thread_ts, "1700.1");
});

test("test_a_channel_mention_reaches_the_lobby_as_a_named_guest_without_the_bots_mention", async () => {
  const [p, dc] = guestChannel(["First answer"]);
  await feed(dc, "events_api", channelSays("1700.1", MENTION, undefined, "app_mention"));
  await answered(dc, threadOf("1700.1"));
  const human = p.log.load(threadOf("1700.1")).find((m) => m.type === "human");
  assert.equal(human?.type === "human" ? human.text : "", "name of U0GUEST9: how does auth work?");
  assert.equal(human?.type === "human" ? human.seat : "", "guest");
});

test("test_a_follow_up_in_a_thread_the_bot_answered_needs_no_mention", async () => {
  const [, dc, rest] = guestChannel(["First answer", "Second answer"]);
  await feed(dc, "events_api", channelSays("1700.1", MENTION, undefined, "app_mention"));
  await answered(dc, threadOf("1700.1"));
  await feed(dc, "events_api", channelSays("1700.2", "tell me more", "1700.1"));
  await answered(dc, threadOf("1700.1"));
  assert.ok(rest.posts().some((m) => (m.text as string).includes("Second answer")));
});

test("test_a_thread_the_bot_is_not_in_is_ignored", async () => {
  const [, dc, rest] = guestChannel([]);
  rest.replies.set(`${CHAN}:1600.1`, [{ user: GUEST }]);
  await feed(dc, "events_api", channelSays("1600.2", "not for bot", "1600.1"));
  assert.equal(dc.peek(threadOf("1600.1")), undefined);
  assert.equal(rest.posts().length, 0);
});

test("test_a_thread_the_bot_joined_before_a_restart_is_recognised_from_its_replies", async () => {
  const [, dc, rest] = guestChannel(["After restart"]);
  rest.replies.set(`${CHAN}:1500.1`, [{ user: GUEST }, { bot_id: "B1" }]);
  await feed(dc, "events_api", channelSays("1500.2", "after restart", "1500.1"));
  await answered(dc, threadOf("1500.1"));
  assert.ok(rest.posts().some((m) => (m.text as string).includes("After restart")));
});

test("test_the_bots_first_reply_far_down_a_long_thread_is_still_found", async () => {
  const [, dc, rest] = guestChannel(["Deep answer"]);
  const replies: { user?: string; bot_id?: string }[] = Array.from({ length: 29 }, () => ({
    user: GUEST,
  }));
  replies.push({ bot_id: "B1" }); // the 30th message
  rest.replies.set(`${CHAN}:1400.1`, replies);
  await feed(dc, "events_api", channelSays("1400.2", "and now?", "1400.1"));
  await answered(dc, threadOf("1400.1"));
  assert.ok(rest.posts().some((m) => (m.text as string).includes("Deep answer")));
  assert.equal(rest.to("conversations.replies")[0].limit, 200);
});

test("test_a_failed_thread_lookup_is_asked_once_for_five_minutes_and_the_card_stays_healthy", async () => {
  let now = 0;
  const [, dc, rest] = guestChannel([], { clock: () => now });
  rest.failReplies = true;
  await feed(dc, "events_api", channelSays("1500.2", "during outage", "1500.1"));
  now = 4 * 60 * 1000;
  await feed(dc, "events_api", channelSays("1500.3", "still down", "1500.1"));
  assert.equal(rest.to("conversations.replies").length, 1);
  assert.equal(dc.peek(threadOf("1500.1")), undefined);
  assert.equal(dc.error, "");
});

test("test_a_thread_whose_lookup_failed_is_looked_up_again_after_five_minutes", async () => {
  let now = 0;
  const [, dc, rest] = guestChannel(["After outage"], { clock: () => now });
  rest.replies.set(`${CHAN}:1500.1`, [{ user: GUEST }, { bot_id: "B1" }]);
  rest.failReplies = true;
  await feed(dc, "events_api", channelSays("1500.2", "during outage", "1500.1"));
  rest.failReplies = false;
  now = 5 * 60 * 1000 + 1;
  await feed(dc, "events_api", channelSays("1500.3", "after outage", "1500.1"));
  await answered(dc, threadOf("1500.1"));
  assert.ok(rest.posts().some((m) => (m.text as string).includes("After outage")));
});

test("test_a_reply_that_pings_a_channel_reaches_slack_without_the_live_mention", async () => {
  const [, dc, rest] = guestChannel(["<!channel> hi"]);
  await feed(dc, "events_api", channelSays("1700.1", MENTION, undefined, "app_mention"));
  await answered(dc, threadOf("1700.1"));
  const sent = [...rest.posts(), ...rest.updates()].map((m) => `${m.text} ${m.blocks?.[0]?.text}`);
  assert.ok(sent.some((t) => t.includes("&lt;!channel>")));
  assert.ok(sent.every((t) => !t.includes("<!channel>")));
});

test("test_in_a_work_channel_only_allowed_users_talk_and_only_the_owner_answers_slips", async () => {
  const dir = tmpDir();
  const brain = new FakeBrain(result("s-ba", "", SPEC), result("s-plan", "", PLAN));
  const p = repoProject(dir, brain);
  const [dc, rest] = bridge(dir, p, [ME, MEMBER]);
  dc.startPumps();

  assert.ok((await dc.command("channel add bad")).includes("starts with C or G"));
  assert.ok((await dc.command(`channel add ${CHAN}`)).includes(CHAN));
  assert.ok((await dc.command("")).includes(CHAN));

  // Non-allowed user mentioning bot in a work channel is refused in thread
  await feed(dc, "events_api", {
    event: {
      type: "app_mention",
      channel: CHAN,
      user: GUEST,
      ts: "1800.1",
      text: "<@U0BOT> edit code",
    },
  });
  assert.ok(
    rest.posts().some((m) => (m.text as string).includes("only with the people the owner allowed")),
  );
  assert.equal(dc.peek(`slack:${CHAN}:1800.1`), undefined);

  // Allowed member talks in the work channel with `member` seat
  const seats = lending(p, [spawn(async () => {})]);
  await feed(dc, "events_api", {
    event: {
      type: "app_mention",
      channel: CHAN,
      user: MEMBER,
      ts: "1800.2",
      text: "<@U0BOT> fix the bug",
    },
  });
  assert.deepEqual(seats, ["member"]);

  // Slips posted in a channel thread cannot be approved from the channel (even by owner)
  const threadChat = `slack:${CHAN}:1800.2`;
  const fid = await p.orch.startFeature("work channel feature", { chat: threadChat });
  await p.orch.waitIdle();
  await settle(dc);
  const [approve] = slipButtons(rest);
  await feed(dc, "interactive", {
    type: "block_actions",
    user: { id: ME },
    trigger_id: "trig",
    channel: { id: CHAN },
    container: { channel_id: CHAN, message_ts: "t2", thread_ts: "1800.2" },
    message: { ts: "t2", thread_ts: "1800.2", text: "slip" },
    actions: [{ action_id: approve.action_id }],
  });
  assert.deepEqual(rest.ephemerals().at(-1), {
    channel: CHAN,
    user: ME,
    text: OWNER_ONLY,
    thread_ts: "1800.2",
  });
  assert.equal(p.orch.feature(fid).state, State.SPEC_GATE);

  // Stop in a work channel works for allowed users, ignored for guests
  let aborted = 0;
  dc.box(threadChat).turn = { done: false, abort: () => aborted++ } as unknown as Out["turn"];
  await feed(dc, "interactive", {
    type: "block_actions",
    user: { id: GUEST },
    channel: { id: CHAN },
    container: { channel_id: CHAN, thread_ts: "1800.2" },
    message: { ts: "t2", thread_ts: "1800.2" },
    actions: [{ action_id: "stop" }],
  });
  assert.equal(aborted, 0);
  await feed(dc, "interactive", {
    type: "block_actions",
    user: { id: MEMBER },
    channel: { id: CHAN },
    container: { channel_id: CHAN, thread_ts: "1800.2" },
    message: { ts: "t2", thread_ts: "1800.2" },
    actions: [{ action_id: "stop" }],
  });
  assert.equal(aborted, 1);

  assert.ok((await dc.command(`channel remove ${CHAN}`)).includes("no work channel yet"));
});

test("test_guest_limits_cap_concurrent_threads_and_images_and_pass_download_limit", async (t) => {
  const dir = tmpDir();
  const p = repoProject(dir, new FakeBrain());
  const long = spawn((signal) => sleep(60_000, signal));
  t.after(() => long.abort());
  const seenImages: number[] = [];
  mock.method(p.lobby, "say", (_text: string, opts?: { images?: unknown[] }) => {
    seenImages.push(opts?.images?.length ?? 0);
    return long;
  });
  const [dc, rest] = bridge(dir, p, [ME]);
  const files = Array.from({ length: 6 }, (_, i) => ({
    mimetype: "image/png",
    size: 100,
    url_private_download: `https://files.slack.com/files-pri/T1-F${i}/img.png`,
  }));
  await feed(dc, "events_api", {
    event: {
      type: "app_mention",
      channel: CHAN,
      user: GUEST,
      ts: "1900.1",
      text: "<@U0BOT> look at these",
      files,
    },
  });
  assert.deepEqual(seenImages, [4]); // guests capped at 4 images
  assert.equal(rest.downloads.length, 4);
  assert.ok(rest.limits.every((l) => l === 5 * 1024 * 1024));

  // Second thread while the first is still running is refused with one-at-a-time notice
  await feed(dc, "events_api", {
    event: {
      type: "app_mention",
      channel: CHAN,
      user: GUEST,
      ts: "1900.2",
      text: "<@U0BOT> another question",
    },
  });
  assert.ok(rest.posts().some((m) => (m.text as string).includes("one question at a time")));
  assert.equal(dc.peek(`slack:${CHAN}:1900.2`), undefined);
});

// -- Native streaming API (`chat.startStream` / `appendStream` / `stopStream`) ------------

test("test_native_streaming_uses_start_append_and_stop_stream_with_thread_recipient", async () => {
  let now = 0;
  const dir = tmpDir();
  const p = repoProject(dir, new FakeBrain());
  const [dc, rest] = bridge(dir, p, [ME], { clock: () => now });
  rest.streaming = true;
  const threadChat = `slack:${CHAN}:2000.1`;

  // Record speaker via mention (with mocked lobby turn so we drive flush deterministically)
  mock.method(p.lobby, "say", () => ({ done: false, abort: () => {} }) as unknown as Handle<void>);
  await feed(dc, "events_api", {
    event: {
      type: "app_mention",
      channel: CHAN,
      user: GUEST,
      ts: "2000.1",
      text: "<@U0BOT> stream this",
    },
  });
  const out = dc.box(threadChat);
  out.live = true;
  out.text = "Hello";
  await dc.flush(threadChat, out);

  const started = rest.to("chat.startStream");
  assert.equal(started.length, 1);
  assert.deepEqual(started[0], {
    channel: CHAN,
    thread_ts: "2000.1",
    markdown_text: "Hello",
    recipient_user_id: GUEST,
    recipient_team_id: "T1",
  });

  // Before 1.5s: no append yet
  now = 500;
  out.text = "Hello world";
  await dc.flush(threadChat, out);
  assert.equal(rest.to("chat.appendStream").length, 0);

  // After 1.5s: appends only the delta
  now = 1600;
  await dc.flush(threadChat, out);
  assert.deepEqual(rest.to("chat.appendStream"), [
    { channel: CHAN, ts: "s1", markdown_text: " world" },
  ]);

  // Turn ends: finalizes with `chat.stopStream` carrying the remaining delta
  out.text = "Hello world!";
  out.live = false;
  out.turn = null;
  await dc.flush(threadChat, out);
  assert.deepEqual(rest.to("chat.stopStream"), [{ channel: CHAN, ts: "s1", markdown_text: "!" }]);
  // its Stop message was the only post, and it is gone now the stream ended
  assert.equal(rest.posts().length, 1);
  assert.deepEqual(rest.to("chat.delete"), [{ channel: CHAN, ts: rest.ts.get(rest.posts()[0]) }]);
});

test("test_when_native_streaming_is_refused_it_falls_back_to_chat_update_with_stop_button", async () => {
  let now = 0;
  const dir = tmpDir();
  const p = repoProject(dir, new FakeBrain());
  const [dc, rest] = bridge(dir, p, [ME], { clock: () => now });
  rest.failStream = "unknown_method";

  const out = dc.box(THREAD);
  out.live = true;
  out.text = "working";
  await dc.flush(THREAD, out);
  assert.equal(rest.to("chat.startStream").length, 1);
  assert.equal(rest.posts().length, 1);
  assert.equal(rest.posts()[0].blocks[1].elements[0].action_id, "stop");

  // Permanent error remembered: next turn skips `chat.startStream` completely
  out.live = false;
  out.text = "done";
  await dc.flush(THREAD, out);
  out.live = true;
  out.text = "next turn";
  now = 2000;
  await dc.flush(THREAD, out);
  assert.equal(rest.to("chat.startStream").length, 1);
  assert.equal(rest.posts().length, 2);
});

// -- Slip persistence across restarts -----------------------------------------------------

test("test_a_gate_slip_button_and_reject_modal_still_work_after_a_restart_without_reposting", async () => {
  const dir = tmpDir();
  const brain = new FakeBrain(
    result("s-ba", "", SPEC),
    result("s-plan", "", PLAN),
    result("s-plan2", "", PLAN),
  );
  const p = repoProject(dir, brain);
  const [first, web1] = bridge(dir, p, [ME]);
  first.startPumps();
  const fid = await p.orch.startFeature("persisted gate", { chat: CHAT });
  await p.orch.waitIdle();
  await settle(first);
  const [approve] = slipButtons(web1);
  const slipPost = web1.posts().at(-1) as Json;
  const slipTs = web1.ts.get(slipPost) as string;

  // Simulate restart: build a brand-new SlackProbe over the exact same `<home>` folder
  const home = path.join(dir, "home");
  const hub: Hub = {
    current: () => p,
    projects: () => [p],
    command: async () => {},
    known: () => [p.repo],
    switch: () => {},
    loggedIn: async () => true,
    changed: () => {},
  };
  const web2 = new FakeWeb();
  const sock2 = new FakeSocket();
  const second = new SlackProbe(home, hub, { web: web2.make, socket: sock2.make });
  second.startPumps();
  await settle(second);

  // Must NOT re-post a duplicate slip message on startup
  assert.equal(web2.posts().length, 0);

  // Clicking the pre-restart Approve button works directly AND strips buttons from the original ts
  await feed(second, "interactive", press(approve.action_id));
  await p.orch.waitIdle();
  assert.equal(p.orch.feature(fid).state, State.PLAN_GATE);
  assert.ok(web2.updates().some((u) => u.ts === slipTs && u.blocks.length === 1));

  // Now the plan gate slip is posted by `second`; restart a third bridge and reject via modal!
  await settle(second);
  const [, reject] = slipButtons(web2);
  const rejectKey = (reject.action_id as string).slice(1);
  const web3 = new FakeWeb();
  const third = new SlackProbe(home, hub, { web: web3.make, socket: new FakeSocket().make });
  // Note: even BEFORE `startPumps()` finishes, clicking/submitting resolves from disk!
  await feed(third, "interactive", press(reject.action_id));
  assert.equal(web3.to("views.open").length, 1);
  assert.equal(await feed(third, "interactive", submit(rejectKey, "add caching")), undefined);
  await p.orch.waitIdle();
  assert.equal(p.orch.feature(fid).state, State.PLAN_GATE);
  assert.equal(web3.updates().length, 1); // original plan-gate message buttons removed
});

test("test_an_app_mention_in_a_dm_is_ignored_so_the_dm_message_runs_normally", async () => {
  const dir = tmpDir();
  const brain = new FakeBrain(result("s-r", "", ROUTE), result("s-d", "DM reply"));
  const p = repoProject(dir, brain);
  const [dc, rest] = bridge(dir, p, [ME]);
  dc.startPumps();

  // Slack may emit `app_mention` alongside `message.im` if the user tags the bot in a DM
  await feed(dc, "events_api", {
    event: { type: "app_mention", channel: CHANNEL, user: ME, ts: "3000.1", text: "<@U0BOT> hi" },
  });
  await feed(dc, "events_api", dm(ME, "<@U0BOT> hi", { ts: "3000.1" }));
  await dc.peek(CHAT)?.turn?.promise;
  await settle(dc);
  assert.equal(dc.peek(`slack:${CHANNEL}:3000.1`), undefined); // never opened as a guest channel thread
  assert.ok(rest.posts().some((m) => (m.text as string).includes("DM reply")));
});

test("test_a_native_stream_hitting_the_nine_minute_cap_switches_to_chat_update_without_duplicating", async () => {
  let now = 0;
  const dir = tmpDir();
  const p = repoProject(dir, new FakeBrain());
  const [dc, rest] = bridge(dir, p, [ME], { clock: () => now });
  rest.streaming = true;

  const out = dc.box(THREAD);
  out.live = true;
  out.text = "Part 1";
  await dc.flush(THREAD, out);
  assert.equal(rest.to("chat.startStream").length, 1);

  // Advance past the 9-minute cap: closes stream and switches the same message to `chat.update` + Stop
  now = 9 * 60 * 1000 + 1000;
  out.text = "Part 1 and 2";
  await dc.flush(THREAD, out);
  assert.equal(rest.to("chat.stopStream").length, 1);
  assert.equal(rest.updates().length, 1);
  assert.equal(rest.updates()[0].ts, "s1");
  assert.equal(rest.updates()[0].text, "Part 1 and 2");
  assert.equal(rest.to("chat.startStream").length, 1); // no duplicate second stream
  assert.equal(rest.posts().length, 1); // no duplicate post: the Stop message is the only one
  assert.equal(rest.to("chat.delete").length, 1); // and it went when the stream closed

  // Subsequent updates continue editing `s1`, and finalization strips the Stop button cleanly
  now += 2000;
  out.text = "Part 1 and 2 done";
  out.live = false;
  await dc.flush(THREAD, out);
  assert.equal(rest.to("chat.stopStream").length, 1); // never double-stopped
  assert.equal(rest.updates().at(-1)?.ts, "s1");
  assert.equal(rest.updates().at(-1)?.text, "Part 1 and 2 done");
  assert.equal(rest.updates().at(-1)?.blocks.length, 1);
});

test("test_a_dm_never_starts_a_native_stream_and_shows_its_stop_button_on_the_message", async () => {
  const [, dc, rest] = guestChannel([]);
  rest.streaming = true;
  const out = dc.box(CHAT);
  out.live = true;
  out.text = "working";
  await dc.flush(CHAT, out);
  assert.equal(rest.to("chat.startStream").length, 0);
  assert.equal(rest.posts()[0].blocks[1].elements[0].action_id, "stop");
});

/** A running turn of `chat` whose first text is streaming; `stopped.aborted` counts its Stop. */
async function streamedTurn(dc: SlackProbe, chat: string): Promise<[Out, { aborted: number }]> {
  const stopped = { aborted: 0 };
  const out = dc.box(chat);
  out.turn = { done: false, abort: () => stopped.aborted++ } as unknown as Out["turn"];
  out.text = "Hello";
  await dc.flush(chat, out);
  return [out, stopped];
}

/** A click on Stop, on the message `ts` of the thread. */
const stopIn = (ts: string, thread_ts: string): Json => ({
  type: "block_actions",
  user: { id: ME },
  channel: { id: CHAN },
  container: { channel_id: CHAN, message_ts: ts, thread_ts },
  message: { ts, thread_ts },
  actions: [{ action_id: "stop" }],
});

test("test_a_streamed_turn_has_its_own_stop_message_that_stops_it_and_goes_when_it_ends", async () => {
  const [, dc, rest] = guestChannel([]);
  rest.streaming = true;
  const [out, stopped] = await streamedTurn(dc, THREAD);
  assert.equal(rest.to("chat.startStream").length, 1);
  const stop = rest.posts()[0];
  assert.equal(stop.thread_ts, "2100.1");
  assert.equal(stop.blocks[1].elements[0].action_id, "stop");
  const ts = rest.ts.get(stop) as string;

  await feed(dc, "interactive", stopIn(ts, "2100.1"));
  assert.equal(stopped.aborted, 1);

  out.turn = { done: true } as unknown as Out["turn"]; // the turn ended
  await dc.flush(THREAD, out);
  assert.deepEqual(rest.to("chat.delete"), [{ channel: CHAN, ts }]);
});

test("test_a_stop_message_slack_will_not_delete_loses_its_button_instead", async () => {
  const [, dc, rest] = guestChannel([]);
  rest.streaming = true;
  rest.failDelete = true;
  const [out] = await streamedTurn(dc, THREAD);
  const ts = rest.ts.get(rest.posts()[0]) as string;
  out.turn = { done: true } as unknown as Out["turn"];
  await dc.flush(THREAD, out);
  const edited = rest.updates().find((u) => u.ts === ts);
  assert.equal(edited?.blocks.length, 1); // the text alone
});

test("test_a_streamed_reply_does_not_ping_a_channel", async () => {
  const [, dc, rest] = guestChannel([]);
  rest.streaming = true;
  const out = dc.box(THREAD);
  out.live = true;
  out.text = "<!here> hi";
  await dc.flush(THREAD, out);
  assert.equal(rest.to("chat.startStream")[0].markdown_text, "&lt;!here> hi");
});

test("test_the_same_tokens_pasted_after_a_restart_keep_the_slips_that_were_open", async () => {
  const dir = tmpDir();
  const brain = new FakeBrain(result("s-ba", "", SPEC), result("s-plan", "", PLAN));
  const p = repoProject(dir, brain);
  const [first, web1] = bridge(dir, p, [ME]);
  first.startPumps();
  await first.command(`token ${TOKENS}`); // the bot is known, and kept in the file
  const fid = await p.orch.startFeature("kept across a restart", { chat: CHAT });
  await p.orch.waitIdle();
  await settle(first);
  const [approve] = slipButtons(web1);

  const hub: Hub = {
    current: () => p,
    projects: () => [p],
    command: async () => {},
    known: () => [p.repo],
    switch: () => {},
    loggedIn: async () => true,
    changed: () => {},
  };
  const web2 = new FakeWeb();
  const second = new SlackProbe(path.join(dir, "home"), hub, {
    web: web2.make,
    socket: new FakeSocket().make,
  });
  await second.command(`token ${TOKENS}`);
  await feed(second, "interactive", press(approve.action_id));
  await p.orch.waitIdle();
  assert.equal(p.orch.feature(fid).state, State.PLAN_GATE);
  assert.equal(web2.ephemerals().length, 0); // not told it is from before a restart
});
