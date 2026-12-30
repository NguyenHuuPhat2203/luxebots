import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { mock, type TestContext, test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { Secrets } from "../src/core/secrets.ts";
import { GUILD_MESSAGES, MESSAGE_CONTENT } from "../src/integrations/discord.ts";
import { INBOX_CHAT } from "../src/mail/inbox.ts";
import { State } from "../src/orchestrator/state.ts";
import { DiscordChat } from "../src/server/chat_apps/discord_chat.ts";
import type { Hub } from "../src/server/chat_apps/hub.ts";
import type { ChatOutbox } from "../src/server/chat_apps/outbox.ts";
import type { Project } from "../src/server/project.ts";
import { sleep, startTask, type TaskHandle } from "../src/std/aio.ts";
import { SystemFailureError } from "../src/std/errors.ts";
import type { Json } from "../src/std/values.ts";
import {
  BOT,
  CHANNEL,
  CHAT,
  clicking,
  type DiscordBody,
  directMessage,
  discordBridge,
  FakeGateway,
  FakeRest,
  lending,
  MEMBER,
  mentioned,
  OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER,
  png,
  repoProject,
  restarted,
  said,
  sentText,
  settle,
  slipButtons,
  slipsOf,
  watched,
} from "./support/discord_kit.ts";
import { toolCallerApp, waitingSlips } from "./support/hand.ts";
import { eventually, present, temporaryFolder } from "./support/helpers.ts";
import { PLAN, ROUTE, result, SPEC } from "./support/scripts.ts";

const WATCH_EVERY_MS = 5;
const RETRY_DELAY_MS = 5;
const SEVERAL_RETRIES_MS: number = 10 * RETRY_DELAY_MS;

function bare(folder: string, discordRest: FakeRest, secrets?: Secrets): DiscordChat {
  const hub: Hub = {
    currentProject: () => {
      throw new Error("unused");
    },
    projects: () => [],
    command: async () => {},
    knownRepos: () => [],
    switchRepo: () => {},
    loggedIn: async () => true,
    changed: () => {},
  };
  return new DiscordChat(folder, hub, {
    rest: discordRest.make,
    gateway: new FakeGateway().make,
    secrets,
  });
}

async function everyInteractionGetsOneAnswerAServersButtonAnIdWeNeverMadeAModalWeNeverOpened(): Promise<void> {
  const folder = temporaryFolder();
  const project = repoProject(folder, new FakeBrain());
  const { bridge: discord, rest: discordRest } = discordBridge({
    dir: folder,
    project,
    allow: [OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER, MEMBER],
  });
  const base = {
    id: "i3",
    token: "tok",
    type: 3,
    channel_id: CHANNEL,
    user: { id: OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER },
  };
  const events: Json[] = [
    { ...base, type: 3, guild_id: "1", data: { custom_id: "stop" } },
    { ...base, type: 3, data: { custom_id: "zzz" } },
    { ...base, type: 5, data: { custom_id: "other", components: [] } },
    { ...base, type: 2, data: {} },
  ];
  for (const event of events) await discord.interact(event);
  assert.deepEqual(
    discordRest.answers().map((a) => a.type),
    [6, 6, 6, 6],
  );
  assert.equal(discordRest.calls.length, 4, "and nothing else ran");

  let aborted = 0;
  discord.outboxOf(CHAT).turn = {
    done: false,
    abort: () => aborted++,
  } as unknown as ChatOutbox["turn"];
  const stop = { ...base, id: "i2", data: { custom_id: "stop" } };
  await discord.interact(stop);
  assert.equal(
    aborted,
    1,
    "the stop button cancels the running turn of an allowed user; Stop stays with any allowed user",
  );
  assert.equal(discordRest.answers().at(-1)?.type, 6);
  await discord.interact({ ...stop, user: { id: MEMBER } });
  assert.equal(aborted, 2);
  assert.deepEqual(discordRest.answers().at(-1), { type: 6, data: undefined });

  const release = Promise.withResolvers<Uint8Array>();
  discordRest.download = (): Promise<Uint8Array> => release.promise;
  const image = { url: "https://cdn/a.png", content_type: "image/png" };
  const message = discord.event(
    "MESSAGE_CREATE",
    directMessage(OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER, "", { attachments: [image] }),
  );
  let handled = false;
  message.then(() => {
    handled = true;
  });
  const answers = discordRest.answers().length;
  await discord.event("INTERACTION_CREATE", {
    ...base,
    id: "i9",
    type: 3,
    data: { custom_id: "stop" },
  });
  await sleep(20);
  assert.equal(handled, false, "the message is still waiting");
  assert.deepEqual(
    discordRest
      .answers()
      .slice(answers)
      .map((a) => a.type),
    [6],
  );
  release.resolve(new Uint8Array([1]));
  await message;
}

test("test_a_discord_dm_is_a_lobby_chat_its_owner_alone_can_use_and_every_interaction_gets_one_answer", async () => {
  {
    const folder = temporaryFolder();
    const brain = new FakeBrain(
      result("s-route", "", ROUTE),
      result("s-dev", "**Chào** @everyone"),
    );
    const project = repoProject(folder, brain);
    const { bridge: discord, rest: discordRest } = discordBridge({
      dir: folder,
      project,
      allow: [OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER],
    });

    await discord.event("MESSAGE_CREATE", directMessage("999", "hi"));
    await discord.event("MESSAGE_CREATE", directMessage("999", "again"));
    assert.equal(discordRest.posts().length, 1, "told its id once");
    assert.ok(brain.requests.length === 0);
    assert.ok(discordRest.posts()[0].content.startsWith("luxebots: I asked the owner of this bot"));

    await discord.event(
      "MESSAGE_CREATE",
      directMessage(OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER, "hi", {
        author: { id: OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER, bot: true },
      }),
    );
    await discord.event(
      "MESSAGE_CREATE",
      directMessage(OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER, "hi", { guild_id: "1" }),
    );
    assert.equal(
      discord.outboxIfAny(CHAT),
      undefined,
      "a bot's message and a server message are not for us",
    );

    await discord.event(
      "MESSAGE_CREATE",
      directMessage(OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER, "/login api sk-ant-secret"),
    );
    await discord.event(
      "MESSAGE_CREATE",
      directMessage(OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER, "/discord token abc"),
    );
    await discord.event(
      "MESSAGE_CREATE",
      directMessage(OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER, "xin chào"),
    );
    const out = discord.outboxIfAny(CHAT);
    assert.ok(out?.turn);
    await discord.flush(CHAT, out);
    const live = present(discordRest.posts().at(-1));
    assert.equal(live.components?.[0]?.components?.[0]?.custom_id, "stop");
    assert.deepEqual(live.allowed_mentions, { parse: [] });
    assert.ok(!live.content.includes("sk-ant-secret"));
    await out.turn?.promise;
    await settle(discord);

    const edit = present(discordRest.callsTo("PATCH", `/channels/${CHANNEL}/messages/m2`).at(-1));
    assert.ok(edit.content?.includes("**Chào** @everyone"), JSON.stringify(discordRest.calls));
    assert.deepEqual(edit.components, []);
    assert.equal(discordRest.posts().filter((m) => m.content.includes("Chào")).length, 0);
    assert.ok(discordRest.posts().some((m) => m.content.includes("go in the web UI")));
    assert.ok(!JSON.stringify(discordRest.calls).includes("sk-ant-secret"));
    const log = project.log.load(CHAT);
    const human = log.find((m) => m.type === "human");
    assert.equal(human?.type === "human" ? human.text : null, "xin chào");

    await discord.event(
      "MESSAGE_CREATE",
      directMessage(OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER, "", {
        attachments: [
          { url: "https://cdn/a.png", content_type: "image/png" },
          { url: "https://cdn/b.txt", content_type: "text/plain" },
        ],
      }),
    );
    assert.deepEqual(discordRest.downloads, ["https://cdn/a.png"]);
  }
  await everyInteractionGetsOneAnswerAServersButtonAnIdWeNeverMadeAModalWeNeverOpened();
});

test("test_a_mention_in_a_server_opens_a_thread_where_anyone_asks_the_developer_only_reads_and_subagents_stay_with_the_owner", async () => {
  const folder = temporaryFolder();
  const brain = new FakeBrain(
    result("s-route", "", ROUTE),
    result("s-dev", "X reads the file."),
    result("s-route2", "", ROUTE),
    result("s-dev", "Y too."),
    result("s-route3", "", ROUTE),
    result("s-dev", "ok"),
  );
  const project = repoProject(folder, brain);
  const stopSubagent = mock.method(project.subagents, "stop");
  const { bridge: discord, rest: discordRest } = discordBridge({
    dir: folder,
    project,
    allow: [OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER, MEMBER],
  });
  const thread = `discord:${discordRest.threadId}`;

  await discord.event(
    "MESSAGE_CREATE",
    said("600", "999", `<@${BOT}> how does X work?`, { mentions: [{ id: BOT }] }),
  );
  assert.deepEqual(discordRest.callsTo("POST", "/channels/600/messages/"), [
    { name: "how does X work?", auto_archive_duration: 1440 },
  ]);
  assert.ok(!discordRest.posts().some((m) => m.content.includes("I asked the owner")));
  await discord.outboxIfAny(thread)?.turn?.promise;
  const developerRun = brain.requests[1];
  assert.equal(developerRun.instruction, "u999: how does X work?");
  assert.ok(
    !developerRun.access.tools.some((t) => ["Edit", "Write", "Bash"].includes(t)),
    developerRun.access.tools.join(),
  );
  assert.ok(
    developerRun.access.tools.includes("WebSearch") &&
      !developerRun.access.tools.includes("WebFetch"),
    "a search, no page opened from here",
  );
  assert.equal(developerRun.access.readRoot, developerRun.cwd, "it reads only inside the repo");
  assert.ok(developerRun.access.sandbox.deniedCommands.includes("Read(**/.env)"));
  assert.ok(developerRun.systemPrompt.includes("read-only"));

  await discord.event("MESSAGE_CREATE", said(discordRest.threadId, "998", "and Y?"));
  await discord.outboxIfAny(thread)?.turn?.promise;
  assert.equal(
    brain.requests[3].instruction,
    "u998: and Y?",
    "in its thread, anyone goes on without a mention",
  );

  await discord.event("MESSAGE_CREATE", said(discordRest.threadId, "998", "/discord allow 998"));
  await settle(discord);
  assert.ok(
    discordRest.posts().some((m) => m.content.includes("commands go in a DM")),
    "a command is not taken from a server, and nothing else there is for the bot",
  );
  assert.ok(!(await discord.command("")).includes("998"));
  await discord.event("MESSAGE_CREATE", said("600", "998", "lunch?"));
  await discord.event("MESSAGE_CREATE", said("600", "998", "", { type: 18 }));
  assert.equal(discord.outboxIfAny("discord:600"), undefined);
  assert.equal(brain.requests.length, 4);

  const count = (needle: string): number => sentText(discordRest).split(needle).length - 1;
  const [owners, guests] = [
    count("commands are for the owner of this bot"),
    count("commands go in a DM"),
  ];
  for (const verb of ["stop t1", "steer t1 hurry", "revive t1 again"]) {
    await discord.event(
      "MESSAGE_CREATE",
      directMessage(MEMBER, `/subagent ${verb}`, { channel_id: "dm-m" }),
    );
    await discord.event("MESSAGE_CREATE", said(discordRest.threadId, "998", `/subagent ${verb}`));
  }
  await discord.event(
    "MESSAGE_CREATE",
    directMessage(OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER, "/subagent stop t1"),
  );
  await settle(discord);
  assert.equal(count("commands are for the owner of this bot") - owners, 3, "the member");
  assert.equal(count("commands go in a DM") - guests, 3, "the guest");
  assert.equal(count("ran /subagent"), 1, "the owner alone");
  assert.equal(stopSubagent.mock.callCount(), 0, "nothing reached the subagents");

  const refused = count("commands are for the owner of this bot");
  await discord.event("MESSAGE_CREATE", directMessage(MEMBER, "/start", { channel_id: "dm-m" }));
  await settle(discord);
  assert.equal(
    count("commands are for the owner of this bot") - refused,
    1,
    "a member's /start is refused too, like any command",
  );

  const call = discordRest.call.bind(discordRest);
  discordRest.call = async (method: string, path: string, body?: Json): Promise<Json> => {
    if (path.endsWith("/threads"))
      throw new SystemFailureError(
        "Discord answered 400 Cannot execute action on this channel type",
      );
    return call(method, path, body);
  };
  await discord.event(
    "MESSAGE_CREATE",
    said("650", "999", "why?", { type: 19, referenced_message: { author: { id: BOT } } }),
  );
  const out = discord.outboxIfAny("discord:650");
  assert.ok(out?.turn);
  await out.turn.promise;
  assert.equal(brain.requests[5].instruction, "u999: why?");
});

test("test_a_portal_without_the_message_content_intent_leaves_mentions_working_and_says_so", async () => {
  const folder = temporaryFolder();
  const project = repoProject(folder, new FakeBrain());
  const { bridge: discord, gateway } = discordBridge({
    dir: folder,
    project,
    allow: [OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER],
    watchEveryMs: WATCH_EVERY_MS,
    retryDelayMs: RETRY_DELAY_MS,
  });
  gateway.failWith = "Discord closed the connection with 4014";
  gateway.once = true;
  const stop = new AbortController();
  const server = discord.run(stop.signal);
  await eventually(
    "the gateway is opened again without the refused intent",
    () => gateway.made === 2,
  );
  assert.equal(gateway.intents[0] & MESSAGE_CONTENT, MESSAGE_CONTENT);
  assert.equal(gateway.intents[1] & MESSAGE_CONTENT, 0);
  assert.equal(gateway.intents[1] & GUILD_MESSAGES, GUILD_MESSAGES);
  assert.ok(discord.error.startsWith("no Message Content intent"), discord.error);
  stop.abort();
  await server;
});

test("test_in_a_work_channel_only_allowed_users_talk_the_developer_writes_and_a_failed_channel_lookup_is_asked_again", async () => {
  const folder = temporaryFolder();
  const brain = new FakeBrain(
    result("s-route", "", ROUTE),
    result("s-dev", "fixed"),
    result("s-route2", "", ROUTE),
    result("s-dev", "fixed too"),
  );
  const project = repoProject(folder, brain);
  const { bridge: discord, rest: discordRest } = discordBridge({
    dir: folder,
    project,
    allow: [OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER],
  });
  assert.ok((await discord.command("channel add 700")).includes("700"));
  assert.ok((await discord.command("")).includes("work channels"));
  const mention = { mentions: [{ id: BOT }] };

  await discord.event("MESSAGE_CREATE", said("700", "999", `<@${BOT}> fix it`, mention));
  assert.ok(
    discordRest.posts().at(-1)?.content.includes("only with the people the owner allowed"),
    "someone the owner did not allow is told once, in the channel, and nothing runs",
  );
  assert.equal(discordRest.callsTo("POST", "/channels/700/messages/").length, 0);

  await discord.event(
    "MESSAGE_CREATE",
    said("700", OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER, `<@${BOT}> fix the bug`, mention),
  );
  await discord.outboxIfAny(`discord:${discordRest.threadId}`)?.turn?.promise;
  const developerRun = brain.requests[1];
  assert.equal(
    developerRun.instruction.split("\n")[0],
    `u${OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER}: fix the bug`,
  );
  assert.ok(
    ["Edit", "Write", "Bash", "WebSearch", "WebFetch"].every((t) =>
      developerRun.access.tools.includes(t),
    ),
    developerRun.access.tools.join(),
  );
  assert.equal(
    developerRun.access.readRoot,
    developerRun.cwd,
    "a member reads only inside the repo too (lobby: `confined: seat !== null`)",
  );

  await discord.event("MESSAGE_CREATE", said(discordRest.threadId, "999", "do this instead"));
  assert.equal(
    brain.requests.length,
    2,
    "in the work thread a stranger is not heard, even without a mention",
  );

  discordRest.threads.set("888", { owner_id: BOT, parent_id: "700" });
  await discord.event(
    "MESSAGE_CREATE",
    said("888", OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER, "and the other one"),
  );
  await discord.outboxIfAny("discord:888")?.turn?.promise;
  assert.ok(
    ["Edit", "Write", "Bash"].every((t) => brain.requests[3].access.tools.includes(t)),
    "a thread of the work channel the bot opened before a restart is still a work thread",
  );

  await discord.interact({
    id: "i9",
    token: "tok",
    type: 3,
    channel_id: discordRest.threadId,
    guild_id: "g1",
    member: { user: { id: OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER } },
    data: { custom_id: "aabcd1234" },
  });
  assert.deepEqual(discordRest.answers().at(-1), {
    type: 4,
    data: { content: "only the owner of this bot answers this, in the web UI", flags: 64 },
  });

  await settle(discord);
  const told = (): number =>
    sentText(discordRest).split("only with the people the owner allowed").length - 1;
  const [posts, lookups, was] = [
    discordRest.posts().length,
    discordRest.calls.filter(([m, path]) => m === "GET" && path === "/channels/710").length,
    told(),
  ];
  assert.ok(
    (await discord.command("channel add 710")).includes("710"),
    "a work channel's threads need a lookup",
  );
  discordRest.failChannel = true;
  await discord.event("MESSAGE_CREATE", mentioned("710", "g1"));
  assert.deepEqual(
    discordRest
      .posts()
      .slice(posts)
      .map((m) => m.content),
    [],
    "no thread, no answer",
  );
  assert.ok(discord.error.startsWith("event:"), discord.error);
  discordRest.failChannel = false;
  await discord.event("MESSAGE_CREATE", mentioned("710", "g1"));
  assert.equal(
    discordRest.calls.filter(([m, path]) => m === "GET" && path === "/channels/710").length -
      lookups,
    2,
  );
  assert.equal(told() - was, 1);

  assert.ok((await discord.command("channel remove 700")).includes("710"));
  assert.ok((await discord.command("channel remove 710")).includes("no work channel"));
});

async function oneThreadWithARunningTurnPerGuestAndThreeGuestsAtOnce(
  project: Project,
  turns: TaskHandle<void>[],
): Promise<void> {
  const { asked } = lending(project, [...turns]);
  const { bridge: discord, rest: discordRest } = discordBridge({
    dir: temporaryFolder(),
    project,
    allow: [],
  });
  const ask = async (thread: string, user: string): Promise<string> => {
    discordRest.threadId = thread;
    const before = discordRest.posts().length;
    await discord.event("MESSAGE_CREATE", mentioned("600", user));
    return discordRest
      .posts()
      .slice(before)
      .map((m) => m.content)
      .join("|");
  };

  assert.equal(await ask("701", "g1"), "", "a turn runs in 701");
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

  mock.method(project.steering, "tell", () => true);
  await discord.event("MESSAGE_CREATE", said("701", "g1", "and more"));
  assert.equal(asked(), 3, "a message in the thread of its own running turn goes on");
  assert.equal(
    sentText(discordRest).split("one question at a time").length - 1,
    1,
    "nothing more was said",
  );

  const serverPress = (channel: string, custom_id: string): Json => ({
    id: "i7",
    token: "tok",
    type: 3,
    channel_id: channel,
    guild_id: "g1",
    member: { user: { id: "g1" } },
    data: { custom_id },
  });
  await discord.interact(serverPress("701", "zzz"));
  assert.equal(discordRest.answers().at(-1)?.type, 6);
  await discord.interact(serverPress("701", "stop"));
  assert.equal(discordRest.answers().at(-1)?.type, 6);
  await turns[0].promise.catch(() => {});
  assert.equal(await ask("706", "g1"), "");
}

async function anImageOverFiveMegabytesIsNotFetchedAndAGuestMessageCarriesFour(
  project: Project,
): Promise<void> {
  lending(project, []);
  const { bridge: discord, rest: discordRest } = discordBridge({
    dir: temporaryFolder(),
    project,
    allow: [OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER],
  });
  const MAX = 5 * 1024 * 1024;
  await discord.event(
    "MESSAGE_CREATE",
    directMessage(OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER, "look", {
      attachments: [png("big", MAX + 1), png("fits", MAX), png("unsized")],
    }),
  );
  assert.deepEqual(discordRest.downloads, ["fits", "unsized"]);
  assert.deepEqual(
    discordRest.limits,
    [MAX, MAX],
    "what the download may read, whatever `size` said",
  );

  discordRest.downloads.length = 0;
  discordRest.threads.set("777", { owner_id: BOT, parent_id: "600" });
  const six = ["a", "b", "c", "d", "e", "f"].map((u) => png(u, 10));
  await discord.event("MESSAGE_CREATE", said("777", "g1", "look", { attachments: six }));
  assert.deepEqual(discordRest.downloads, ["a", "b", "c", "d"]);
}

async function twentyMessagesADayForAGuestTwoHundredForAllGuestsThenANewDay(
  context: TestContext,
  project: Project,
): Promise<void> {
  mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 3, 12) });
  context.after(() => mock.timers.reset());
  lending(project, []);
  const { bridge: discord, rest: discordRest } = discordBridge({
    dir: temporaryFolder(),
    project,
    allow: [],
  });
  discordRest.threads.set("777", { owner_id: BOT, parent_id: "600" });
  const ask = (user: string): Promise<void> =>
    discord.event("MESSAGE_CREATE", said("777", user, "hi"));
  const told = (): number =>
    discordRest.posts().filter((m) => m.content.includes("that is all for today")).length;

  for (let i = 0; i < 20; i++) await ask("g0");
  assert.equal(told(), 0);
  await ask("g0");
  assert.equal(told(), 1);
  assert.equal(
    discordRest.posts().at(-1)?.content,
    "luxebots: that is all for today here; the owner of this bot can do more",
  );
  await ask("g0");
  assert.equal(told(), 1);

  for (let guestNumber = 1; guestNumber < 10; guestNumber++)
    for (let i = 0; i < 20; i++) await ask(`guestNumber${guestNumber}`);
  assert.equal(told(), 1);
  await ask("g10");
  assert.equal(told(), 2);
  await ask("g10");
  assert.equal(told(), 2);

  mock.timers.tick(24 * 60 * 60 * 1000);
  await ask("g0");
  await ask("g10");
  assert.equal(told(), 2);
  mock.timers.reset();
}

