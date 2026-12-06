import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { mock, test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { newBrainResult } from "../src/core/domain.ts";
import { Secrets } from "../src/core/secrets.ts";
import type { GatewayApi, RestApi } from "../src/integrations/discord.ts";
import { GUILD_MESSAGES, MESSAGE_CONTENT } from "../src/integrations/discord.ts";
import { INBOX_CHAT } from "../src/mail/inbox.ts";
import { State } from "../src/orchestrator/state.ts";
import { type Handle, sleep, spawn } from "../src/std/aio.ts";
import { OSError } from "../src/std/compat.ts";
import { DiscordChat } from "../src/ui/chat_apps/discord_chat.ts";
import type { Hub } from "../src/ui/chat_apps/hub.ts";
import type { Out } from "../src/ui/chat_apps/outbox.ts";
import type { Project } from "../src/ui/project.ts";
import { BASH, EDIT, handApp, until, waiting } from "./support/hand.ts";
import { personalApp, tmpDir, writeBotFile } from "./support/helpers.ts";
import { DiscordProbe } from "./support/probes.ts";

// biome-ignore lint/suspicious/noExplicitAny: Discord payloads are JSON, read by key
type Json = Record<string, any>;

const ME = "1234567890123456789"; // a snowflake: beyond a JS safe integer
const BOT = "4040"; // the bot's own user id
const CHANNEL = "555";
const CHAT = `discord:${CHANNEL}`;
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

/** Discord's REST in memory: every call recorded; `GET /users/@me` refuses the token "bad". */
class FakeRest implements RestApi {
  calls: [string, string, Json][] = [];
  downloads: string[] = [];
  limits: (number | undefined)[] = []; // what each download was allowed to read
  token = "";
  n = 0;
  dmId = "dm9"; // the channel `POST /users/@me/channels` opens
  threadId = "777"; // the thread a question opens
  threads = new Map<string, { owner_id: string; parent_id: string }>(); // threads Discord knows of
  noApp = false; // `GET /applications/@me` fails
  failPosts = false; // every message call fails
  failChannel = false; // every `GET /channels/<id>` fails

  /** A client for `token`: a new object over the same record, as `new Rest(token)` is. */
  make = (token: string): FakeRest => {
    this.token = token;
    return Object.create(this);
  };

  async call(method: string, path: string, body: Json = {}): Promise<Json> {
    if (this.failPosts && path.includes("/messages")) {
      throw new OSError("Discord answered 500 down");
    }
    if (path === "/users/@me" && this.token === "bad") {
      throw new OSError("Discord answered 401 401: Unauthorized");
    }
    this.calls.push([method, path, body]);
    if (this.failChannel && method === "GET" && path.startsWith("/channels/")) {
      throw new OSError("Discord answered 403 Missing Access");
    }
    if (path === "/users/@me") return { id: BOT, username: "crewbot" };
    if (method === "GET" && path.startsWith("/channels/")) {
      const id = path.split("/")[2];
      const t = this.threads.get(id);
      return t ? { id, type: 11, ...t } : { id, type: 0 };
    }
    if (path.endsWith("/threads")) return { id: this.threadId };
    if (path === "/users/@me/channels") return { id: this.dmId };
    if (path === "/applications/@me") {
      if (this.noApp) throw new OSError("Discord answered 403 Forbidden");
      return { id: "4242" };
    }
    return { id: `m${++this.n}` };
  }

  async download(url: string, _signal?: AbortSignal, limit?: number): Promise<Uint8Array> {
    this.downloads.push(url);
    this.limits.push(limit);
    return new Uint8Array([1, 2, 3]);
  }

  /** The calls to `method path-prefix`, bodies only. */
  to(method: string, prefix: string): Json[] {
    return this.calls.filter(([m, p]) => m === method && p.startsWith(prefix)).map(([, , b]) => b);
  }

  posts(): Json[] {
    return this.calls
      .filter(([m, p]) => m === "POST" && p.includes("/messages") && !p.endsWith("/threads"))
      .map(([, , b]) => b);
  }

  /** The `type` of every interaction callback, in order. */
  answers(): Json[] {
    return this.calls.filter(([, p]) => p.includes("/callback")).map(([, , b]) => b);
  }
}

/** A Gateway session as the fake drives it: its `error` can be set, as the real one sets its own. */
interface Session extends GatewayApi {
  error: string;
}

/** A Gateway that opens nothing: `feed` plays events as Discord would, `run` ends on abort. */
class FakeGateway {
  made = 0;
  closed = 0;
  feed: ((type: string, data: Json) => Promise<void>) | null = null;
  last: Session | null = null; // the session made last
  failWith = "";
  once = false; // only the next session fails
  intents: number[] = []; // each session's

  make = (
    _token: string,
    onEvent: (type: string, data: Json) => Promise<void>,
    intents: number,
  ): Session => {
    this.made++;
    this.feed = onEvent;
    this.intents.push(intents);
    const g: Session = {
      error: "",
      run: async (signal) => {
        if (this.failWith) {
          g.error = this.failWith;
          if (this.once) this.failWith = "";
          return;
        }
        const { promise, resolve } = Promise.withResolvers<void>();
        if (signal.aborted) resolve();
        else signal.addEventListener("abort", () => resolve());
        await promise;
        this.closed++;
      },
    };
    this.last = g;
    return g;
  };
}

function bridge(
  dir: string,
  p: Project,
  allow: string[],
  clock?: () => number,
  owner: string | null = allow.includes(ME) ? ME : null,
): [DiscordProbe, FakeRest, FakeGateway] {
  const home = path.join(dir, "home");
  mkdirSync(home, { recursive: true });
  writeBotFile(home, "discord", { token: "t0k3n", allow, owner });
  const rest = new FakeRest();
  const gateway = new FakeGateway();
  return [
    new DiscordProbe(home, hubOf(p), { rest: rest.make, gateway: gateway.make, clock }),
    rest,
    gateway,
  ];
}

const hubOf = (p: Project): Hub => ({
  current: () => p,
  projects: () => [p],
  command: async (p_, text, chat) => p_.channels.notify(chat, `ran ${text}`),
  known: () => [p.repo],
  switch: () => {},
  loggedIn: async () => true,
  changed: () => {},
});

/** The same bot after a restart: a new bridge over the files the old one left in `dir`. */
function restarted(dir: string, p: Project): [DiscordProbe, FakeRest] {
  const rest = new FakeRest();
  const bridge = new DiscordProbe(path.join(dir, "home"), hubOf(p), {
    rest: rest.make,
    gateway: new FakeGateway().make,
  });
  return [bridge, rest];
}

const dm = (user: string, content: string, extra: Json = {}): Json => ({
  id: "msg",
  channel_id: CHANNEL,
  author: { id: user },
  content,
  ...extra,
});

/** Let the followers take what was pushed, then send it. */
async function settle(dc: DiscordProbe): Promise<void> {
  await sleep(50);
  await dc.flushAll();
}

function repoProject(dir: string, brain: FakeBrain): Project {
  return personalApp(dir, brain).project;
}

test("test_a_discord_dm_is_a_lobby_chat_its_owner_alone_can_use", async () => {
  const dir = tmpDir();
  const brain = new FakeBrain(result("s-route", "", ROUTE), result("s-dev", "**Chào** @everyone"));
  const p = repoProject(dir, brain);
  const [dc, rest] = bridge(dir, p, [ME]);

  await dc.event("MESSAGE_CREATE", dm("999", "hi"));
  await dc.event("MESSAGE_CREATE", dm("999", "again"));
  assert.equal(rest.posts().length, 1); // told its id once
  assert.ok(brain.requests.length === 0);
  assert.ok(rest.posts()[0].content.startsWith("luxebots: I asked the owner of this bot"));

  // a bot's message and a server message are not for us
  await dc.event("MESSAGE_CREATE", dm(ME, "hi", { author: { id: ME, bot: true } }));
  await dc.event("MESSAGE_CREATE", dm(ME, "hi", { guild_id: "1" }));
  assert.equal(dc.peek(CHAT), undefined);

  await dc.event("MESSAGE_CREATE", dm(ME, "/login api sk-ant-secret"));
  await dc.event("MESSAGE_CREATE", dm(ME, "/discord token abc"));
  await dc.event("MESSAGE_CREATE", dm(ME, "xin chào"));
  const out = dc.peek(CHAT);
  assert.ok(out?.turn);
  await dc.flush(CHAT, out); // the turn has only just started: a live message with a Stop button
  const live = rest.posts().at(-1) as Json;
  assert.equal(live.components[0].components[0].custom_id, "stop");
  assert.deepEqual(live.allowed_mentions, { parse: [] });
  assert.ok(!live.content.includes("sk-ant-secret"));
  await out.turn?.promise;
  await settle(dc);

  // the final reply edits the live message into itself: it shows once, with no button
  const edit = rest.to("PATCH", `/channels/${CHANNEL}/messages/m2`).at(-1) as Json;
  assert.ok(edit.content.includes("**Chào** @everyone"), JSON.stringify(rest.calls));
  assert.deepEqual(edit.components, []);
  assert.equal(rest.posts().filter((m) => m.content.includes("Chào")).length, 0);
  assert.ok(rest.posts().some((m) => m.content.includes("go in the web UI")));
  assert.ok(!JSON.stringify(rest.calls).includes("sk-ant-secret"));
  const log = p.log.load(CHAT);
  const human = log.find((m) => m.type === "human");
  assert.equal(human?.type === "human" ? human.text : null, "xin chào");

  // an image: fetched from its url and sent as an Image
  await dc.event(
    "MESSAGE_CREATE",
    dm(ME, "", {
      attachments: [
        { url: "https://cdn/a.png", content_type: "image/png" },
        { url: "https://cdn/b.txt", content_type: "text/plain" },
      ],
    }),
  );
  assert.deepEqual(rest.downloads, ["https://cdn/a.png"]);
});

/** A message in a server channel, by `user`. */
const said = (channel: string, user: string, content: string, extra: Json = {}): Json => ({
  id: `q-${content.length}`,
  channel_id: channel,
  guild_id: "g1",
  author: { id: user, username: `u${user}` },
  content,
  ...extra,
});

test("test_a_mention_in_a_server_opens_a_thread_where_anyone_asks_and_the_developer_only_reads", async () => {
  const dir = tmpDir();
  const brain = new FakeBrain(
    result("s-route", "", ROUTE),
    result("s-dev", "X reads the file."),
    result("s-route2", "", ROUTE),
    result("s-dev", "Y too."),
  );
  const p = repoProject(dir, brain);
  const [dc, rest] = bridge(dir, p, [ME]); // the asker is not allowed: a server needs no Allow
  const thread = `discord:${rest.threadId}`;

  await dc.event(
    "MESSAGE_CREATE",
    said("600", "999", `<@${BOT}> how does X work?`, { mentions: [{ id: BOT }] }),
  );
  assert.deepEqual(rest.to("POST", "/channels/600/messages/"), [
    { name: "how does X work?", auto_archive_duration: 1440 },
  ]);
  assert.ok(!rest.posts().some((m) => m.content.includes("I asked the owner")));
  await dc.peek(thread)?.turn?.promise;
  const dev = brain.requests[1];
  assert.equal(dev.instruction, "u999: how does X work?");
  assert.ok(!dev.tools.some((t) => ["Edit", "Write", "Bash"].includes(t)), dev.tools.join());
  assert.ok(dev.tools.includes("WebSearch") && !dev.tools.includes("WebFetch")); // a search, no page opened from here
  assert.equal(dev.read_root, dev.cwd); // it reads only inside the repo
  assert.ok(dev.sandbox.denied_commands.includes("Read(**/.env)"));
  assert.ok(dev.system_prompt.includes("read-only"));

  // in its thread, anyone goes on without a mention
  await dc.event("MESSAGE_CREATE", said(rest.threadId, "998", "and Y?"));
  await dc.peek(thread)?.turn?.promise;
  assert.equal(brain.requests[3].instruction, "u998: and Y?");

  // a command is not taken from a server, and nothing else there is for the bot
  await dc.event("MESSAGE_CREATE", said(rest.threadId, "998", "/discord allow 998"));
  await settle(dc);
  assert.ok(rest.posts().some((m) => m.content.includes("commands go in a DM")));
  assert.ok(!(await dc.command("")).includes("998"));
  await dc.event("MESSAGE_CREATE", said("600", "998", "lunch?"));
  await dc.event("MESSAGE_CREATE", said("600", "998", "", { type: 18 }));
  assert.equal(dc.peek("discord:600"), undefined);
  assert.equal(brain.requests.length, 4);
});

test("test_a_reply_to_the_bot_asks_too_and_a_mention_in_a_thread_discord_will_not_split_is_answered_there", async () => {
  const dir = tmpDir();
  const brain = new FakeBrain(result("s-route", "", ROUTE), result("s-dev", "ok"));
  const p = repoProject(dir, brain);
  const [dc, rest] = bridge(dir, p, [ME]);
  const call = rest.call.bind(rest);
  rest.call = async (method, path, body) => {
    if (path.endsWith("/threads"))
      throw new OSError("Discord answered 400 Cannot execute action on this channel type");
    return call(method, path, body);
  };
  await dc.event(
    "MESSAGE_CREATE",
    said("650", "999", "why?", { type: 19, referenced_message: { author: { id: BOT } } }),
  );
  const out = dc.peek("discord:650");
  assert.ok(out?.turn);
  await out.turn.promise;
  assert.equal(brain.requests[1].instruction, "u999: why?");
});

test("test_a_portal_without_the_message_content_intent_leaves_mentions_working_and_says_so", async () => {
  const dir = tmpDir();
  const p = repoProject(dir, new FakeBrain());
  const [dc, , gateway] = bridge(dir, p, [ME]);
  gateway.failWith = "Discord closed the connection with 4014";
  gateway.once = true;
  const stop = new AbortController();
  const server = dc.run(stop.signal);
  await until(() => gateway.made === 2);
  assert.equal(gateway.intents[0] & MESSAGE_CONTENT, MESSAGE_CONTENT);
  assert.equal(gateway.intents[1] & MESSAGE_CONTENT, 0);
  assert.equal(gateway.intents[1] & GUILD_MESSAGES, GUILD_MESSAGES);
  assert.ok(dc.error.startsWith("no Message Content intent"), dc.error);
  stop.abort();
  await server;
});

test("test_in_a_work_channel_only_allowed_users_talk_the_developer_writes_and_only_the_owner_answers_slips", async () => {
  const dir = tmpDir();
  const brain = new FakeBrain(
    result("s-route", "", ROUTE),
    result("s-dev", "fixed"),
    result("s-route2", "", ROUTE),
    result("s-dev", "fixed too"),
  );
  const p = repoProject(dir, brain);
  const [dc, rest] = bridge(dir, p, [ME]);
  assert.ok((await dc.command("channel add 700")).includes("700"));
  assert.ok((await dc.command("")).includes("work channels"));
  const mention = { mentions: [{ id: BOT }] };

  // someone the owner did not allow is told once, in the channel, and nothing runs
  await dc.event("MESSAGE_CREATE", said("700", "999", `<@${BOT}> fix it`, mention));
  assert.ok(rest.posts().at(-1)?.content.includes("only with the people the owner allowed"));
  assert.equal(rest.to("POST", "/channels/700/messages/").length, 0);

  await dc.event("MESSAGE_CREATE", said("700", ME, `<@${BOT}> fix the bug`, mention));
  await dc.peek(`discord:${rest.threadId}`)?.turn?.promise;
  const dev = brain.requests[1];
  assert.equal(dev.instruction.split("\n")[0], `u${ME}: fix the bug`);
  assert.ok(
    ["Edit", "Write", "Bash", "WebSearch", "WebFetch"].every((t) => dev.tools.includes(t)),
    dev.tools.join(),
  );
  assert.equal(dev.read_root, dev.cwd); // a member reads only inside the repo too (lobby: `confined: seat !== null`)

  // in the work thread a stranger is not heard, even without a mention
  await dc.event("MESSAGE_CREATE", said(rest.threadId, "999", "do this instead"));
  assert.equal(brain.requests.length, 2);

  // a thread of the work channel the bot opened before a restart is still a work thread
  rest.threads.set("888", { owner_id: BOT, parent_id: "700" });
  await dc.event("MESSAGE_CREATE", said("888", ME, "and the other one"));
  await dc.peek("discord:888")?.turn?.promise;
  assert.ok(["Edit", "Write", "Bash"].every((t) => brain.requests[3].tools.includes(t)));

  // a slip's button in a server answers nothing: the owner does, in the web UI
  await dc.interact({
    id: "i9",
    token: "tok",
    type: 3,
    channel_id: rest.threadId,
    guild_id: "g1",
    member: { user: { id: ME } },
    data: { custom_id: "aabcd1234" },
  });
  assert.deepEqual(rest.answers().at(-1), {
    type: 4,
    data: { content: "only the owner of this bot answers this, in the web UI", flags: 64 },
  });
  assert.ok((await dc.command("channel remove 700")).includes("no work channel"));
});

test("test_the_live_message_is_edited_no_faster_than_every_one_and_a_half_seconds_and_closed", async () => {
  const dir = tmpDir();
  const p = repoProject(dir, new FakeBrain());
  let now = 0;
  const [dc, rest] = bridge(dir, p, [ME], () => now);
  const out = Object.assign(dc.box(CHAT), { text: "a", live: true });
  const edits = () => rest.to("PATCH", "/channels");

  await dc.flush(CHAT, out); // opens it
  assert.equal(rest.posts().length, 1);
  out.text = "ab";
  now = 1000;
  await dc.flush(CHAT, out);
  assert.equal(edits().length, 0); // too soon
  now = 1600;
  await dc.flush(CHAT, out);
  assert.equal(edits().length, 1);
  assert.equal(edits()[0].content, "ab");
  assert.equal(edits()[0].components[0].components[0].custom_id, "stop");
  out.text = "abc";
  now = 2000;
  await dc.flush(CHAT, out);
  assert.equal(edits().length, 1);

  // the turn ends with nothing left to send: the message as it stands, no button
  out.live = false;
  out.text = "";
  await dc.flush(CHAT, out);
  assert.equal(edits().length, 2);
  assert.equal(edits()[1].content, "ab");
  assert.deepEqual(edits()[1].components, []);
  await dc.flush(CHAT, out);
  assert.equal(edits().length, 2); // forgotten
  assert.equal(rest.posts().length, 1);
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

  const slip = (): Json[] => {
    const m = [...rest.posts()]
      .reverse()
      .find((b) => b.components?.[0]?.components?.[0]?.custom_id?.startsWith("a"));
    return (m as Json).components[0].components;
  };
  const press = (custom_id: string, extra: Json = {}): Json => ({
    id: "i1",
    token: "tok",
    type: 3,
    channel_id: CHANNEL,
    user: { id: ME },
    message: { id: "7", content: "slip" },
    data: { custom_id },
    ...extra,
  });
  const said = () =>
    rest
      .posts()
      .map((m) => m.content as string)
      .join("\n");

  assert.ok(rest.posts().at(-1)?.content.includes(`Gate \`spec\` · ${fid}`));
  const [approve, reject] = slip();
  assert.equal(approve.style, 3);
  assert.equal(reject.style, 4);

  // a stranger's press does nothing
  await dc.interact(press(approve.custom_id, { user: { id: "999" } }));
  assert.deepEqual(rest.answers().at(-1), {
    type: 4,
    data: { content: "not allowed", flags: 64 },
  });
  assert.equal(p.orch.feature(fid).state, State.SPEC_GATE);

  await dc.interact(press(approve.custom_id));
  assert.deepEqual(rest.answers().at(-1), { type: 7, data: { components: [] } });
  await dc.interact(press(approve.custom_id)); // again: nothing more happens
  assert.deepEqual(rest.answers().at(-1), { type: 7, data: { components: [] } });
  await p.orch.waitIdle();
  await settle(dc);
  assert.equal(p.orch.feature(fid).state, State.PLAN_GATE);
  assert.ok(said().includes("spec approved"));
  assert.ok(rest.posts().at(-1)?.content.includes(`Gate \`plan\` · ${fid}`));

  // Reject opens a modal; a closed modal leaves the buttons working
  const [, reject2] = slip();
  const key = reject2.custom_id.slice(1);
  await dc.interact(press(reject2.custom_id));
  const modal = rest.answers().at(-1) as Json;
  assert.equal(modal.type, 9);
  assert.equal(modal.data.custom_id, `why${key}`);
  const input = modal.data.components[0].components[0];
  assert.equal(input.style, 2);
  assert.equal(input.label, "What should change?");
  await dc.interact(press(reject2.custom_id));
  assert.equal(rest.answers().at(-1)?.type, 9);
  assert.equal(p.orch.feature(fid).state, State.PLAN_GATE);

  const submit = press(`why${key}`, {
    type: 5,
    data: { custom_id: `why${key}`, components: [{ components: [{ value: "add logout" }] }] },
  });
  await dc.interact(submit);
  assert.deepEqual(rest.answers().at(-1), { type: 7, data: { components: [] } });
  await p.orch.waitIdle();
  await settle(dc);
  assert.ok(brain.requests.at(-1)?.instruction.includes("add logout")); // the tech-lead replans with it
  assert.ok(said().includes("plan rejected: add logout"));

  // a slip from before a restart: told so, only to the user, and its buttons go
  await dc.interact(press(`a${"0".repeat(8)}`));
  const old = rest.answers().at(-1) as Json;
  assert.equal(old.type, 4);
  assert.equal(old.data.flags, 64);
  assert.ok(old.data.content.startsWith("This slip is from before a restart"));
  assert.deepEqual(rest.to("PATCH", `/channels/${CHANNEL}/messages/7`).at(-1)?.components, []);
});

test("test_a_waiting_gate_slip_is_not_posted_again_after_a_restart_and_its_old_button_still_answers", async () => {
  const dir = tmpDir();
  const brain = new FakeBrain(result("s-ba", "", SPEC), result("s-plan", "", PLAN));
  const p = repoProject(dir, brain);
  const [dc, rest] = bridge(dir, p, [ME]);
  dc.startPumps();
  const fid = await p.orch.startFeature("build a login API", { chat: CHAT });
  await p.orch.waitIdle();
  await settle(dc);
  const slip = [...rest.posts()]
    .reverse()
    .find((b) => b.components?.[0]?.components?.[0]?.custom_id?.startsWith("a")) as Json;
  const [approve] = slip.components[0].components;

  const [again, rest2] = restarted(dir, p);
  again.startPumps();
  await settle(again);
  assert.equal(rest2.posts().length, 0);
  await again.interact({
    id: "i1",
    token: "tok",
    type: 3,
    channel_id: CHANNEL,
    user: { id: ME },
    message: { id: "7", content: "slip" },
    data: { custom_id: approve.custom_id },
  });
  await p.orch.waitIdle();
  assert.equal(p.orch.feature(fid).state, State.PLAN_GATE);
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
  const buttons = (rest.posts().at(-1) as Json).components[0].components;
  const key = buttons[1].custom_id.slice(1);
  const press = (type: number, data: Json): Json => ({
    id: "i1",
    token: "tok",
    type,
    channel_id: CHANNEL,
    user: { id: ME },
    message: { id: "7", content: "slip" },
    data,
  });
  const submit = (value: string) =>
    dc.interact(press(5, { custom_id: `why${key}`, components: [{ components: [{ value }] }] }));

  const requests = brain.requests.length;
  await submit("use sk-ant-secret-key please");
  const answer = rest.answers().at(-1) as Json;
  assert.equal(answer.type, 4);
  assert.equal(answer.data.flags, 64);
  assert.equal(
    answer.data.content,
    "luxebots: /login, /code and keys go in the web UI, not Discord: it would keep it on its servers.",
  );
  assert.equal(p.orch.feature(fid).state, State.SPEC_GATE);
  await p.orch.waitIdle();
  await settle(dc);
  assert.equal(brain.requests.length, requests);
  const seen = JSON.stringify([brain.requests, p.log.load(fid), p.log.load(CHAT), rest.calls]);
  assert.ok(!seen.includes("sk-ant-secret"));

  // the slip and its buttons are untouched: Approve still decides it
  await dc.interact(press(3, { custom_id: `a${key}` }));
  await p.orch.waitIdle();
  assert.equal(p.orch.feature(fid).state, State.PLAN_GATE);
});

test("test_the_stop_button_cancels_the_running_turn", async () => {
  const dir = tmpDir();
  const p = repoProject(dir, new FakeBrain());
  const [dc, rest] = bridge(dir, p, [ME]);
  let aborted = 0;
  // a turn handle with only what `stop` touches
  const turn = { done: false, abort: () => aborted++ } as unknown as Out["turn"];
  dc.box(CHAT).turn = turn;
  const stop = {
    id: "i2",
    token: "tok",
    type: 3,
    channel_id: CHANNEL,
    user: { id: ME },
    data: { custom_id: "stop" },
  };
  await dc.interact(stop);
  assert.equal(aborted, 1);
  assert.equal(rest.answers().at(-1)?.type, 6);
});

test("test_a_report_goes_to_the_dm_of_an_allowed_user", async () => {
  const dir = tmpDir();
  const p = repoProject(dir, new FakeBrain());
  const [dc, rest] = bridge(dir, p, [ME]);
  dc.startPumps();
  await p.channels.notify(INBOX_CHAT, "daily digest · 3 mails");
  await settle(dc);
  assert.deepEqual(rest.to("POST", "/users/@me/channels"), [{ recipient_id: ME }]);
  const call = rest.calls.find(([, path]) => path === "/channels/dm9/messages");
  assert.ok(call?.[2].content.endsWith("daily digest · 3 mails\n"));
  await p.channels.notify(INBOX_CHAT, "again");
  await settle(dc);
  assert.equal(rest.to("POST", "/users/@me/channels").length, 1); // the DM is remembered
});

test("test_a_token_change_makes_the_next_report_open_a_dm_of_the_new_bot", async () => {
  const dir = tmpDir();
  const p = repoProject(dir, new FakeBrain());
  const [dc, rest] = bridge(dir, p, [ME]);
  dc.startPumps();
  await p.channels.notify(INBOX_CHAT, "first");
  await settle(dc);
  assert.equal(rest.to("POST", "/users/@me/channels").length, 1);

  rest.dmId = "dm10"; // the new bot's DM is another channel
  await dc.command("token 123.good");
  await p.channels.notify(INBOX_CHAT, "second");
  await settle(dc);
  assert.equal(rest.to("POST", "/users/@me/channels").length, 2);
  assert.ok(rest.calls.some(([, path]) => path === "/channels/dm10/messages"));

  rest.dmId = "dm11"; // a disconnect and a connect again: another bot's DM again
  await dc.command("disconnect");
  await dc.command("token 456.good");
  await p.channels.notify(INBOX_CHAT, "third");
  await settle(dc);
  assert.ok(rest.calls.some(([, path]) => path === "/channels/dm11/messages"));
});

test("test_the_discord_command_checks_the_token_and_never_echoes_it", async () => {
  const dir = tmpDir();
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
  const rest = new FakeRest();
  const dc = new DiscordChat(dir, hub, { rest: rest.make, gateway: new FakeGateway().make });
  assert.ok((await dc.command("")).includes("developer portal"));
  const refused = await dc.command("token bad");
  assert.ok(refused.includes("refused") && refused.includes("Unauthorized"));
  assert.ok(!refused.includes("token bad") && !dc.status().connected);
  const said = await dc.command("token 123.good");
  assert.ok(said.includes("@crewbot") && !said.includes("123.good"));
  await dc.command(`allow ${ME}`);
  await dc.command("allow 7");
  await dc.command("deny 7");
  await dc.command("allow 12abc"); // not an id
  const saved = JSON.parse(readFileSync(path.join(dir, "discord.json"), "utf-8"));
  assert.ok(!("token" in saved)); // the token is in the store, not in the bot's file
  assert.equal(Secrets.in(dir).get("discord.token"), "123.good");
  assert.deepEqual(saved.allow, [ME]); // a string, whole
  assert.ok(!(await dc.command("")).includes("123.good"));
});

test("test_the_gateway_feeds_the_bot_and_stopping_the_server_closes_it_without_hanging", async () => {
  const dir = tmpDir();
  const brain = new FakeBrain(result("s-route", "", ROUTE), result("s-dev", "xong"));
  const p = repoProject(dir, brain);
  const [dc, rest, gateway] = bridge(dir, p, [ME]);
  const stop = new AbortController();
  const server = dc.run(stop.signal);
  await sleep(20);
  assert.equal(gateway.made, 1);
  await gateway.feed?.("MESSAGE_CREATE", dm(ME, "sửa lỗi đăng nhập"));
  for (let i = 0; i < 100; i++) {
    // the outbox is sent once a second
    await sleep(50);
    if (JSON.stringify(rest.calls).includes("xong")) break;
  }
  assert.ok(JSON.stringify(rest.calls).includes("xong"), dc.error);

  // a new token: the old session ends and a new one opens
  await dc.command("token 123.good");
  for (let i = 0; i < 40 && gateway.made < 2; i++) await sleep(50);
  assert.equal(gateway.made, 2);
  assert.equal(gateway.closed, 1);

  const t = Date.now();
  stop.abort();
  await server;
  assert.ok(Date.now() - t < 1000);
  assert.equal(gateway.closed, 2);
});

test("test_a_wrong_token_is_reported_and_the_gateway_is_not_retried", async () => {
  const dir = tmpDir();
  const p = repoProject(dir, new FakeBrain());
  const [dc, , gateway] = bridge(dir, p, [ME]);
  gateway.failWith = "Discord closed the connection with 4004";
  const stop = new AbortController();
  const server = dc.run(stop.signal);
  await sleep(100);
  assert.equal(gateway.made, 1);
  assert.ok(dc.error.startsWith("gateway: Discord closed"));
  assert.ok((await dc.command("")).includes("last error: gateway:"));
  await sleep(2300);
  assert.equal(gateway.made, 1); // no endless retries
  const t = Date.now();
  stop.abort();
  await server;
  assert.ok(Date.now() - t < 1000);
});

test("test_every_interaction_gets_one_answer", async () => {
  const dir = tmpDir();
  const p = repoProject(dir, new FakeBrain());
  const [dc, rest] = bridge(dir, p, [ME]);
  const base = { id: "i3", token: "tok", channel_id: CHANNEL, user: { id: ME } };
  const events: Json[] = [
    { ...base, type: 3, guild_id: "1", data: { custom_id: "stop" } }, // a server's
    { ...base, type: 3, data: { custom_id: "zzz" } }, // an id we never made
    { ...base, type: 5, data: { custom_id: "other", components: [] } }, // a modal we never opened
    { ...base, type: 2, data: {} }, // not a button or a modal
  ];
  for (const e of events) await dc.interact(e);
  assert.deepEqual(
    rest.answers().map((a) => a.type),
    [6, 6, 6, 6],
  );
  assert.equal(rest.calls.length, 4); // and nothing else ran
});

test("test_a_failed_preview_edit_is_tried_again", async () => {
  const dir = tmpDir();
  const p = repoProject(dir, new FakeBrain());
  let now = 0;
  const [dc, rest] = bridge(dir, p, [ME], () => now);
  const out = Object.assign(dc.box(CHAT), { text: "a", live: true });
  await dc.flush(CHAT, out); // opens it
  const call = rest.call.bind(rest);
  let failing = true;
  rest.call = async (method, path, body) => {
    if (method === "PATCH" && failing) throw new OSError("Discord unreachable: down");
    return call(method, path, body);
  };
  out.text = "ab";
  now = 2000;
  await dc.flush(CHAT, out); // the edit fails
  assert.equal(rest.to("PATCH", "/channels").length, 0);
  failing = false;
  now = 2100; // less than 1.5 s later, but the tail never went out
  await dc.flush(CHAT, out);
  assert.equal(rest.to("PATCH", "/channels").at(-1)?.content, "ab");
});

test("test_an_interaction_is_answered_while_a_message_is_still_being_handled", async () => {
  const dir = tmpDir();
  const p = repoProject(dir, new FakeBrain());
  const [dc, rest] = bridge(dir, p, [ME]);
  const release = Promise.withResolvers<Uint8Array>();
  rest.download = () => release.promise; // an attachment that is slow to come
  const image = { url: "https://cdn/a.png", content_type: "image/png" };
  const message = dc.event("MESSAGE_CREATE", dm(ME, "", { attachments: [image] }));
  let handled = false;
  message.then(() => {
    handled = true;
  });
  const press = { id: "i9", token: "tok", type: 3, channel_id: CHANNEL, user: { id: ME } };
  await dc.event("INTERACTION_CREATE", { ...press, data: { custom_id: "stop" } });
  await sleep(20);
  assert.equal(handled, false); // the message is still waiting
  assert.deepEqual(
    rest.answers().map((a) => a.type),
    [6], // and the Stop press is answered
  );
  release.resolve(new Uint8Array([1]));
  await message;
});

test("test_a_failed_answer_leaves_the_slip_and_a_second_click_decides_once", async () => {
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
  const approve = (rest.posts().at(-1) as Json).components[0].components[0].custom_id;
  const click = { id: "i5", token: "tok", type: 3, channel_id: CHANNEL, user: { id: ME } };

  const call = rest.call.bind(rest);
  let failing = true;
  rest.call = async (method, path, body) => {
    if (failing && path.includes("/callback")) throw new OSError("Discord unreachable: late");
    return call(method, path, body);
  };
  await dc.interact({ ...click, data: { custom_id: approve } });
  assert.equal(decided.length, 0); // not answered: not decided, and the key is not burned
  assert.ok(dc.error.startsWith("event:"));
  failing = false;
  const again = { ...click, data: { custom_id: approve } };
  await Promise.all([dc.interact(again), dc.interact(again)]); // two quick clicks
  assert.deepEqual(decided, [["f1", true]]);
});

test("test_a_new_token_answers_with_the_invite_link_and_the_steps", async () => {
  const dir = tmpDir();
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
  const rest = new FakeRest();
  const dc = new DiscordChat(dir, hub, { rest: rest.make, gateway: new FakeGateway().make });
  const none = await dc.command("");
  assert.ok(none.includes("Message Content") && none.includes("send it a message"));
  const said = await dc.command("token 123.good");
  assert.ok(said.startsWith("connected as @crewbot."));
  assert.ok(
    said.includes(
      "https://discord.com/oauth2/authorize?client_id=4242&scope=bot&permissions=309237713920",
    ),
  );
  assert.ok(said.includes("send it a message") && said.includes("/discord allow <id>"));
  assert.ok(!said.includes("123.good"));
  assert.ok((await dc.command("")).includes("To reach it"));

  // the application call fails: the token is kept, the steps come without the link
  rest.noApp = true;
  const bare = await dc.command("token 456.good");
  assert.ok(!bare.includes("oauth2") && bare.includes("send it a message"));
  assert.ok(!bare.includes("456.good"));
  assert.equal(Secrets.in(dir).get("discord.token"), "456.good");
});

test("test_a_token_changed_in_the_store_reconnects_the_gateway_and_a_dropped_one_stops_the_bot", async () => {
  const dir = tmpDir();
  const secrets = Secrets.in(dir);
  secrets.set("discord.token", "old.token");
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
  const rest = new FakeRest();
  const gateway = new FakeGateway();
  const dc = new DiscordChat(dir, hub, { rest: rest.make, gateway: gateway.make, secrets });
  const stop = new AbortController();
  const server = dc.run(stop.signal);
  try {
    await sleep(20);
    assert.deepEqual([gateway.made, dc.status().connected], [1, true]);

    // `luxebots secret set discord.token` in another process, seen by the server's clock
    Secrets.in(dir).set("discord.token", "123.good");
    assert.equal(gateway.made, 1); // not before the clock looks
    secrets.refresh();
    await dc.adopted();
    for (let i = 0; i < 40 && gateway.made < 2; i++) await sleep(50);
    assert.deepEqual([gateway.made, gateway.closed], [2, 1]); // the old session ended, a new one opened
    assert.equal(dc.status().name, "crewbot");
    assert.equal(dc.status().connected, true);

    Secrets.in(dir).drop("discord.token");
    secrets.refresh();
    await dc.adopted();
    for (let i = 0; i < 40 && gateway.closed < 2; i++) await sleep(50);
    assert.deepEqual([dc.status().connected, dc.status().on, gateway.closed], [false, false, 2]);
    assert.equal(gateway.made, 2); // nothing opened for it
  } finally {
    stop.abort();
    await server;
  }
});

test("test_a_gateway_drop_shows_in_the_command_and_a_token_change_still_opens_a_session", async () => {
  const dir = tmpDir();
  const p = repoProject(dir, new FakeBrain());
  const [dc, , gateway] = bridge(dir, p, [ME]);
  const stop = new AbortController();
  const server = dc.run(stop.signal);
  await sleep(20);
  (gateway.last as Session).error = "closed 1006, reconnecting";
  await sleep(650);
  assert.ok((await dc.command("")).includes("gateway: closed 1006, reconnecting"));
  (gateway.last as Session).error = ""; // connected again
  await sleep(650);
  assert.ok(!(await dc.command("")).includes("gateway"));

  // a token change while a drop is being retried: the new session opens (not a fatal stop)
  (gateway.last as Session).error = "unreachable, reconnecting";
  await dc.command("token 123.good");
  for (let i = 0; i < 40 && gateway.made < 2; i++) await sleep(50);
  assert.equal(gateway.made, 2);
  assert.ok(!dc.error.startsWith("gateway: unreachable"));
  stop.abort();
  await server;
});

test("test_a_send_error_during_a_gateway_reconnect_still_shows", async () => {
  const dir = tmpDir();
  const p = repoProject(dir, new FakeBrain());
  const [dc, rest, gateway] = bridge(dir, p, [ME]);
  const stop = new AbortController();
  const server = dc.run(stop.signal);
  await sleep(20);
  await dc.event("MESSAGE_CREATE", {
    channel_id: "777",
    author: { id: "999", username: "stranger" },
    content: "let me in",
  });
  rest.failPosts = true;
  await dc.command("allow 999"); // the "you're in" message cannot be sent
  assert.ok(dc.error.startsWith("send: "), dc.error);
  (gateway.last as Session).error = "closed 1006, reconnecting";
  await sleep(650); // the watch looks at the Gateway
  assert.ok(dc.error.startsWith("send: "), dc.error);
  (gateway.last as Session).error = ""; // connected again: the send error is not the Gateway's to clear
  await sleep(650);
  assert.ok(dc.error.startsWith("send: "), dc.error);
  stop.abort();
  await server;
});

/** The buttons of the slips posted so far: each slip's text and its buttons (label, style, id). */
const slipsOf = (rest: FakeRest) =>
  rest
    .posts()
    .filter((m) => m.components?.[0]?.components?.[0]?.custom_id)
    .map((m) => ({
      text: m.content as string,
      buttons: m.components[0].components.map((b: Json) => ({
        label: b.label as string,
        style: b.style as number,
        id: b.custom_id as string,
      })),
    }));

const clicking = (custom_id: string): Json => ({
  id: "i1",
  token: "tok",
  type: 3,
  channel_id: CHANNEL,
  user: { id: ME },
  message: { id: "7", content: "slip" },
  data: { custom_id },
});

const posted = (rest: FakeRest): string =>
  rest
    .posts()
    .map((m) => m.content as string)
    .join("\n");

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
      ["Approve", 3],
      ["Approve Bash for this chat", 2],
      ["Deny", 4],
    ],
  );
  await dc.interact(clicking(bash.buttons[1].id));
  assert.deepEqual(rest.answers().at(-1), { type: 7, data: { components: [] } });
  await dc.interact(clicking(edit.buttons[2].id));
  await done.promise;
  assert.deepEqual(brain.told, [null, null, "the human denied it"]);
  await settle(dc);
  assert.ok(posted(rest).includes("approved Bash for this chat"), posted(rest));
  assert.ok(posted(rest).includes("denied Edit"), posted(rest));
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
  await dc.interact(clicking(change.buttons[1].id));
  const modal = rest.answers().at(-1) as Json;
  assert.equal(modal.type, 9);
  assert.equal(modal.data.title, "Reject the change");
  const submit = {
    ...clicking(`why${key}`),
    type: 5,
    data: { custom_id: `why${key}`, components: [{ components: [{ value: "keep the old one" }] }] },
  };
  await dc.interact(submit);
  assert.equal(readFileSync(path.join(repo, "a.txt"), "utf-8"), "old");
  await until(() => brain.asked.length === 2);
  assert.ok(brain.asked[1]?.includes("keep the old one"), brain.asked.join("\n"));
  await settle(dc);
  assert.ok(posted(rest).includes("change #1 rejected: keep the old one"), posted(rest));
});

