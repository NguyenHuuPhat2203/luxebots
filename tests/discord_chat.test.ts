import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { mock, test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { Secrets } from "../src/core/secrets.ts";
import { GUILD_MESSAGES, MESSAGE_CONTENT } from "../src/integrations/discord.ts";
import { INBOX_CHAT } from "../src/mail/inbox.ts";
import { State } from "../src/orchestrator/state.ts";
import { DiscordChat } from "../src/server/chat_apps/discord_chat.ts";
import type { Hub } from "../src/server/chat_apps/hub.ts";
import type { ChatOutbox } from "../src/server/chat_apps/outbox.ts";
import { sleep, spawn } from "../src/std/aio.ts";
import { OperatingSystemError } from "../src/std/compat.ts";
import {
  BOT,
  bridge,
  CHANNEL,
  CHAT,
  clicking,
  dm,
  FakeGateway,
  FakeRest,
  type FakeSession,
  type Json,
  lending,
  ME,
  MEMBER,
  mentioned,
  PLAN,
  png,
  ROUTE,
  repoProject,
  restarted,
  result,
  SPEC,
  said,
  settle,
  slipsOf,
  text,
} from "./support/discord_kit.ts";
import { eventually, toolCallerApp, waitingSlips } from "./support/hand.ts";
import { tmpDir } from "./support/helpers.ts";

/** A bare Discord bridge over a fake REST, with no project behind it. */
function bare(dir: string, rest: FakeRest, secrets?: Secrets): DiscordChat {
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
  return new DiscordChat(dir, hub, { rest: rest.make, gateway: new FakeGateway().make, secrets });
}

test("test_a_discord_dm_is_a_lobby_chat_its_owner_alone_can_use_and_every_interaction_gets_one_answer", async () => {
  {
    const dir = tmpDir();
    const brain = new FakeBrain(
      result("s-route", "", ROUTE),
      result("s-dev", "**Chào** @everyone"),
    );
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
  }
  {
    // every interaction gets one answer; a server's button, an id we never made, a modal we never opened
    const dir = tmpDir();
    const p = repoProject(dir, new FakeBrain());
    const [dc, rest] = bridge(dir, p, [ME, MEMBER]);
    const base = { id: "i3", token: "tok", type: 3, channel_id: CHANNEL, user: { id: ME } };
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

    // the stop button cancels the running turn of an allowed user; Stop stays with any allowed user
    let aborted = 0;
    dc.box(CHAT).turn = { done: false, abort: () => aborted++ } as unknown as ChatOutbox["turn"];
    const stop = { ...base, id: "i2", data: { custom_id: "stop" } };
    await dc.interact(stop);
    assert.equal(aborted, 1);
    assert.equal(rest.answers().at(-1)?.type, 6);
    await dc.interact({ ...stop, user: { id: MEMBER } });
    assert.equal(aborted, 2);
    assert.deepEqual(rest.answers().at(-1), { type: 6, data: undefined });

    // an interaction is answered while a message is still being handled
    const release = Promise.withResolvers<Uint8Array>();
    rest.download = () => release.promise; // an attachment that is slow to come
    const image = { url: "https://cdn/a.png", content_type: "image/png" };
    const message = dc.event("MESSAGE_CREATE", dm(ME, "", { attachments: [image] }));
    let handled = false;
    message.then(() => {
      handled = true;
    });
    const answers = rest.answers().length;
    await dc.event("INTERACTION_CREATE", {
      ...base,
      id: "i9",
      type: 3,
      data: { custom_id: "stop" },
    });
    await sleep(20);
    assert.equal(handled, false); // the message is still waiting
    assert.deepEqual(
      rest
        .answers()
        .slice(answers)
        .map((a) => a.type),
      [6], // and the Stop press is answered
    );
    release.resolve(new Uint8Array([1]));
    await message;
  }
});

test("test_a_mention_in_a_server_opens_a_thread_where_anyone_asks_the_developer_only_reads_and_subagents_stay_with_the_owner", async () => {
  const dir = tmpDir();
  const brain = new FakeBrain(
    result("s-route", "", ROUTE),
    result("s-dev", "X reads the file."),
    result("s-route2", "", ROUTE),
    result("s-dev", "Y too."),
    result("s-route3", "", ROUTE),
    result("s-dev", "ok"),
  );
  const p = repoProject(dir, brain);
  const stopSubagent = mock.method(p.subagents, "stop");
  const [dc, rest] = bridge(dir, p, [ME, MEMBER]); // the asker is not allowed: a server needs no Allow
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
  assert.equal(dev.readRoot, dev.cwd); // it reads only inside the repo
  assert.ok(dev.sandbox.deniedCommands.includes("Read(**/.env)"));
  assert.ok(dev.systemPrompt.includes("read-only"));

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

  // a member and a guest cannot stop, steer or revive a subagent: only the owner can
  const count = (needle: string) => text(rest).split(needle).length - 1;
  const [owners, guests] = [
    count("commands are for the owner of this bot"),
    count("commands go in a DM"),
  ];
  for (const verb of ["stop t1", "steer t1 hurry", "revive t1 again"]) {
    await dc.event("MESSAGE_CREATE", dm(MEMBER, `/subagent ${verb}`, { channel_id: "dm-m" }));
    await dc.event("MESSAGE_CREATE", said(rest.threadId, "998", `/subagent ${verb}`));
  }
  await dc.event("MESSAGE_CREATE", dm(ME, "/subagent stop t1"));
  await settle(dc);
  assert.equal(count("commands are for the owner of this bot") - owners, 3); // the member
  assert.equal(count("commands go in a DM") - guests, 3); // the guest
  assert.equal(count("ran /subagent"), 1); // the owner alone
  assert.equal(stopSubagent.mock.callCount(), 0); // nothing reached the subagents

  // a member's /start is refused too, like any command
  const refused = count("commands are for the owner of this bot");
  await dc.event("MESSAGE_CREATE", dm(MEMBER, "/start", { channel_id: "dm-m" }));
  await settle(dc);
  assert.equal(count("commands are for the owner of this bot") - refused, 1);

  // a reply to the bot asks too, and a mention in a thread Discord will not split is answered there
  const call = rest.call.bind(rest);
  rest.call = async (method, path, body) => {
    if (path.endsWith("/threads"))
      throw new OperatingSystemError(
        "Discord answered 400 Cannot execute action on this channel type",
      );
    return call(method, path, body);
  };
  await dc.event(
    "MESSAGE_CREATE",
    said("650", "999", "why?", { type: 19, referenced_message: { author: { id: BOT } } }),
  );
  const out = dc.peek("discord:650");
  assert.ok(out?.turn);
  await out.turn.promise;
  assert.equal(brain.requests[5].instruction, "u999: why?");
});

test("test_a_portal_without_the_message_content_intent_leaves_mentions_working_and_says_so", async () => {
  const dir = tmpDir();
  const p = repoProject(dir, new FakeBrain());
  const [dc, , gateway] = bridge(dir, p, [ME]);
  gateway.failWith = "Discord closed the connection with 4014";
  gateway.once = true;
  const stop = new AbortController();
  const server = dc.run(stop.signal);
  await eventually(() => gateway.made === 2);
  assert.equal(gateway.intents[0] & MESSAGE_CONTENT, MESSAGE_CONTENT);
  assert.equal(gateway.intents[1] & MESSAGE_CONTENT, 0);
  assert.equal(gateway.intents[1] & GUILD_MESSAGES, GUILD_MESSAGES);
  assert.ok(dc.error.startsWith("no Message Content intent"), dc.error);
  stop.abort();
  await server;
});

test("test_in_a_work_channel_only_allowed_users_talk_the_developer_writes_and_a_failed_channel_lookup_is_asked_again", async () => {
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
  assert.equal(dev.readRoot, dev.cwd); // a member reads only inside the repo too (lobby: `confined: seat !== null`)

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

  // a failed channel lookup answers nothing and is asked again next time
  await settle(dc); // what the turns above wrote is sent first
  const told = () => text(rest).split("only with the people the owner allowed").length - 1;
  const [posts, lookups, was] = [
    rest.posts().length,
    rest.calls.filter(([m, path]) => m === "GET" && path === "/channels/710").length,
    told(),
  ];
  assert.ok((await dc.command("channel add 710")).includes("710")); // a work channel's threads need a lookup
  rest.failChannel = true;
  await dc.event("MESSAGE_CREATE", mentioned("710", "g1"));
  assert.deepEqual(
    rest
      .posts()
      .slice(posts)
      .map((m) => m.content),
    [],
  ); // no thread, no answer
  assert.ok(dc.error.startsWith("event:"), dc.error);
  rest.failChannel = false;
  await dc.event("MESSAGE_CREATE", mentioned("710", "g1")); // asked again: g1 is not allowed in a work channel
  assert.equal(
    rest.calls.filter(([m, path]) => m === "GET" && path === "/channels/710").length - lookups,
    2,
  );
  assert.equal(told() - was, 1);

  assert.ok((await dc.command("channel remove 700")).includes("710"));
  assert.ok((await dc.command("channel remove 710")).includes("no work channel"));
});

test("test_a_guest_has_one_running_thread_three_guests_run_at_once_a_day_has_limits_and_images_are_capped", async (t) => {
  const p = repoProject(tmpDir(), new FakeBrain());
  const turns = [1, 2, 3].map(() => spawn((signal) => sleep(60_000, signal)));
  t.after(() => {
    for (const turn of turns) turn.abort();
  });
  {
    // one thread with a running turn per guest, and three guests at once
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

    // a button of no verb in a server is only acknowledged; Stop in a server thread stops its turn
    const serverPress = (channel: string, custom_id: string): Json => ({
      id: "i7",
      token: "tok",
      type: 3,
      channel_id: channel,
      guild_id: "g1",
      member: { user: { id: "g1" } },
      data: { custom_id },
    });
    await dc.interact(serverPress("701", "zzz"));
    assert.equal(rest.answers().at(-1)?.type, 6);
    await dc.interact(serverPress("701", "stop"));
    assert.equal(rest.answers().at(-1)?.type, 6);
    await turns[0].promise.catch(() => {}); // a turn that ended frees its guest and the slot
    assert.equal(await ask("706", "g1"), "");
  }
  {
    // an image over five megabytes is not fetched and a guest message carries four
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
  }
  {
    // twenty messages a day for a guest, two hundred for all guests, then a new day
    mock.timers.enable({ apis: ["Date"], now: Date.UTC(2026, 11, 3, 12) });
    t.after(() => mock.timers.reset());
    lending(p, []);
    const [dc, rest] = bridge(tmpDir(), p, []);
    rest.threads.set("777", { owner_id: BOT, parent_id: "600" });
    const ask = (user: string) => dc.event("MESSAGE_CREATE", said("777", user, "hi"));
    const told = () =>
      rest.posts().filter((m) => m.content.includes("that is all for today")).length;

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
    mock.timers.reset();
  }
});

test("test_the_live_message_is_edited_no_faster_than_every_one_and_a_half_seconds_closed_and_a_failed_edit_is_tried_again", async () => {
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

  // a failed preview edit is tried again
  const next = Object.assign(dc.box(CHAT), { text: "a", live: true });
  await dc.flush(CHAT, next); // opens it
  const before = edits().length;
  const call = rest.call.bind(rest);
  let failing = true;
  rest.call = async (method, path, body) => {
    if (method === "PATCH" && failing) throw new OperatingSystemError("Discord unreachable: down");
    return call(method, path, body);
  };
  next.text = "ab";
  now = 4000;
  await dc.flush(CHAT, next); // the edit fails
  assert.equal(edits().length, before);
  failing = false;
  now = 4100; // less than 1.5 s later, but the tail never went out
  await dc.flush(CHAT, next);
  assert.equal(edits().at(-1)?.content, "ab");
});

test("test_a_gate_slip_is_answered_with_its_buttons_a_modal_and_a_waiting_slip_is_not_posted_again_after_a_restart", async () => {
  const dir = tmpDir();
  const brain = new FakeBrain(
    result("s-ba", "", SPEC),
    result("s-plan", "", PLAN),
    result("s-plan2", "", PLAN),
    result("s-ba2", "", SPEC),
    result("s-plan3", "", PLAN),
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
  const posted = () =>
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

  // a key in the Reject modal decides nothing and keeps the slip
  const specKey = reject.custom_id.slice(1);
  const modalOf = (key: string, value: string) =>
    press(`why${key}`, {
      type: 5,
      data: { custom_id: `why${key}`, components: [{ components: [{ value }] }] },
    });
  const requests = brain.requests.length;
  await dc.interact(modalOf(specKey, "use sk-ant-secret-key please"));
  const answer = rest.answers().at(-1) as Json;
  assert.equal(answer.type, 4);
  assert.equal(answer.data.flags, 64);
  assert.equal(
    answer.data.content,
    "luxebots: /login and keys go in the web UI, not Discord: it would keep it on its servers.",
  );
  assert.equal(p.orch.feature(fid).state, State.SPEC_GATE);
  await p.orch.waitIdle();
  await settle(dc);
  assert.equal(brain.requests.length, requests);
  const seen = JSON.stringify([brain.requests, p.log.load(fid), p.log.load(CHAT), rest.calls]);
  assert.ok(!seen.includes("sk-ant-secret"));

  await dc.interact(press(approve.custom_id));
  assert.deepEqual(rest.answers().at(-1), { type: 7, data: { components: [] } });
  await dc.interact(press(approve.custom_id)); // again: nothing more happens
  assert.deepEqual(rest.answers().at(-1), { type: 7, data: { components: [] } });
  await p.orch.waitIdle();
  await settle(dc);
  assert.equal(p.orch.feature(fid).state, State.PLAN_GATE);
  assert.ok(posted().includes("spec approved"));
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

  await dc.interact(modalOf(key, "add logout"));
  assert.deepEqual(rest.answers().at(-1), { type: 7, data: { components: [] } });
  await p.orch.waitIdle();
  await settle(dc);
  assert.ok(brain.requests.at(-1)?.instruction.includes("add logout")); // the tech-lead replans with it
  assert.ok(posted().includes("plan rejected: add logout"));

  // a slip from before a restart: told so, only to the user, and its buttons go
  await dc.interact(press(`a${"0".repeat(8)}`));
  const old = rest.answers().at(-1) as Json;
  assert.equal(old.type, 4);
  assert.equal(old.data.flags, 64);
  assert.ok(old.data.content.startsWith("This slip is from before a restart"));
  assert.deepEqual(rest.to("PATCH", `/channels/${CHANNEL}/messages/7`).at(-1)?.components, []);

  // a waiting gate slip is not posted again after a restart and its old button still answers
  const kept = await p.orch.startFeature("kept across a restart", { chat: "discord:556" });
  await p.orch.waitIdle();
  await settle(dc);
  const [keep] = slip();
  const [again, rest2] = restarted(dir, p);
  again.startPumps();
  await settle(again);
  assert.equal(rest2.posts().length, 0);
  await again.interact(press(keep.custom_id));
  await p.orch.waitIdle();
  assert.equal(p.orch.feature(kept).state, State.PLAN_GATE);
});

test("test_a_slip_whose_answer_failed_stays_for_a_second_click_and_the_answered_keys_are_the_last_two_hundred", async () => {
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
    taskId: null,
  };
  const out = Object.assign(dc.box(CHAT), { slips: [[p, ask]] as ChatOutbox["slips"] });
  await dc.flush(CHAT, out);
  const approve = (rest.posts().at(-1) as Json).components[0].components[0].custom_id;
  const click = { id: "i5", token: "tok", type: 3, channel_id: CHANNEL, user: { id: ME } };

  const call = rest.call.bind(rest);
  let failing = true;
  rest.call = async (method, path, body) => {
    if (failing && path.includes("/callback"))
      throw new OperatingSystemError("Discord unreachable: late");
    return call(method, path, body);
  };
  await dc.interact({ ...click, data: { custom_id: approve } });
  assert.equal(decided.length, 0); // not answered: not decided, and the key is not burned
  assert.ok(dc.error.startsWith("event:"));
  failing = false;
  const again = { ...click, data: { custom_id: approve } };
  await Promise.all([dc.interact(again), dc.interact(again)]); // two quick clicks
  assert.deepEqual(decided, [["f1", true]]);

  for (let i = 0; i < 250; i++) dc.markAnswered(`k${i}`);
  assert.equal(dc.remembered(), 200);
});

test("test_a_reject_reason_typed_in_a_modal_for_a_withdrawn_slip_is_answered_not_dropped", async () => {
  const { dir, repo, project: p, brain, turn } = toolCallerApp();
  writeFileSync(path.join(repo, "a.txt"), "old");
  const [dc, rest] = bridge(dir, p, [ME]);
  dc.startPumps();
  brain.writes = { "a.txt": "new" };
  await (await turn(CHAT)).promise;
  await settle(dc);
  const [first] = slipsOf(rest);
  const key = first.buttons[1].id.slice(1);
  await dc.interact(clicking(first.buttons[1].id)); // Reject opens the modal
  const modal = rest.answers().at(-1) as Json;
  assert.equal(modal.type, 9);
  assert.equal(modal.data.title, "Reject the change");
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
  assert.equal(waitingSlips(p, "change").length, 1);
  assert.equal(brain.asked.length, 2); // the reason did not send the developer back
  assert.equal(readFileSync(path.join(repo, "a.txt"), "utf-8"), "new");
});

test("test_a_report_goes_to_the_dm_of_an_allowed_user_which_is_remembered_until_the_bot_changes", async () => {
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

  // a token change makes the next report open a DM of the new bot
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

test("test_the_discord_command_checks_the_token_never_echoes_it_and_answers_with_the_invite_link_and_the_steps", async () => {
  const dir = tmpDir();
  const rest = new FakeRest();
  const dc = bare(dir, rest);
  const none = await dc.command("");
  assert.ok(none.includes("developer portal"));
  assert.ok(none.includes("Message Content") && none.includes("send it a message"));
  const refused = await dc.command("token bad");
  assert.ok(refused.includes("refused") && refused.includes("Unauthorized"));
  assert.ok(!refused.includes("token bad") && !dc.status().connected);
  const said = await dc.command("token 123.good");
  assert.ok(said.startsWith("connected as @crewbot."));
  assert.ok(said.includes("@crewbot") && !said.includes("123.good"));
  assert.ok(
    said.includes(
      "https://discord.com/oauth2/authorize?client_id=4242&scope=bot&permissions=309237713920",
    ),
  );
  assert.ok(said.includes("send it a message") && said.includes("/discord allow <id>"));
  assert.ok((await dc.command("")).includes("To reach it"));
  await dc.command(`allow ${ME}`);
  await dc.command("allow 7");
  await dc.command("deny 7");
  await dc.command("allow 12abc"); // not an id
  const saved = JSON.parse(readFileSync(path.join(dir, "discord.json"), "utf-8"));
  assert.ok(!("token" in saved)); // the token is in the store, not in the bot's file
  assert.equal(Secrets.in(dir).get("discord.token"), "123.good");
  assert.deepEqual(saved.allow, [ME]); // a string, whole
  assert.ok(!(await dc.command("")).includes("123.good"));

  // the application call fails: the token is kept, the steps come without the link
  rest.noApp = true;
  const bareSteps = await dc.command("token 456.good");
  assert.ok(!bareSteps.includes("oauth2") && bareSteps.includes("send it a message"));
  assert.ok(!bareSteps.includes("456.good"));
  assert.equal(Secrets.in(dir).get("discord.token"), "456.good");
});

test("test_a_token_changed_in_the_store_reconnects_the_gateway_and_a_dropped_one_stops_the_bot", async () => {
  const dir = tmpDir();
  const secrets = Secrets.in(dir);
  secrets.set("discord.token", "old.token");
  const rest = new FakeRest();
  const gateway = new FakeGateway();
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
    await eventually(() => gateway.made >= 2);
    assert.deepEqual([gateway.made, gateway.closed], [2, 1]); // the old session ended, a new one opened
    assert.equal(dc.status().name, "crewbot");
    assert.equal(dc.status().connected, true);

    Secrets.in(dir).drop("discord.token");
    secrets.refresh();
    await dc.adopted();
    await eventually(() => gateway.closed >= 2);
    assert.deepEqual([dc.status().connected, dc.status().on, gateway.closed], [false, false, 2]);
    assert.equal(gateway.made, 2); // nothing opened for it
  } finally {
    stop.abort();
    await server;
  }
});

test("test_the_gateway_feeds_the_bot_shows_a_drop_and_a_send_error_opens_a_new_session_on_a_token_change_and_closes_when_stopped", async () => {
  const dir = tmpDir();
  const brain = new FakeBrain(result("s-route", "", ROUTE), result("s-dev", "xong"));
  const p = repoProject(dir, brain);
  const [dc, rest, gateway] = bridge(dir, p, [ME]);
  const stop = new AbortController();
  const server = dc.run(stop.signal);
  await sleep(20);
  assert.equal(gateway.made, 1);
  await gateway.feed?.("MESSAGE_CREATE", dm(ME, "sửa lỗi đăng nhập"));
  await eventually(() => JSON.stringify(rest.calls).includes("xong")); // the outbox is sent once a second
  assert.ok(JSON.stringify(rest.calls).includes("xong"), dc.error);

  // a new token: the old session ends and a new one opens
  await dc.command("token 123.good");
  await eventually(() => gateway.made >= 2);
  assert.equal(gateway.made, 2);
  assert.equal(gateway.closed, 1);

  // a gateway drop shows in the command and clears when connected again
  (gateway.last as FakeSession).error = "closed 1006, reconnecting";
  await sleep(650);
  assert.ok((await dc.command("")).includes("gateway: closed 1006, reconnecting"));
  (gateway.last as FakeSession).error = ""; // connected again
  await sleep(650);
  assert.ok(!(await dc.command("")).includes("gateway"));

  // a token change while a drop is being retried: the new session opens (not a fatal stop)
  (gateway.last as FakeSession).error = "unreachable, reconnecting";
  await dc.command("token 456.good");
  await eventually(() => gateway.made >= 3);
  assert.equal(gateway.made, 3);
  assert.ok(!dc.error.startsWith("gateway: unreachable"));

  // a send error during a gateway reconnect still shows: it is not the Gateway's to clear
  await dc.event("MESSAGE_CREATE", {
    channel_id: "777",
    author: { id: "999", username: "stranger" },
    content: "let me in",
  });
  rest.failPosts = true;
  await dc.command("allow 999"); // the "you're in" message cannot be sent
  assert.ok(dc.error.startsWith("send: "), dc.error);
  (gateway.last as FakeSession).error = "closed 1006, reconnecting";
  await sleep(650); // the watch looks at the Gateway
  assert.ok(dc.error.startsWith("send: "), dc.error);
  (gateway.last as FakeSession).error = ""; // connected again
  await sleep(650);
  assert.ok(dc.error.startsWith("send: "), dc.error);

  const t = Date.now();
  stop.abort();
  await server;
  assert.ok(Date.now() - t < 1000);
  assert.equal(gateway.closed, 3);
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