test("test_a_guest_has_one_running_thread_three_guests_run_at_once_a_day_has_limits_and_images_are_capped", async (context: TestContext) => {
  const project = repoProject(temporaryFolder(), new FakeBrain());
  const turns = [1, 2, 3].map(() => startTask((signal) => sleep(60_000, signal)));
  context.after(() => {
    for (const turn of turns) turn.abort();
  });
  await oneThreadWithARunningTurnPerGuestAndThreeGuestsAtOnce(project, turns);
  await anImageOverFiveMegabytesIsNotFetchedAndAGuestMessageCarriesFour(project);
  await twentyMessagesADayForAGuestTwoHundredForAllGuestsThenANewDay(context, project);
});

test("test_the_live_message_is_edited_no_faster_than_every_one_and_a_half_seconds_closed_and_a_failed_edit_is_tried_again", async () => {
  const folder = temporaryFolder();
  const project = repoProject(folder, new FakeBrain());
  let now = 0;
  const { bridge: discord, rest: discordRest } = discordBridge({
    dir: folder,
    project,
    allow: [OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER],
    clock: () => now,
  });
  const out = Object.assign(discord.outboxOf(CHAT), { text: "a", live: true });
  const edits = (): DiscordBody[] => discordRest.callsTo("PATCH", "/channels");

  await discord.flush(CHAT, out);
  assert.equal(discordRest.posts().length, 1);
  out.text = "ab";
  now = 1000;
  await discord.flush(CHAT, out);
  assert.equal(edits().length, 0, "too soon");
  now = 1600;
  await discord.flush(CHAT, out);
  assert.equal(edits().length, 1);
  assert.equal(edits()[0].content, "ab");
  assert.equal(edits()[0].components?.[0]?.components?.[0]?.custom_id, "stop");
  out.text = "abc";
  now = 2000;
  await discord.flush(CHAT, out);
  assert.equal(edits().length, 1);

  out.live = false;
  out.text = "";
  await discord.flush(CHAT, out);
  assert.equal(
    edits().length,
    2,
    "the turn ends with nothing left to send: the message as it stands, no button",
  );
  assert.equal(edits()[1].content, "ab");
  assert.deepEqual(edits()[1].components, []);
  await discord.flush(CHAT, out);
  assert.equal(edits().length, 2, "forgotten");
  assert.equal(discordRest.posts().length, 1);

  const next = Object.assign(discord.outboxOf(CHAT), { text: "a", live: true });
  await discord.flush(CHAT, next);
  const before = edits().length;
  const call = discordRest.call.bind(discordRest);
  let failing = true;
  discordRest.call = async (method: string, path: string, body?: Json): Promise<Json> => {
    if (method === "PATCH" && failing) throw new SystemFailureError("Discord unreachable: down");
    return call(method, path, body);
  };
  next.text = "ab";
  now = 4000;
  await discord.flush(CHAT, next);
  assert.equal(edits().length, before);
  failing = false;
  now = 4100;
  await discord.flush(CHAT, next);
  assert.equal(edits().at(-1)?.content, "ab");
});