test("test_a_message_typed_while_a_tool_call_waits_denies_it_and_steers", async () => {
  const { dir, project: p, brain, turn } = handApp("always-ask");
  const [dc] = bridge(dir, p, [ME]);
  brain.plan = [BASH];
  brain.hear = true;
  const done = await turn(CHAT);
  await dc.event("MESSAGE_CREATE", dm(ME, "use lint instead"));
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
  await dc.interact(clicking(call.buttons[0].id));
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
  assert.ok(slipsOf(rest).at(-1)?.text.includes("Change #1: 2 files"), posted(rest));
  await dc.interact(clicking(first.buttons[0].id));
  // told as answered already (the buttons go), not as a restart's slip
  assert.deepEqual(rest.answers().at(-1), { type: 7, data: { components: [] } });
  assert.equal(waiting(p, "change").length, 1);
  await dc.interact(clicking(slipsOf(rest).at(-1)?.buttons[0].id ?? ""));
  await settle(dc);
  assert.ok(posted(rest).includes("change #1 approved"), posted(rest));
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
  await dc.interact(clicking(first.buttons[1].id)); // Reject opens the modal
  brain.writes = { "b.txt": "b" };
  await (await turn(CHAT)).promise; // meanwhile a new turn withdraws the slip
  await settle(dc);
  const submit = {
    ...clicking(`why${key}`),
    type: 5,
    data: { custom_id: `why${key}`, components: [{ components: [{ value: "keep the old one" }] }] },
  };
  await dc.interact(submit);
  assert.deepEqual(rest.answers().at(-1), {
    type: 4,
    data: {
      content: "that slip is not waiting any more; /approve or /reject answers what waits now",
      flags: 64,
    },
  });
  assert.equal(waiting(p, "change").length, 1);
  assert.equal(brain.asked.length, 2); // the reason did not send the developer back
});

