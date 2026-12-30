import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { mock, test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { Secrets } from "../src/core/secrets.ts";
import { INBOX_CHAT } from "../src/mail/inbox.ts";
import { State } from "../src/orchestrator/state.ts";
import type { Hub } from "../src/server/chat_apps/hub.ts";
import type { ChatOutbox } from "../src/server/chat_apps/outbox.ts";
import { SlackChat } from "../src/server/chat_apps/slack_chat.ts";
import { type Handle, sleep, spawn } from "../src/std/aio.ts";
import { OperatingSystemError } from "../src/std/compat.ts";
import { eventually, toolCallerApp, waitingSlips } from "./support/hand.ts";
import { tmpDir } from "./support/helpers.ts";
import { SlackProbe } from "./support/probes.ts";
import {
  answered,
  bridge,
  CHAN,
  CHANNEL,
  CHAT,
  channelSays,
  dm,
  FakeSocket,
  FakeWeb,
  feed,
  GUEST,
  guestChannel,
  type Json,
  lending,
  ME,
  MEMBER,
  MENTION,
  OWNER_ONLY,
  PLAN,
  press,
  ROUTE,
  repoProject,
  result,
  type Session,
  SPEC,
  settle,
  slipButtons,
  slipsOf,
  submit,
  THREAD,
  TOKENS,
  threadOf,
} from "./support/slack_kit.ts";

test("test_a_slack_dm_is_a_lobby_chat_its_owner_alone_can_use_with_images_names_and_interactions_of_its_own", async () => {
  {
    // a stranger is asked once; the owner's message is a lobby turn with a live message that becomes the reply
    const dir = tmpDir();
    const brain = new FakeBrain(
      result("s-route", "", ROUTE),
      result("s-dev", "**Chào** @everyone"),
    );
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
  }
  {
    // an image is fetched with the bot and a big one is refused; a name Slack will not give is the id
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

    rest.failNames = true;
    await feed(dc, "events_api", dm("U999", "hi"));
    assert.deepEqual(
      dc.status().requests.map((r) => r.name),
      ["U999"],
    );
    assert.ok(rest.said().includes("I asked the owner"));
  }
  {
    // an app_mention in a DM is ignored, so the DM message runs normally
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
  }
  {
    // every interaction is answered, and what is not ours runs nothing; a modal after a restart or from a stranger decides nothing
    const dir = tmpDir();
    const p = repoProject(dir, new FakeBrain());
    const [dc, rest] = bridge(dir, p, [ME]);
    const events: [string, Json][] = [
      ["interactive", press("zzz")], // an id we never made
      ["interactive", press("a")], // too short to be a slip's
      [
        "interactive",
        { type: "view_submission", user: { id: ME }, view: { callback_id: "other" } },
      ],
      ["interactive", { type: "shortcut", user: { id: ME } }],
      ["unknown_type", {}],
    ];
    for (const [type, payload] of events) assert.equal(await feed(dc, type, payload), undefined);
    assert.equal(rest.calls.length, 0);

    assert.equal(await feed(dc, "interactive", submit("0".repeat(8), "why not")), undefined);
    const notice = rest.ephemerals().at(-1) as Json;
    assert.deepEqual([notice.channel, notice.user], [CHANNEL, ME]);
    assert.ok(notice.text.startsWith("This slip is from before a restart"));
    assert.equal(
      await feed(dc, "interactive", submit("0".repeat(8), "why not", "U999")),
      undefined,
    );
    assert.deepEqual(rest.ephemerals().at(-1), {
      channel: CHANNEL,
      user: "U999",
      text: "not allowed",
    });
    assert.equal(rest.ephemerals().length, 2);
    assert.equal(rest.updates().length, 0);

    // a command that throws before its ack is recorded and shows in the command
    assert.equal(dc.event("interactive", null as unknown as Json), undefined); // acked all the same
    assert.ok(dc.error.startsWith("event: "), dc.error);
    assert.ok((await dc.command("")).includes("last error: event: "));
  }
});

test("test_slash_lux_is_a_command_typed_in_the_bots_dm_refused_elsewhere_and_run_one_at_a_time_in_order", async () => {
  {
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
  }
  {
    // commands and messages of a chat run one at a time in order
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
  }
  {
    // a /lux from a DM that is not the bot's runs nothing and answers through its response_url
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

    // a DM that cannot be checked runs nothing and says why in the card
    await dc.command("allow U0THREE");
    const call = rest.call.bind(rest);
    rest.call = async (method, params) => {
      if (method === "conversations.open")
        throw new OperatingSystemError("Slack answered 500 down");
      return call(method, params);
    };
    await feed(dc, "slash_commands", lux("D0THREE", "U0THREE"));
    assert.deepEqual(ran, ["/approve f1"]);
    assert.ok(dc.error.startsWith("event:"), dc.error);
  }
});

test("test_the_live_message_is_edited_no_faster_than_every_one_and_a_half_seconds_closed_and_a_failed_edit_is_tried_again", async () => {
  let now = 0;
  const dir = tmpDir();
  const p = repoProject(dir, new FakeBrain());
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

  // a failed preview edit is tried again
  const next = Object.assign(dc.box(CHAT), { text: "a", live: true });
  await dc.flush(CHAT, next); // opens it
  const updates = rest.updates().length;
  const call = rest.call.bind(rest);
  let failing = true;
  rest.call = async (method, params) => {
    if (method === "chat.update" && failing)
      throw new OperatingSystemError("Slack unreachable: down");
    return call(method, params);
  };
  next.text = "ab";
  now = 4000;
  await dc.flush(CHAT, next); // the edit fails
  assert.equal(rest.updates().length, updates);
  assert.ok(dc.error.startsWith("send:"));
  failing = false;
  now = 4100; // less than 1.5 s later, but the tail never went out
  await dc.flush(CHAT, next);
  assert.equal(rest.updates().at(-1)?.text, "ab");
});

test("test_the_stop_button_stops_for_an_allowed_user_alone_and_a_click_runs_while_a_message_is_still_being_handled", async () => {
  const dir = tmpDir();
  const p = repoProject(dir, new FakeBrain());
  const [dc, rest] = bridge(dir, p, [ME, MEMBER]);
  let aborted = 0;
  // a turn handle with only what `stop` touches
  const turn = { done: false, abort: () => aborted++ } as unknown as ChatOutbox["turn"];
  dc.box(CHAT).turn = turn;
  await feed(dc, "interactive", press("stop", { user: { id: "U999" } }));
  assert.equal(aborted, 0);
  assert.equal(rest.ephemerals().at(-1)?.text, "not allowed");
  await feed(dc, "interactive", press("stop", { user: { id: MEMBER } })); // Stop stays with any allowed user
  assert.equal(aborted, 1);
  await feed(dc, "interactive", press("stop"));
  assert.equal(aborted, 2);

  // a click is handled while a message is still being handled (a file slow to come)
  const release = Promise.withResolvers<Uint8Array>();
  rest.download = () => release.promise;
  const image = {
    mimetype: "image/png",
    size: 1,
    url_private_download: "https://files.slack.com/a.png",
  };
  const ack = dc.event("events_api", dm(ME, "", { subtype: "file_share", files: [image] }));
  assert.equal(ack, undefined); // acked at once, the work goes on
  dc.event("interactive", press("stop"));
  await sleep(20);
  assert.equal(aborted, 3); // the Stop press was handled while the file was still coming
  release.resolve(new Uint8Array([1]));
  await dc.settled();
});

test("test_a_gate_slip_is_answered_with_its_buttons_a_modal_and_a_key_in_the_modal_decides_nothing", async () => {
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

  // a key in the Reject modal decides nothing and keeps the slip
  const specKey = (reject.action_id as string).slice(1);
  const requests = brain.requests.length;
  const errors = (value: string) => dc.event("interactive", submit(specKey, value));
  assert.deepEqual(errors("use sk-ant-secret-key please"), {
    response_action: "errors",
    errors: {
      why: "luxebots: /login and keys go in the web UI, not Slack: it would keep it on its servers.",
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

test("test_a_gate_slip_button_and_reject_modal_still_work_after_a_restart_without_reposting_and_the_same_tokens_keep_the_slip", async () => {
  const dir = tmpDir();
  const brain = new FakeBrain(
    result("s-ba", "", SPEC),
    result("s-plan", "", PLAN),
    result("s-plan2", "", PLAN),
    result("s-ba2", "", SPEC),
    result("s-plan3", "", PLAN),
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
  const restart = (): [SlackProbe, FakeWeb] => {
    const web = new FakeWeb();
    return [new SlackProbe(home, hub, { web: web.make, socket: new FakeSocket().make }), web];
  };
  const [second, web2] = restart();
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
  const [third, web3] = restart();
  // Note: even BEFORE `startPumps()` finishes, clicking/submitting resolves from disk!
  await feed(third, "interactive", press(reject.action_id));
  assert.equal(web3.to("views.open").length, 1);
  assert.equal(await feed(third, "interactive", submit(rejectKey, "add caching")), undefined);
  await p.orch.waitIdle();
  assert.equal(p.orch.feature(fid).state, State.PLAN_GATE);
  assert.equal(web3.updates().length, 1); // original plan-gate message buttons removed

  // the same tokens pasted after a restart keep the slips that were open
  await second.command(`token ${TOKENS}`); // the bot is known, and kept in the file
  const kept = await p.orch.startFeature("kept across a restart", { chat: "slack:D0KEEP" });
  await p.orch.waitIdle();
  await settle(second);
  const [keep] = slipButtons(web2);
  const [fourth, web4] = restart();
  await fourth.command(`token ${TOKENS}`);
  await feed(fourth, "interactive", press(keep.action_id));
  await p.orch.waitIdle();
  assert.equal(p.orch.feature(kept).state, State.PLAN_GATE);
  assert.equal(web4.ephemerals().length, 0); // not told it is from before a restart

  // a slip decided before a restart is forgotten by the file: its button is told it is from before a restart
  const [fifth, web5] = restart();
  await feed(fifth, "interactive", press(approve.action_id));
  assert.equal(web5.ephemerals().length, 1);
  assert.ok((web5.ephemerals()[0].text as string).startsWith("This slip is from before a restart"));
  assert.equal(web5.updates().length, 1); // and its buttons go
});

test("test_a_slip_whose_edit_failed_stays_a_decided_one_is_forgotten_and_the_same_bot_keeps_its_open_slips", async () => {
  const dir = tmpDir();
  const p = repoProject(dir, new FakeBrain());
  const decided: [string, boolean][] = [];
  p.orch.decide = (async (fid: string, approved: boolean) => {
    decided.push([fid, approved]);
    return "done";
  }) as typeof p.orch.decide;
  const ask = (fid: string) => ({
    type: "ask" as const,
    kind: "gate" as const,
    key: "gate:spec:",
    channel: fid,
    gate: "spec",
    text: "t",
    taskId: null,
  });
  {
    // a failed edit leaves the slip and a second click decides once
    const [dc, rest] = bridge(dir, p, [ME]);
    const out = Object.assign(dc.box(CHAT), { slips: [[p, ask("f1")]] as ChatOutbox["slips"] });
    await dc.flush(CHAT, out);
    const approve = slipButtons(rest)[0].action_id;

    const call = rest.call.bind(rest);
    let failing = true;
    rest.call = async (method, params) => {
      if (failing && method === "chat.update")
        throw new OperatingSystemError("Slack unreachable: late");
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
  }
  decided.length = 0;
  {
    // a decided slip is forgotten and a new token clears what is kept
    const home = tmpDir();
    const [dc, rest] = bridge(home, p, [ME]);
    const out = Object.assign(dc.box(CHAT), { slips: [[p, ask("f1")]] as ChatOutbox["slips"] });
    await dc.flush(CHAT, out);
    assert.deepEqual(dc.held(), [1, 0]); // its message is kept while it waits
    await feed(dc, "interactive", press(slipButtons(rest)[0].action_id));
    assert.deepEqual(dc.held(), [0, 1]); // decided: the message goes, the key stays

    // an open slip is kept in the bot's file until another bot's tokens come
    out.slips.push([p, ask("f3")]);
    await dc.flush(CHAT, out);
    const slipsFile = () =>
      JSON.parse(readFileSync(path.join(home, "home", "slack.json"), "utf-8")).slips;
    assert.equal(slipsFile().length, 1);

    rest.botId = "B2"; // tokens of another bot
    await dc.command("token xapp-2-good xoxb-2-good");
    assert.deepEqual(dc.held(), [0, 0]);
    assert.deepEqual(slipsFile(), []);
    dc.markAnswered("k");
    await dc.command("disconnect");
    assert.deepEqual(dc.held(), [0, 0]);

    // the keys kept are the last 200
    for (let i = 0; i < 250; i++) dc.markAnswered(`k${i}`);
    assert.deepEqual(dc.held(), [0, 200]);
  }
  decided.length = 0;
  {
    // the same bot reconnected keeps its open slips and their messages
    const [dc, rest] = bridge(tmpDir(), p, [ME]);
    await dc.command("token xapp-1-good xoxb-1-good"); // the bot is known now
    const out = Object.assign(dc.box(CHAT), { slips: [[p, ask("f1")]] as ChatOutbox["slips"] });
    await dc.flush(CHAT, out);
    const first = slipButtons(rest)[0].action_id;
    await feed(dc, "interactive", press(first)); // f1 is decided before the reconnect
    out.slips.push(...([[p, ask("f2")]] as ChatOutbox["slips"]));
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
  }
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
  assert.equal(waitingSlips(p, "change").length, 1);
  assert.equal(brain.asked.length, 2); // the reason did not send the developer back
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

test("test_the_slack_command_wants_both_tokens_checks_each_never_echoes_them_and_answers_with_the_link_and_the_steps", async () => {
  const dir = tmpDir();
  const [dc, web] = bare(dir);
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
  assert.ok(said.includes("Open https://slack.com/app_redirect?app=A1&team=T1"));
  assert.ok(said.includes("Messages tab") && said.includes("/slack allow <member id>"));
  assert.ok(!said.includes("xoxb-1-good") && !said.includes("xapp-1-good"));
  assert.ok((await dc.command("")).includes("To reach it"));
  assert.equal(dc.status().link, "https://slack.com/app_redirect?app=A1&team=T1");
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

  // `bots.info` fails: the token is kept, the steps come without the link
  web.noApp = true;
  const link = await dc.command("token xapp-2-good xoxb-2-good");
  assert.ok(!link.includes("app_redirect") && link.includes("Messages tab"));
  assert.equal(dc.status().link, "");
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
    await eventually(() => socket.appTokens.length >= 1);
    assert.deepEqual(socket.appTokens, ["xapp-1-good"]);

    secrets.drop("slack.app_token"); // either one missing stops the bot
    await dc.adopted();
    assert.equal(dc.status().connected, false);
    assert.equal(secrets.get("slack.bot_token"), "xoxb-1-good"); // the other stays kept

    // what `/slack token` writes is both tokens in one write: one connection, not two
    await dc.command("token xapp-2-good xoxb-2-good");
    await dc.adopted();
    await eventually(() => socket.appTokens.length >= 2);
    assert.deepEqual(socket.appTokens, ["xapp-1-good", "xapp-2-good"]);
  } finally {
    stop.abort();
    await server;
  }
});

test("test_the_socket_feeds_the_bot_shows_a_drop_and_a_send_error_opens_a_new_session_on_a_token_change_and_closes_when_stopped", async () => {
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
  await eventually(() => JSON.stringify(rest.calls).includes("xong")); // the outbox is sent once a second
  assert.ok(JSON.stringify(rest.calls).includes("xong"), dc.error);

  // a new token: the old session ends and a new one opens
  await dc.command("token xapp-2-good xoxb-2-good");
  await eventually(() => socket.made >= 2);
  assert.equal(socket.made, 2);
  assert.equal(socket.closed, 1);
  assert.equal(socket.appTokens[1], "xapp-2-good");

  // a socket drop shows in the command and clears when connected again
  (socket.last as Session).error = "closed 1006, reconnecting";
  await sleep(650);
  assert.ok((await dc.command("")).includes("gateway: closed 1006, reconnecting"));
  (socket.last as Session).error = ""; // connected again
  await sleep(650);
  assert.ok(!(await dc.command("")).includes("gateway"));

  // a token change while a drop is being retried: the new session opens (not a refused token)
  (socket.last as Session).error = "closed 1006, reconnecting";
  await dc.command("token xapp-3-good xoxb-3-good");
  await eventually(() => socket.made >= 3);
  assert.equal(socket.made, 3);
  assert.ok(!dc.error.startsWith("gateway: closed"));

  // a send error during a socket reconnect still shows: it is not the socket's to clear
  await feed(dc, "events_api", dm("U999", "let me in"));
  rest.failPosts = true;
  await dc.command("allow U999"); // the "you're in" message cannot be sent
  assert.ok(dc.error.startsWith("send: "), dc.error);
  (socket.last as Session).error = "closed 1006, reconnecting";
  await sleep(650); // the watch looks at the socket
  assert.ok(dc.error.startsWith("send: "), dc.error);
  (socket.last as Session).error = ""; // connected again
  await sleep(650);
  assert.ok(dc.error.startsWith("send: "), dc.error);

  const t = Date.now();
  stop.abort();
  await server;
  assert.ok(Date.now() - t < 1000);
  assert.equal(socket.closed, 3);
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

test("test_a_report_goes_to_the_dm_of_an_allowed_user_which_is_remembered_until_the_bot_changes", async () => {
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

  // a token change makes the next report open a DM of the new bot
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

test("test_a_mention_in_a_channel_is_answered_in_its_thread_for_a_named_guest_and_one_ts_runs_one_turn", async () => {
  const [p, dc, rest] = guestChannel(["First answer", "Second answer", "<!channel> hi"]);
  // an app_mention and a message for one ts run one turn
  await feed(dc, "events_api", channelSays("1700.1", MENTION, undefined, "app_mention"));
  await feed(dc, "events_api", channelSays("1700.1", MENTION));
  await answered(dc, threadOf("1700.1"));
  const asked = p.log.load(threadOf("1700.1")).filter((m) => m.type === "human");
  assert.equal(asked.length, 1);
  // answered in its thread
  const reply = rest.posts().find((m) => (m.text as string).includes("First answer"));
  assert.equal(reply?.channel, CHAN);
  assert.equal(reply?.thread_ts, "1700.1");
  // reaching the lobby as a named guest without the bot's mention
  const human = asked[0];
  assert.equal(human?.type === "human" ? human.text : "", "name of U0GUEST9: how does auth work?");
  assert.equal(human?.type === "human" ? human.seat : "", "guest");

  // a follow-up in a thread the bot answered needs no mention
  await feed(dc, "events_api", channelSays("1700.2", "tell me more", "1700.1"));
  await answered(dc, threadOf("1700.1"));
  assert.ok(rest.posts().some((m) => (m.text as string).includes("Second answer")));

  // a reply that pings a channel reaches Slack without the live mention
  await feed(dc, "events_api", channelSays("1701.1", MENTION, undefined, "app_mention"));
  await answered(dc, threadOf("1701.1"));
  const sent = [...rest.posts(), ...rest.updates()].map((m) => `${m.text} ${m.blocks?.[0]?.text}`);
  assert.ok(sent.some((t) => t.includes("&lt;!channel>")));
  assert.ok(sent.every((t) => !t.includes("<!channel>")));
});

test("test_a_thread_the_bot_is_in_is_found_from_its_replies_and_a_failed_lookup_is_asked_once_for_five_minutes", async () => {
  let now = 0;
  const [, dc, rest] = guestChannel(["After restart", "Deep answer", "After outage"], {
    clock: () => now,
  });
  // a thread the bot is not in is ignored
  rest.replies.set(`${CHAN}:1600.1`, [{ user: GUEST }]);
  await feed(dc, "events_api", channelSays("1600.2", "not for bot", "1600.1"));
  assert.equal(dc.peek(threadOf("1600.1")), undefined);
  assert.equal(rest.posts().length, 0);

  // a thread the bot joined before a restart is recognised from its replies
  rest.replies.set(`${CHAN}:1500.1`, [{ user: GUEST }, { bot_id: "B1" }]);
  await feed(dc, "events_api", channelSays("1500.2", "after restart", "1500.1"));
  await answered(dc, threadOf("1500.1"));
  assert.ok(rest.posts().some((m) => (m.text as string).includes("After restart")));

  // the bot's first reply far down a long thread is still found
  const replies: { user?: string; bot_id?: string }[] = Array.from({ length: 29 }, () => ({
    user: GUEST,
  }));
  replies.push({ bot_id: "B1" }); // the 30th message
  rest.replies.set(`${CHAN}:1400.1`, replies);
  await feed(dc, "events_api", channelSays("1400.2", "and now?", "1400.1"));
  await answered(dc, threadOf("1400.1"));
  assert.ok(rest.posts().some((m) => (m.text as string).includes("Deep answer")));
  assert.equal(rest.to("conversations.replies").at(-1)?.limit, 200);

  // a failed lookup is asked once for five minutes and the card stays healthy
  const asks = () => rest.to("conversations.replies").length;
  rest.failReplies = true;
  const before = asks();
  await feed(dc, "events_api", channelSays("1300.2", "during outage", "1300.1"));
  now += 4 * 60 * 1000;
  await feed(dc, "events_api", channelSays("1300.3", "still down", "1300.1"));
  assert.equal(asks() - before, 1);
  assert.equal(dc.peek(threadOf("1300.1")), undefined);
  assert.equal(dc.error, "");

  // a thread whose lookup failed is looked up again after five minutes
  rest.replies.set(`${CHAN}:1200.1`, [{ user: GUEST }, { bot_id: "B1" }]);
  await feed(dc, "events_api", channelSays("1200.2", "during outage", "1200.1"));
  rest.failReplies = false;
  now += 5 * 60 * 1000 + 1;
  await feed(dc, "events_api", channelSays("1200.3", "after outage", "1200.1"));
  await answered(dc, threadOf("1200.1"));
  assert.ok(rest.posts().some((m) => (m.text as string).includes("After outage")));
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
  dc.box(threadChat).turn = {
    done: false,
    abort: () => aborted++,
  } as unknown as ChatOutbox["turn"];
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

/** A running turn of `chat` whose first text is streaming; `stopped.aborted` counts its Stop. */
async function streamedTurn(
  dc: SlackProbe,
  chat: string,
): Promise<[ChatOutbox, { aborted: number }]> {
  const stopped = { aborted: 0 };
  const out = dc.box(chat);
  out.turn = { done: false, abort: () => stopped.aborted++ } as unknown as ChatOutbox["turn"];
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

test("test_native_streaming_starts_appends_and_stops_a_stream_with_its_own_stop_message_and_a_dm_never_streams", async () => {
  {
    // start, append the delta only, stop with the rest; the Stop message goes when the stream ends
    let now = 0;
    const dir = tmpDir();
    const p = repoProject(dir, new FakeBrain());
    const [dc, rest] = bridge(dir, p, [ME], { clock: () => now });
    rest.streaming = true;
    const threadChat = `slack:${CHAN}:2000.1`;

    // Record speaker via mention (with mocked lobby turn so we drive flush deterministically)
    mock.method(
      p.lobby,
      "say",
      () => ({ done: false, abort: () => {} }) as unknown as Handle<void>,
    );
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
  }
  {
    // a streamed turn has its own Stop message that stops it and goes when it ends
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

    out.turn = { done: true } as unknown as ChatOutbox["turn"]; // the turn ended
    await dc.flush(THREAD, out);
    assert.deepEqual(rest.to("chat.delete"), [{ channel: CHAN, ts }]);
  }
  {
    // a stop message Slack will not delete loses its button instead
    const [, dc, rest] = guestChannel([]);
    rest.streaming = true;
    rest.failDelete = true;
    const [out] = await streamedTurn(dc, THREAD);
    const ts = rest.ts.get(rest.posts()[0]) as string;
    out.turn = { done: true } as unknown as ChatOutbox["turn"];
    await dc.flush(THREAD, out);
    const edited = rest.updates().find((u) => u.ts === ts);
    assert.equal(edited?.blocks.length, 1); // the text alone
  }
  {
    // a streamed reply does not ping a channel
    const [, dc, rest] = guestChannel([]);
    rest.streaming = true;
    const out = dc.box(THREAD);
    out.live = true;
    out.text = "<!here> hi";
    await dc.flush(THREAD, out);
    assert.equal(rest.to("chat.startStream")[0].markdown_text, "&lt;!here> hi");
  }
  {
    // the stream runs without its Stop button when that message cannot be posted
    const [, dc, rest] = guestChannel([]);
    rest.streaming = true;
    const call = rest.call.bind(rest);
    rest.call = async (method, params) => {
      if (method === "chat.postMessage") throw new OperatingSystemError("Slack answered 500 down");
      return call(method, params);
    };
    const out = dc.box(THREAD);
    out.live = true;
    out.text = "Hello";
    await dc.flush(THREAD, out);
    assert.equal(rest.to("chat.startStream").length, 1);
    assert.ok(dc.error.startsWith("send:"), dc.error);
  }
  {
    // a DM never starts a native stream and shows its Stop button on the message
    const [, dc, rest] = guestChannel([]);
    rest.streaming = true;
    const out = dc.box(CHAT);
    out.live = true;
    out.text = "working";
    await dc.flush(CHAT, out);
    assert.equal(rest.to("chat.startStream").length, 0);
    assert.equal(rest.posts()[0].blocks[1].elements[0].action_id, "stop");
  }
});

test("test_when_native_streaming_is_refused_or_hits_the_nine_minute_cap_the_message_goes_on_by_chat_update", async () => {
  {
    // refused: falls back to chat.update with a Stop button, and the refusal is remembered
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
  }
  {
    // a stream hitting the nine-minute cap switches to chat.update without duplicating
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
  }
});