test("test_a_gate_slip_is_answered_with_its_buttons_a_modal_and_a_waiting_slip_is_not_posted_again_after_a_restart", async () => {
  const folder = temporaryFolder();
  const brain = new FakeBrain(
    result("s-ba", "", SPEC),
    result("s-plan", "", PLAN),
    result("s-plan2", "", PLAN),
    result("s-ba2", "", SPEC),
    result("s-plan3", "", PLAN),
  );
  const project = repoProject(folder, brain);
  const { bridge: discord, rest: discordRest } = discordBridge({
    dir: folder,
    project,
    allow: [OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER],
  });
  discord.startPumps();
  const featureId = await project.orch.startFeature("build a login API", { chat: CHAT });
  await project.orch.waitIdle();
  await settle(discord);

  const press = (custom_id: string, extra: Json = {}): Json => ({
    id: "i1",
    token: "tok",
    type: 3,
    channel_id: CHANNEL,
    user: { id: OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER },
    message: { id: "7", content: "slip" },
    data: { custom_id },
    ...extra,
  });
  const posted = (): string =>
    discordRest
      .posts()
      .map((m) => m.content as string)
      .join("\n");

  assert.ok(discordRest.posts().at(-1)?.content.includes(`Gate \`spec\` · ${featureId}`));
  const [approve, reject] = slipButtons(discordRest);
  assert.equal(approve.style, 3);
  assert.equal(reject.style, 4);

  await discord.interact(press(approve.custom_id, { user: { id: "999" } }));
  assert.deepEqual(
    discordRest.answers().at(-1),
    {
      type: 4,
      data: { content: "not allowed", flags: 64 },
    },
    "a stranger's press does nothing",
  );
  assert.equal(project.orch.feature(featureId).state, State.SPEC_GATE);

  const specKey = reject.custom_id.slice(1);
  const modalOf = (key: string, value: string): Json =>
    press(`why${key}`, {
      type: 5,
      data: { custom_id: `why${key}`, components: [{ components: [{ value }] }] },
    });
  const requests = brain.requests.length;
  await discord.interact(modalOf(specKey, "use sk-ant-secret-key please"));
  const answer = present(discordRest.answers().at(-1));
  assert.equal(answer.type, 4);
  assert.equal(answer.data?.flags, 64);
  assert.equal(
    answer.data?.content,
    "luxebots: /login and keys go in the web UI, not Discord: it would keep it on its servers.",
  );
  assert.equal(project.orch.feature(featureId).state, State.SPEC_GATE);
  await project.orch.waitIdle();
  await settle(discord);
  assert.equal(brain.requests.length, requests);
  const seen = JSON.stringify([
    brain.requests,
    project.log.load(featureId),
    project.log.load(CHAT),
    discordRest.calls,
  ]);
  assert.ok(!seen.includes("sk-ant-secret"));

  await discord.interact(press(approve.custom_id));
  assert.deepEqual(discordRest.answers().at(-1), { type: 7, data: { components: [] } });
  await discord.interact(press(approve.custom_id));
  assert.deepEqual(discordRest.answers().at(-1), { type: 7, data: { components: [] } });
  await project.orch.waitIdle();
  await settle(discord);
  assert.equal(project.orch.feature(featureId).state, State.PLAN_GATE);
  assert.ok(posted().includes("spec approved"));
  assert.ok(discordRest.posts().at(-1)?.content.includes(`Gate \`plan\` · ${featureId}`));

  const [, reject2] = slipButtons(discordRest);
  const key = reject2.custom_id.slice(1);
  await discord.interact(press(reject2.custom_id));
  const modal = present(discordRest.answers().at(-1));
  assert.equal(modal.type, 9, "Reject opens a modal; a closed modal leaves the buttons working");
  assert.equal(modal.data?.custom_id, `why${key}`);
  const input = modal.data?.components?.[0]?.components?.[0];
  assert.equal(input?.style, 2);
  assert.equal(input?.label, "What should change?");
  await discord.interact(press(reject2.custom_id));
  assert.equal(discordRest.answers().at(-1)?.type, 9);
  assert.equal(project.orch.feature(featureId).state, State.PLAN_GATE);

  await discord.interact(modalOf(key, "add logout"));
  assert.deepEqual(discordRest.answers().at(-1), { type: 7, data: { components: [] } });
  await project.orch.waitIdle();
  await settle(discord);
  assert.ok(
    brain.requests.at(-1)?.instruction.includes("add logout"),
    "the tech-lead replans with it",
  );
  assert.ok(posted().includes("plan rejected: add logout"));

  await discord.interact(press(`a${"0".repeat(8)}`));
  const old = present(discordRest.answers().at(-1));
  assert.equal(
    old.type,
    4,
    "a slip from before a restart: told so, only to the user, and its buttons go",
  );
  assert.equal(old.data?.flags, 64);
  assert.ok(old.data?.content?.startsWith("This slip is from before a restart"));
  assert.deepEqual(
    discordRest.callsTo("PATCH", `/channels/${CHANNEL}/messages/7`).at(-1)?.components,
    [],
  );

  const kept = await project.orch.startFeature("kept across a restart", { chat: "discord:556" });
  await project.orch.waitIdle();
  await settle(discord);
  const [keep] = slipButtons(discordRest);
  const { bridge: again, rest: restartedRest } = restarted(folder, project);
  again.startPumps();
  await settle(again);
  assert.equal(restartedRest.posts().length, 0);
  await again.interact(press(keep.custom_id));
  await project.orch.waitIdle();
  assert.equal(project.orch.feature(kept).state, State.PLAN_GATE);
});