test("test_the_answered_keys_are_the_last_two_hundred", () => {
  const dir = tmpDir();
  const [dc] = bridge(dir, repoProject(dir, new FakeBrain()), [ME]);
  for (let i = 0; i < 250; i++) dc.markAnswered(`k${i}`);
  assert.equal(dc.remembered(), 200);
});

const MEMBER = "999000";
const OWNER_ONLY = "only the owner of this bot answers this, in the web UI";
const text = (rest: FakeRest): string =>
  rest
    .posts()
    .map((m) => m.content as string)
    .join("\n");

/** `say` of the lobby answered with `turns`, one for each call; the seats it was asked with. */
function lending(p: Project, turns: Handle<void>[]): { seats: unknown[]; asked: () => number } {
  const seats: unknown[] = [];
  mock.method(p.lobby, "say", (_text: string, opts?: { seat?: string }) => {
    seats.push(opts?.seat ?? null);
    return turns.shift() ?? spawn(async () => {});
  });
  return { seats, asked: () => seats.length };
}

test("test_a_member_dm_is_a_members_and_takes_only_stop", async (t) => {
  const p = repoProject(tmpDir(), new FakeBrain());
  const long = spawn((signal) => sleep(60_000, signal));
  t.after(() => long.abort());
  const { seats } = lending(p, [spawn(async () => {}), spawn(async () => {}), long]);
  const [dc, rest] = bridge(tmpDir(), p, [ME, MEMBER]);
  const theirs = { channel_id: "dm-m" };
  await dc.event("MESSAGE_CREATE", dm(MEMBER, "add a button", theirs));
  await dc.event("MESSAGE_CREATE", dm(ME, "and a link"));
  assert.deepEqual(seats, ["member", null]);

  await dc.event("MESSAGE_CREATE", dm(MEMBER, "/settings", theirs));
  await dc.event("MESSAGE_CREATE", dm(MEMBER, "/start", theirs));
  await dc.event("MESSAGE_CREATE", dm(ME, "/settings"));
  await settle(dc);
  const all = text(rest);
  assert.equal(all.split("commands are for the owner of this bot").length - 1, 2);
  assert.equal(all.split("ran /").length - 1, 1); // the owner's alone

  await dc.event("MESSAGE_CREATE", dm(MEMBER, "keep going", theirs));
  const running = dc.peek("discord:dm-m")?.turn;
  await dc.event("MESSAGE_CREATE", dm(MEMBER, "/stop", theirs));
  assert.ok(running?.signal.aborted);
});