test("test_a_slip_whose_answer_failed_stays_for_a_second_click_and_the_answered_keys_are_the_last_two_hundred", async () => {
  const folder = temporaryFolder();
  const project = repoProject(folder, new FakeBrain());
  const decided: [string, boolean][] = [];
  project.orch.decide = (async (featureId: string, approved: boolean) => {
    decided.push([featureId, approved]);
    return { gate: "spec", taskId: null, approved };
  }) as typeof project.orch.decide;
  const { bridge: discord, rest: discordRest } = discordBridge({
    dir: folder,
    project,
    allow: [OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER],
  });
  const ask = {
    type: "ask" as const,
    kind: "gate" as const,
    key: "gate:spec:",
    channel: "f1",
    gate: "spec",
    text: "t",
    taskId: null,
  };
  const out = Object.assign(discord.outboxOf(CHAT), {
    slips: [{ project, ask: ask }] as ChatOutbox["slips"],
  });
  await discord.flush(CHAT, out);
  const approve = present(discordRest.posts().at(-1)?.components?.[0]?.components?.[0]?.custom_id);
  const click = {
    id: "i5",
    token: "tok",
    type: 3,
    channel_id: CHANNEL,
    user: { id: OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER },
  };

  const call = discordRest.call.bind(discordRest);
  let failing = true;
  discordRest.call = async (method: string, path: string, body?: Json): Promise<Json> => {
    if (failing && path.includes("/callback"))
      throw new SystemFailureError("Discord unreachable: late");
    return call(method, path, body);
  };
  await discord.interact({ ...click, data: { custom_id: approve } });
  assert.equal(decided.length, 0, "not answered: not decided, and the key is not burned");
  assert.ok(discord.error.startsWith("event:"));
  failing = false;
  const again = { ...click, data: { custom_id: approve } };
  await Promise.all([discord.interact(again), discord.interact(again)]);
  assert.deepEqual(decided, [["f1", true]]);

  for (let i = 0; i < 250; i++) discord.markAnswered(`k${i}`);
  assert.equal(discord.remembered(), 200);
});

test("test_a_reject_reason_typed_in_a_modal_for_a_withdrawn_slip_is_answered_not_dropped", async () => {
  const { dir: folder, repo, project, brain, turn } = toolCallerApp();
  writeFileSync(path.join(repo, "a.txt"), "old");
  const { bridge: discord, rest: discordRest } = discordBridge({
    dir: folder,
    project,
    allow: [OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER],
  });
  discord.startPumps();
  brain.writes = { "a.txt": "new" };
  await (await turn(CHAT)).promise;
  await settle(discord);
  const [first] = slipsOf(discordRest);
  const key = first.buttons[1].id.slice(1);
  await discord.interact(clicking(first.buttons[1].id));
  const modal = present(discordRest.answers().at(-1));
  assert.equal(modal.type, 9);
  assert.equal(modal.data?.title, "Reject the change");
  brain.writes = { "b.txt": "b" };
  await (await turn(CHAT)).promise;
  await settle(discord);
  const submit = {
    ...clicking(`why${key}`),
    type: 5,
    data: { custom_id: `why${key}`, components: [{ components: [{ value: "keep the old one" }] }] },
  };
  await discord.interact(submit);
  assert.deepEqual(discordRest.answers().at(-1), {
    type: 4,
    data: {
      content: "that slip is not waiting any more; /approve or /reject answers what waits now",
      flags: 64,
    },
  });
  assert.equal(waitingSlips(project, "change").length, 1);
  assert.equal(brain.asked.length, 2, "the reason did not send the developer back");
  assert.equal(readFileSync(path.join(repo, "a.txt"), "utf-8"), "new");
});