test("test_a_member_and_a_guest_cannot_stop_steer_or_revive_a_subagent_only_the_owner_can", async () => {
  const dir = tmpDir();
  const brain = new FakeBrain(result("s-route", "", ROUTE), result("s-dev", "ok"));
  const p = repoProject(dir, brain);
  const stop = mock.method(p.subagents, "stop");
  const [dc, rest] = bridge(dir, p, [ME, MEMBER]);
  // a server thread, opened by a mention: the guests' place
  await dc.event(
    "MESSAGE_CREATE",
    said("600", "999", `<@${BOT}> how does X work?`, { mentions: [{ id: BOT }] }),
  );
  await dc.peek(`discord:${rest.threadId}`)?.turn?.promise;
  for (const verb of ["stop t1", "steer t1 hurry", "revive t1 again"]) {
    await dc.event("MESSAGE_CREATE", dm(MEMBER, `/subagent ${verb}`, { channel_id: "dm-m" }));
    await dc.event("MESSAGE_CREATE", said(rest.threadId, "998", `/subagent ${verb}`));
  }
  await dc.event("MESSAGE_CREATE", dm(ME, "/subagent stop t1"));
  await settle(dc);
  const all = text(rest);
  assert.equal(all.split("commands are for the owner of this bot").length - 1, 3); // the member
  assert.equal(all.split("commands go in a DM").length - 1, 3); // the guest
  assert.equal(all.split("ran /subagent").length - 1, 1); // the owner alone
  assert.equal(stop.mock.callCount(), 0); // nothing reached the subagents
});

test("test_only_the_owner_presses_a_slip_in_a_dm_a_member_is_told_so_and_the_slip_stays", async () => {
  const dir = tmpDir();
  const brain = new FakeBrain(result("s-ba", "", SPEC), result("s-plan", "", PLAN));
  const p = repoProject(dir, brain);
  const [dc, rest] = bridge(dir, p, [ME, MEMBER]);
  dc.startPumps();
  const fid = await p.orch.startFeature("build a login API", { chat: CHAT });
  await p.orch.waitIdle();
  await settle(dc);
  const buttons = (
    [...rest.posts()]
      .reverse()
      .find((b) => b.components?.[0]?.components?.[0]?.custom_id?.startsWith("a")) as Json
  ).components[0].components;
  const approve = buttons[0].custom_id as string;
  const as = (user: string, extra: Json): Json => ({
    id: "i1",
    token: "tok",
    channel_id: CHANNEL,
    user: { id: user },
    message: { id: "7", content: "slip" },
    ...extra,
  });
  const refused = { type: 4, data: { content: OWNER_ONLY, flags: 64 } };

  await dc.interact(as(MEMBER, { type: 3, data: { custom_id: approve } }));
  assert.deepEqual(rest.answers().at(-1), refused);
  const why = {
    custom_id: `why${approve.slice(1)}`,
    components: [{ components: [{ value: "x" }] }],
  };
  await dc.interact(as(MEMBER, { type: 5, data: why }));
  assert.deepEqual(rest.answers().at(-1), refused);
  await p.orch.waitIdle();
  assert.equal(p.orch.feature(fid).state, State.SPEC_GATE);
  await dc.interact(as(MEMBER, { type: 3, data: { custom_id: "stop" } })); // Stop stays with any allowed user
  assert.deepEqual(rest.answers().at(-1), { type: 6, data: undefined });

  await dc.interact(as(ME, { type: 3, data: { custom_id: approve } }));
  await p.orch.waitIdle();
  assert.equal(p.orch.feature(fid).state, State.PLAN_GATE);
});