test("test_a_report_goes_to_the_dm_of_an_allowed_user_which_is_remembered_until_the_bot_changes", async () => {
  const folder = temporaryFolder();
  const project = repoProject(folder, new FakeBrain());
  const { bridge: discord, rest: discordRest } = discordBridge({
    dir: folder,
    project,
    allow: [OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER],
  });
  discord.startPumps();
  await project.channels.notify(INBOX_CHAT, "daily digest · 3 mails");
  await settle(discord);
  assert.deepEqual(discordRest.callsTo("POST", "/users/@me/channels"), [
    { recipient_id: OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER },
  ]);
  const call = discordRest.calls.find(([, path]) => path === "/channels/dm9/messages");
  assert.ok(String(call?.[2]?.content).endsWith("daily digest · 3 mails\n"));
  await project.channels.notify(INBOX_CHAT, "again");
  await settle(discord);
  assert.equal(
    discordRest.callsTo("POST", "/users/@me/channels").length,
    1,
    "the DM is remembered",
  );

  discordRest.dmId = "dm10";
  await discord.command("token 123.good");
  await project.channels.notify(INBOX_CHAT, "second");
  await settle(discord);
  assert.equal(
    discordRest.callsTo("POST", "/users/@me/channels").length,
    2,
    "a token change makes the next report open a DM of the new bot",
  );
  assert.ok(discordRest.calls.some(([, path]) => path === "/channels/dm10/messages"));

  discordRest.dmId = "dm11";
  await discord.command("disconnect");
  await discord.command("token 456.good");
  await project.channels.notify(INBOX_CHAT, "third");
  await settle(discord);
  assert.ok(discordRest.calls.some(([, path]) => path === "/channels/dm11/messages"));
});