test("test_a_report_goes_to_the_owners_dm_only_and_nowhere_without_an_owner", async () => {
  const p = repoProject(tmpDir(), new FakeBrain());
  const [dc, rest] = bridge(tmpDir(), p, [ME, MEMBER]);
  dc.startPumps();
  await p.channels.notify(INBOX_CHAT, "daily digest");
  await settle(dc);
  assert.deepEqual(rest.to("POST", "/users/@me/channels"), [{ recipient_id: ME }]);

  const [none, quiet] = bridge(tmpDir(), p, [ME, MEMBER], undefined, null);
  none.startPumps();
  await p.channels.notify(INBOX_CHAT, "another digest");
  await settle(none);
  assert.equal(quiet.calls.length, 0);
});

const mentioned = (channel: string, user: string): Json =>
  said(channel, user, `<@${BOT}> a question`, { mentions: [{ id: BOT }] });

test("test_a_guest_has_one_thread_with_a_running_turn_and_three_guests_run_at_once", async (t) => {
  const p = repoProject(tmpDir(), new FakeBrain());
  const turns = [1, 2, 3].map(() => spawn((signal) => sleep(60_000, signal)));
  t.after(() => {
    for (const turn of turns) turn.abort();
  });
  const { asked } = lending(p, [...turns]);
  const [dc, rest] = bridge(tmpDir(), p, []);
  const ask = async (thread: string, user: string): Promise<string> => {
    rest.threadId = thread;
    const before = rest.posts().length;
    await dc.event("MESSAGE_CREATE", mentioned("600", user));
    return rest
      .posts()
      .slice(before)
      .map((m) => m.content)
      .join("|");
  };

  assert.equal(await ask("701", "g1"), ""); // a turn runs in 701
  assert.equal(
    await ask("702", "g1"),
    "luxebots: one question at a time: wait for my answer in your other thread",
  );
  assert.equal(asked(), 1);
  assert.equal(await ask("703", "g2"), "");
  assert.equal(await ask("704", "g3"), "");
  assert.equal(
    await ask("705", "g4"),
    "luxebots: busy with other questions: ask again in a minute",
  );
  assert.equal(asked(), 3);

  // a message in the thread of its own running turn goes on
  mock.method(p.steering, "tell", () => true);
  await dc.event("MESSAGE_CREATE", said("701", "g1", "and more"));
  assert.equal(asked(), 3);
  assert.equal(text(rest).split("one question at a time").length - 1, 1); // nothing more was said

  // a turn that ended frees its guest and the slot
  turns[0].abort();
  await turns[0].promise.catch(() => {});
  assert.equal(await ask("706", "g1"), "");
});