test("test_the_discord_command_checks_the_token_never_echoes_it_and_answers_with_the_invite_link_and_the_steps", async () => {
  const folder = temporaryFolder();
  const discordRest = new FakeRest();
  const discord = bare(folder, discordRest);
  const none = await discord.command("");
  assert.ok(none.includes("developer portal"));
  assert.ok(none.includes("Message Content") && none.includes("send it a message"));
  const refused = await discord.command("token bad");
  assert.ok(refused.includes("refused") && refused.includes("Unauthorized"));
  assert.ok(!refused.includes("token bad") && !discord.status().connected);
  const said = await discord.command("token 123.good");
  assert.ok(said.startsWith("connected as @crewbot."));
  assert.ok(said.includes("@crewbot") && !said.includes("123.good"));
  assert.ok(
    said.includes(
      "https://discord.com/oauth2/authorize?client_id=4242&scope=bot&permissions=309237713920",
    ),
  );
  assert.ok(said.includes("send it a message") && said.includes("/discord allow <id>"));
  assert.ok((await discord.command("")).includes("To reach it"));
  await discord.command(`allow ${OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER}`);
  await discord.command("allow 7");
  await discord.command("deny 7");
  await discord.command("allow 12abc");
  const saved = JSON.parse(readFileSync(path.join(folder, "discord.json"), "utf-8"));
  assert.ok(!("token" in saved), "the token is in the store, not in the bot's file");
  assert.equal(Secrets.inHome(folder).get("discord.token"), "123.good");
  assert.deepEqual(saved.allow, [OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER], "a string, whole");
  assert.ok(!(await discord.command("")).includes("123.good"));

  discordRest.noApp = true;
  const bareSteps = await discord.command("token 456.good");
  assert.ok(
    !bareSteps.includes("oauth2") && bareSteps.includes("send it a message"),
    "the application call fails: the token is kept, the steps come without the link",
  );
  assert.ok(!bareSteps.includes("456.good"));
  assert.equal(Secrets.inHome(folder).get("discord.token"), "456.good");
});

test("test_a_token_changed_in_the_store_reconnects_the_gateway_and_a_dropped_one_stops_the_bot", async () => {
  const folder = temporaryFolder();
  const secrets = Secrets.inHome(folder);
  secrets.set("discord.token", "old.token");
  const discordRest = new FakeRest();
  const gateway = new FakeGateway();
  const hub: Hub = {
    currentProject: () => {
      throw new Error("unused");
    },
    projects: () => [],
    command: async () => {},
    knownRepos: () => [],
    switchRepo: () => {},
    loggedIn: async () => true,
    changed: () => {},
  };
  const discord = new DiscordChat(folder, hub, {
    rest: discordRest.make,
    gateway: gateway.make,
    secrets,
  });
  const stop = new AbortController();
  const server = discord.run(stop.signal);
  try {
    await eventually("the gateway session opens", () => gateway.made === 1);
    assert.deepEqual([gateway.made, discord.status().connected], [1, true]);

    Secrets.inHome(folder).set("discord.token", "123.good");
    assert.equal(
      gateway.made,
      1,
      "`luxebots secret set discord.token` in another process, seen by the server's clock; not before the clock looks",
    );
    secrets.refresh();
    await discord.adopted();
    await eventually("a new session opens for the new token", () => gateway.made >= 2);
    assert.deepEqual(
      [gateway.made, gateway.closed],
      [2, 1],
      "the old session ended, a new one opened",
    );
    assert.equal(discord.status().name, "crewbot");
    assert.equal(discord.status().connected, true);

    Secrets.inHome(folder).drop("discord.token");
    secrets.refresh();
    await discord.adopted();
    await eventually("the session of the dropped token closes", () => gateway.closed >= 2);
    assert.deepEqual(
      [discord.status().connected, discord.status().on, gateway.closed],
      [false, false, 2],
    );
    assert.equal(gateway.made, 2, "nothing opened for it");
  } finally {
    stop.abort();
    await server;
  }
});

test("test_the_gateway_feeds_the_bot_shows_a_drop_and_a_send_error_opens_a_new_session_on_a_token_change_and_closes_when_stopped", async () => {
  const folder = temporaryFolder();
  const brain = new FakeBrain(result("s-route", "", ROUTE), result("s-dev", "xong"));
  const project = repoProject(folder, brain);
  const {
    bridge: discord,
    rest: discordRest,
    gateway,
  } = discordBridge({
    dir: folder,
    project,
    allow: [OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER],
    watchEveryMs: WATCH_EVERY_MS,
    retryDelayMs: RETRY_DELAY_MS,
  });
  const stop = new AbortController();
  const server = discord.run(stop.signal);
  await eventually("the gateway session opens", () => gateway.made === 1);
  assert.equal(gateway.made, 1);
  await gateway.feed?.(
    "MESSAGE_CREATE",
    directMessage(OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER, "sửa lỗi đăng nhập"),
  );
  await eventually("the developer's answer reaches Discord", () =>
    JSON.stringify(discordRest.calls).includes("xong"),
  );
  assert.ok(JSON.stringify(discordRest.calls).includes("xong"), discord.error);

  await discord.command("token 123.good");
  await eventually("a new session opens for the new token", () => gateway.made >= 2);
  assert.equal(gateway.made, 2, "a new token: the old session ends and a new one opens");
  assert.equal(gateway.closed, 1);

  present(gateway.last).error = "closed 1006, reconnecting";
  await watched(gateway.last);
  assert.ok(
    (await discord.command("")).includes("gateway: closed 1006, reconnecting"),
    "a gateway drop shows in the command and clears when connected again",
  );
  present(gateway.last).error = "";
  await watched(gateway.last);
  assert.ok(!(await discord.command("")).includes("gateway"));

  present(gateway.last).error = "unreachable, reconnecting";
  await discord.command("token 456.good");
  await eventually("a new session opens after the drop", () => gateway.made >= 3);
  assert.equal(
    gateway.made,
    3,
    "a token change while a drop is being retried: the new session opens (not a fatal stop)",
  );
  assert.ok(!discord.error.startsWith("gateway: unreachable"));

  await discord.event("MESSAGE_CREATE", {
    channel_id: "777",
    author: { id: "999", username: "stranger" },
    content: "let me in",
  });
  discordRest.failPosts = true;
  await discord.command("allow 999");
  assert.ok(discord.error.startsWith("send: "), discord.error);
  present(gateway.last).error = "closed 1006, reconnecting";
  await watched(gateway.last);
  assert.ok(discord.error.startsWith("send: "), discord.error);
  present(gateway.last).error = "";
  await watched(gateway.last);
  assert.ok(discord.error.startsWith("send: "), discord.error);

  const stoppedAt = Date.now();
  stop.abort();
  await server;
  assert.ok(Date.now() - stoppedAt < 1000);
  assert.equal(gateway.closed, 3);
});

test("test_a_wrong_token_is_reported_and_the_gateway_is_not_retried", async () => {
  const folder = temporaryFolder();
  const project = repoProject(folder, new FakeBrain());
  const { bridge: discord, gateway } = discordBridge({
    dir: folder,
    project,
    allow: [OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER],
    watchEveryMs: WATCH_EVERY_MS,
    retryDelayMs: RETRY_DELAY_MS,
  });
  gateway.failWith = "Discord closed the connection with 4004";
  const stop = new AbortController();
  const server = discord.run(stop.signal);
  await eventually("the refusal shows", () => discord.error.startsWith("gateway:"));
  assert.equal(gateway.made, 1);
  assert.ok(discord.error.startsWith("gateway: Discord closed"));
  assert.ok((await discord.command("")).includes("last error: gateway:"));
  await sleep(SEVERAL_RETRIES_MS);
  assert.equal(gateway.made, 1, "no endless retries");
  const stoppedAt = Date.now();
  stop.abort();
  await server;
  assert.ok(Date.now() - stoppedAt < 1000);
});