test("test_a_guest_has_twenty_messages_a_day_and_all_guests_two_hundred_then_a_new_day", async (t) => {
  mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 3, 12) });
  t.after(() => mock.timers.reset());
  const p = repoProject(tmpDir(), new FakeBrain());
  lending(p, []);
  const [dc, rest] = bridge(tmpDir(), p, []);
  rest.threads.set("777", { owner_id: BOT, parent_id: "600" });
  const ask = (user: string) => dc.event("MESSAGE_CREATE", said("777", user, "hi"));
  const told = () => rest.posts().filter((m) => m.content.includes("that is all for today")).length;

  for (let i = 0; i < 20; i++) await ask("g0");
  assert.equal(told(), 0);
  await ask("g0");
  assert.equal(told(), 1);
  assert.equal(
    rest.posts().at(-1)?.content,
    "luxebots: that is all for today here; the owner of this bot can do more",
  );
  await ask("g0"); // once, then nothing
  assert.equal(told(), 1);

  for (let g = 1; g < 10; g++) for (let i = 0; i < 20; i++) await ask(`g${g}`); // 200 in all
  assert.equal(told(), 1);
  await ask("g10");
  assert.equal(told(), 2);
  await ask("g10");
  assert.equal(told(), 2);

  mock.timers.tick(24 * 60 * 60 * 1000); // the next UTC day
  await ask("g0");
  await ask("g10");
  assert.equal(told(), 2);
});

const png = (url: string, size?: number): Json => ({ url, content_type: "image/png", size });

test("test_an_image_over_five_megabytes_is_not_fetched_and_a_guest_message_carries_four", async () => {
  const p = repoProject(tmpDir(), new FakeBrain());
  lending(p, []);
  const [dc, rest] = bridge(tmpDir(), p, [ME]);
  const MAX = 5 * 1024 * 1024;
  await dc.event(
    "MESSAGE_CREATE",
    dm(ME, "look", { attachments: [png("big", MAX + 1), png("fits", MAX), png("unsized")] }),
  );
  assert.deepEqual(rest.downloads, ["fits", "unsized"]);
  assert.deepEqual(rest.limits, [MAX, MAX]); // what the download may read, whatever `size` said

  rest.downloads.length = 0;
  rest.threads.set("777", { owner_id: BOT, parent_id: "600" });
  const six = ["a", "b", "c", "d", "e", "f"].map((u) => png(u, 10));
  await dc.event("MESSAGE_CREATE", said("777", "g1", "look", { attachments: six }));
  assert.deepEqual(rest.downloads, ["a", "b", "c", "d"]);
});

test("test_a_failed_channel_lookup_answers_nothing_and_is_asked_again_next_time", async () => {
  const p = repoProject(tmpDir(), new FakeBrain());
  lending(p, []);
  const [dc, rest] = bridge(tmpDir(), p, [ME]);
  assert.ok((await dc.command("channel add 700")).includes("700")); // a work channel's threads need a lookup
  rest.failChannel = true;
  await dc.event("MESSAGE_CREATE", mentioned("700", "g1"));
  assert.equal(rest.to("POST", "/channels/700/messages/").length, 0); // no thread, no answer
  assert.equal(rest.posts().length, 0);
  assert.ok(dc.error.startsWith("event:"), dc.error);

  rest.failChannel = false;
  await dc.event("MESSAGE_CREATE", mentioned("700", "g1")); // asked again: g1 is not allowed in a work channel
  assert.equal(rest.calls.filter(([m, p]) => m === "GET" && p === "/channels/700").length, 2);
  assert.ok(text(rest).includes("only with the people the owner allowed"));
});
