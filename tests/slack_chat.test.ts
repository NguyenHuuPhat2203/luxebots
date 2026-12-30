import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { mock, type TestContext, test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { Secrets } from "../src/core/secrets.ts";
import type { SlipMessage } from "../src/core/wire.ts";
import { INBOX_CHAT } from "../src/mail/inbox.ts";
import { State } from "../src/orchestrator/state.ts";
import type { Hub } from "../src/server/chat_apps/hub.ts";
import type { ChatOutbox } from "../src/server/chat_apps/outbox.ts";
import { SlackChat } from "../src/server/chat_apps/slack_chat.ts";
import type { Project } from "../src/server/project.ts";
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

test("test_a_slack_dm_is_a_lobby_chat_its_owner_alone_can_use_with_images_names_and_interactions_of_its_own", async (context: TestContext) => {
  await context.test(
    "a stranger is asked once; the owner's message is a lobby turn with a live message that becomes the reply",
    async () => {
      const folder = tmpDir();
      const brain = new FakeBrain(
        result("s-route", "", ROUTE),
        result("s-dev", "**Chào** @everyone"),
      );
      const project = repoProject(folder, brain);
      const [slackBridge, slackWeb] = bridge(folder, project, [ME]);

      await feed(slackBridge, "events_api", dm("U999", "hi"));
      await feed(slackBridge, "events_api", dm("U999", "again"));
      assert.equal(slackWeb.posts().length, 1, "told once");
      assert.ok(brain.requests.length === 0);
      assert.ok(slackWeb.posts()[0].text.startsWith("luxebots: I asked the owner of this bot"));
      assert.deepEqual(slackWeb.posts()[0].blocks, [
        { type: "markdown", text: slackWeb.posts()[0].text },
      ]);
      assert.equal(slackWeb.posts()[0].channel, CHANNEL);
      assert.deepEqual(
        slackBridge.status().requests.map((r) => [r.id, r.name]),
        [["U999", "name of U999"]],
      );

      await feed(slackBridge, "events_api", dm(ME, "hi", { bot_id: "B1" }));
      await feed(slackBridge, "events_api", dm(ME, "hi", { channel_type: "channel" }));
      await feed(slackBridge, "events_api", dm(ME, "hi", { subtype: "message_changed" }));
      await feed(slackBridge, "events_api", { event: { type: "reaction_added", user: ME } });
      assert.equal(
        slackBridge.peek(CHAT),
        undefined,
        "a bot's message, a channel's, an edit of a message and an event of another kind are not for us",
      );

      await feed(slackBridge, "events_api", dm(ME, "my key is sk-ant-secret"));
      await feed(slackBridge, "events_api", dm(ME, "here: xoxb-1-secret"));
      await feed(slackBridge, "events_api", dm(ME, "xin chào"));
      const out = slackBridge.peek(CHAT);
      assert.ok(out?.turn);
      await slackBridge.flush(CHAT, out);
      const live = slackWeb.posts().at(-1) as Json;
      assert.deepEqual(live.blocks[1], {
        type: "actions",
        elements: [
          { type: "button", text: { type: "plain_text", text: "Stop" }, action_id: "stop" },
        ],
      });
      assert.equal(live.blocks[0].type, "markdown");
      assert.ok(!live.text.includes("sk-ant-secret"));
      await out.turn?.promise;
      await settle(slackBridge);

      const edit = slackWeb.updates().at(-1) as Json;
      assert.equal(
        edit.ts,
        slackWeb.ts.get(live),
        "the final reply edits the live message into itself: it shows once, with no button",
      );
      assert.ok(edit.text.includes("**Chào** @everyone"), JSON.stringify(slackWeb.calls));
      assert.deepEqual(edit.blocks, [{ type: "markdown", text: edit.text }]);
      assert.equal(slackWeb.posts().filter((m) => m.text.includes("Chào")).length, 0);
      assert.ok(slackWeb.said().includes("not Slack"));
      assert.ok(!JSON.stringify(slackWeb.calls).includes("sk-ant-secret"));
      assert.ok(!JSON.stringify(slackWeb.calls).includes("xoxb-1-secret"));
      const log = project.log.load(CHAT);
      const human = log.find((m) => m.type === "human");
      assert.equal(human?.type === "human" ? human.text : null, "xin chào");
      assert.ok(!JSON.stringify([brain.requests, log]).includes("xoxb-1-secret"));
    },
  );
  await context.test(
    "an image is fetched with the bot and a big one is refused; a name Slack will not give is the id",
    async () => {
      const folder = tmpDir();
      const project = repoProject(folder, new FakeBrain());
      const [slackBridge, slackWeb] = bridge(folder, project, [ME]);
      const file = (name: string, mimetype: string, size = 10): Json => ({
        mimetype,
        size,
        url_private_download: `https://files.slack.com/files-pri/T-F/${name}`,
      });
      await feed(
        slackBridge,
        "events_api",
        dm(ME, "", {
          subtype: "file_share",
          files: [file("a.png", "image/png"), file("b.txt", "text/plain")],
        }),
      );
      assert.deepEqual(slackWeb.downloads, ["https://files.slack.com/files-pri/T-F/a.png"]);

      await feed(
        slackBridge,
        "events_api",
        dm(ME, "look", {
          subtype: "file_share",
          files: [file("big.png", "image/png", 6 * 1024 * 1024)],
        }),
      );
      assert.equal(slackWeb.downloads.length, 1, "never fetched");
      assert.ok(slackWeb.said().includes("failed: an image of 5 MB at most"));
      assert.ok(slackBridge.error.startsWith("event:"));

      slackWeb.failNames = true;
      await feed(slackBridge, "events_api", dm("U999", "hi"));
      assert.deepEqual(
        slackBridge.status().requests.map((r) => r.name),
        ["U999"],
      );
      assert.ok(slackWeb.said().includes("I asked the owner"));
    },
  );
  await context.test(
    "an app_mention in a DM is ignored, so the DM message runs normally",
    async () => {
      const folder = tmpDir();
      const brain = new FakeBrain(result("s-r", "", ROUTE), result("s-d", "DM reply"));
      const project = repoProject(folder, brain);
      const [slackBridge, slackWeb] = bridge(folder, project, [ME]);
      slackBridge.startPumps();
      await feed(slackBridge, "events_api", {
        event: {
          type: "app_mention",
          channel: CHANNEL,
          user: ME,
          ts: "3000.1",
          text: "<@U0BOT> hi",
        },
      });
      await feed(slackBridge, "events_api", dm(ME, "<@U0BOT> hi", { ts: "3000.1" }));
      await slackBridge.peek(CHAT)?.turn?.promise;
      await settle(slackBridge);
      assert.equal(
        slackBridge.peek(`slack:${CHANNEL}:3000.1`),
        undefined,
        "never opened as a guest channel thread",
      );
      assert.ok(slackWeb.posts().some((m) => (m.text as string).includes("DM reply")));
    },
  );
  await context.test(
    "every interaction is answered, and what is not ours runs nothing; a modal after a restart or from a stranger decides nothing",
    async () => {
      const folder = tmpDir();
      const project = repoProject(folder, new FakeBrain());
      const [slackBridge, slackWeb] = bridge(folder, project, [ME]);
      const events: [string, Json][] = [
        ["interactive", press("zzz")],
        ["interactive", press("a")],
        [
          "interactive",
          { type: "view_submission", user: { id: ME }, view: { callback_id: "other" } },
        ],
        ["interactive", { type: "shortcut", user: { id: ME } }],
        ["unknown_type", {}],
      ];
      for (const [type, payload] of events)
        assert.equal(await feed(slackBridge, type, payload), undefined);
      assert.equal(slackWeb.calls.length, 0);

      assert.equal(
        await feed(slackBridge, "interactive", submit("0".repeat(8), "why not")),
        undefined,
      );
      const notice = slackWeb.ephemerals().at(-1) as Json;
      assert.deepEqual([notice.channel, notice.user], [CHANNEL, ME]);
      assert.ok(notice.text.startsWith("This slip is from before a restart"));
      assert.equal(
        await feed(slackBridge, "interactive", submit("0".repeat(8), "why not", "U999")),
        undefined,
      );
      assert.deepEqual(slackWeb.ephemerals().at(-1), {
        channel: CHANNEL,
        user: "U999",
        text: "not allowed",
      });
      assert.equal(slackWeb.ephemerals().length, 2);
      assert.equal(slackWeb.updates().length, 0);

      assert.equal(
        slackBridge.event("interactive", null as unknown as Json),
        undefined,
        "a command that throws before its ack is recorded and shows in the command; acked all the same",
      );
      assert.ok(slackBridge.error.startsWith("event: "), slackBridge.error);
      assert.ok((await slackBridge.command("")).includes("last error: event: "));
    },
  );
});

test("test_slash_lux_is_a_command_typed_in_the_bots_dm_refused_elsewhere_and_run_one_at_a_time_in_order", async (context: TestContext) => {
  {
    const folder = tmpDir();
    const project = repoProject(folder, new FakeBrain());
    const [slackBridge, slackWeb] = bridge(folder, project, [ME]);
    slackBridge.startPumps();
    slackWeb.dmId = CHANNEL;
    const lux = (text: string, channel_id = CHANNEL, user_id = ME): Json => ({
      command: "/lux",
      text,
      channel_id,
      user_id,
      trigger_id: "trig",
    });

    assert.equal(
      slackBridge.event("slash_commands", lux("approve f1")),
      undefined,
      "the ack comes at once, empty: the answer is a message in the DM",
    );
    await slackBridge.settled();
    await settle(slackBridge);
    assert.ok(slackWeb.said().includes("ran /approve f1"));
    await feed(slackBridge, "slash_commands", lux(""));
    await feed(slackBridge, "slash_commands", lux("/status"));
    await feed(slackBridge, "slash_commands", lux("echo a &lt; b &amp; <https://x.io|x> <!here>"));
    await settle(slackBridge);
    const said = slackWeb.said();
    assert.ok(said.includes("ran /help") && said.includes("ran /status"));
    assert.ok(said.includes("ran /echo a < b & https://x.io @here"), said);
    await feed(slackBridge, "slash_commands", lux("echo &amp;lt;b&amp;gt;"));
    await settle(slackBridge);
    assert.ok(slackWeb.said().includes("ran /echo &lt;b&gt;"), slackWeb.said());
    await feed(slackBridge, "slash_commands", lux("stop"));
    await settle(slackBridge);
    assert.ok(slackWeb.said().includes("nothing is running here"));
    assert.equal(
      slackWeb.posts().every((m) => m.channel === CHANNEL),
      true,
    );

    const before = slackWeb.calls.length;
    assert.deepEqual(
      slackBridge.event("slash_commands", lux("approve f1", "C0CHAN")),
      {
        response_type: "ephemeral",
        text: "use /lux in a direct message with the bot",
      },
      "outside a DM: Slack gets a private answer and nothing runs",
    );
    await slackBridge.settled();
    await settle(slackBridge);
    assert.equal(slackWeb.calls.length, before);

    await feed(slackBridge, "slash_commands", lux("help", CHANNEL, "U999"));
    assert.ok(
      slackWeb.said().includes("I asked the owner"),
      "a stranger's /lux asks the owner, as a message does",
    );
    assert.deepEqual(
      slackBridge.status().requests.map((r) => r.id),
      ["U999"],
    );
  }
  await context.test("commands and messages of a chat run one at a time in order", async () => {
    const folder = tmpDir();
    const project = repoProject(folder, new FakeBrain());
    const ran: string[] = [];
    const gate = Promise.withResolvers<void>();
    const [slackBridge, slackWeb] = bridge(folder, project, [ME], {
      command: async (_project: Project, text: string): Promise<void> => {
        ran.push(`start ${text}`);
        if (text === "/a") await gate.promise;
        ran.push(`end ${text}`);
      },
    });
    slackWeb.dmId = CHANNEL;
    const lux = (text: string): Json => ({ text, channel_id: CHANNEL, user_id: ME });
    slackBridge.event("slash_commands", lux("a"));
    slackBridge.event("slash_commands", lux("b"));
    await sleep(30);
    assert.deepEqual(ran, ["start /a"], "b waits for a");
    gate.resolve();
    await slackBridge.settled();
    assert.deepEqual(ran, ["start /a", "end /a", "start /b", "end /b"]);
  });
  await context.test(
    "a /lux from a DM that is not the bot's runs nothing and answers through its response_url",
    async () => {
      const folder = tmpDir();
      const project = repoProject(folder, new FakeBrain());
      const ran: string[] = [];
      const [slackBridge, slackWeb] = bridge(folder, project, [ME], {
        command: async (_project: Project, text: string): Promise<void> => void ran.push(text),
      });
      slackWeb.dmOf[ME] = "D0BOT";
      const url = "https://hooks.slack.com/commands/T1/1/abc";
      const lux = (channel_id: string, user_id = ME): Json => ({
        text: "approve f1",
        channel_id,
        user_id,
        response_url: url,
      });

      assert.equal(
        slackBridge.event("slash_commands", lux("D0COLLEAGUE")),
        undefined,
        "a DM between two colleagues: acked at once, then refused where the bot cannot post",
      );
      await slackBridge.settled();
      assert.deepEqual(ran, []);
      assert.deepEqual(slackWeb.responses, [
        [url, { response_type: "ephemeral", text: "use /lux in a direct message with the bot" }],
      ]);
      assert.equal(slackWeb.posts().length, 0);
      assert.equal(slackBridge.peek("slack:D0COLLEAGUE"), undefined, "no chat was opened for it");

      await feed(slackBridge, "slash_commands", lux("D0BOT"));
      assert.deepEqual(ran, ["/approve f1"], "the DM with the bot still runs it");
      assert.equal(slackWeb.responses.length, 1);
      assert.deepEqual(
        slackWeb.to("conversations.open"),
        [{ users: ME }],
        "asked once, then remembered",
      );

      await feed(slackBridge, "events_api", dm("U0TWO", "hi", { channel: "D0TWO" }));
      await feed(slackBridge, "slash_commands", lux("D0TWO", "U0TWO"));
      await feed(slackBridge, "slash_commands", lux("D0COLLEAGUE", "U0TWO"));
      assert.equal(
        slackWeb.to("conversations.open").length,
        1,
        "a DM seen in a message of that user is known without asking",
      );
      assert.equal(slackWeb.responses.length, 2, "refused in the other DM, not in its own");

      await slackBridge.command("allow U0THREE");
      const call = slackWeb.call.bind(slackWeb);
      slackWeb.call = async (method: string, params?: Json): Promise<Json> => {
        if (method === "conversations.open")
          throw new OperatingSystemError("Slack answered 500 down");
        return call(method, params);
      };
      await feed(slackBridge, "slash_commands", lux("D0THREE", "U0THREE"));
      assert.deepEqual(ran, ["/approve f1"]);
      assert.ok(slackBridge.error.startsWith("event:"), slackBridge.error);
    },
  );
});

test("test_the_live_message_is_edited_no_faster_than_every_one_and_a_half_seconds_closed_and_a_failed_edit_is_tried_again", async () => {
  let now = 0;
  const folder = tmpDir();
  const project = repoProject(folder, new FakeBrain());
  const [slackBridge, slackWeb] = bridge(folder, project, [ME], { clock: () => now });
  const out = Object.assign(slackBridge.box(CHAT), { text: "a", live: true });

  await slackBridge.flush(CHAT, out);
  assert.equal(slackWeb.posts().length, 1);
  out.text = "ab";
  now = 1000;
  await slackBridge.flush(CHAT, out);
  assert.equal(slackWeb.updates().length, 0, "too soon");
  now = 1600;
  await slackBridge.flush(CHAT, out);
  assert.equal(slackWeb.updates().length, 1);
  assert.equal(slackWeb.updates()[0].text, "ab");
  assert.equal(slackWeb.updates()[0].channel, CHANNEL);
  assert.equal(slackWeb.updates()[0].ts, slackWeb.ts.get(slackWeb.posts()[0]));
  assert.equal(slackWeb.updates()[0].blocks[1].elements[0].action_id, "stop");
  out.text = "abc";
  now = 2000;
  await slackBridge.flush(CHAT, out);
  assert.equal(slackWeb.updates().length, 1);

  out.live = false;
  out.text = "";
  await slackBridge.flush(CHAT, out);
  assert.equal(
    slackWeb.updates().length,
    2,
    "the turn ends with nothing left to send: the message as it stands, no button",
  );
  assert.equal(slackWeb.updates()[1].text, "ab");
  assert.equal(slackWeb.updates()[1].blocks.length, 1);
  await slackBridge.flush(CHAT, out);
  assert.equal(slackWeb.updates().length, 2, "forgotten");
  assert.equal(slackWeb.posts().length, 1);

  const next = Object.assign(slackBridge.box(CHAT), { text: "a", live: true });
  await slackBridge.flush(CHAT, next);
  const updates = slackWeb.updates().length;
  const call = slackWeb.call.bind(slackWeb);
  let failing = true;
  slackWeb.call = async (method: string, params?: Json): Promise<Json> => {
    if (method === "chat.update" && failing)
      throw new OperatingSystemError("Slack unreachable: down");
    return call(method, params);
  };
  next.text = "ab";
  now = 4000;
  await slackBridge.flush(CHAT, next);
  assert.equal(slackWeb.updates().length, updates);
  assert.ok(slackBridge.error.startsWith("send:"));
  failing = false;
  now = 4100;
  await slackBridge.flush(CHAT, next);
  assert.equal(slackWeb.updates().at(-1)?.text, "ab");
});

test("test_the_stop_button_stops_for_an_allowed_user_alone_and_a_click_runs_while_a_message_is_still_being_handled", async () => {
  const folder = tmpDir();
  const project = repoProject(folder, new FakeBrain());
  const [slackBridge, slackWeb] = bridge(folder, project, [ME, MEMBER]);
  let aborted = 0;
  const turn = { done: false, abort: () => aborted++ } as unknown as ChatOutbox["turn"];
  slackBridge.box(CHAT).turn = turn;
  await feed(slackBridge, "interactive", press("stop", { user: { id: "U999" } }));
  assert.equal(aborted, 0, "a turn handle with only what `stop` touches");
  assert.equal(slackWeb.ephemerals().at(-1)?.text, "not allowed");
  await feed(slackBridge, "interactive", press("stop", { user: { id: MEMBER } }));
  assert.equal(aborted, 1);
  await feed(slackBridge, "interactive", press("stop"));
  assert.equal(aborted, 2);

  const release = Promise.withResolvers<Uint8Array>();
  slackWeb.download = (): Promise<Uint8Array> => release.promise;
  const image = {
    mimetype: "image/png",
    size: 1,
    url_private_download: "https://files.slack.com/a.png",
  };
  const ack = slackBridge.event(
    "events_api",
    dm(ME, "", { subtype: "file_share", files: [image] }),
  );
  assert.equal(ack, undefined, "acked at once, the work goes on");
  slackBridge.event("interactive", press("stop"));
  await sleep(20);
  assert.equal(aborted, 3, "the Stop press was handled while the file was still coming");
  release.resolve(new Uint8Array([1]));
  await slackBridge.settled();
});

test("test_a_gate_slip_is_answered_with_its_buttons_a_modal_and_a_key_in_the_modal_decides_nothing", async () => {
  const folder = tmpDir();
  const brain = new FakeBrain(
    result("s-ba", "", SPEC),
    result("s-plan", "", PLAN),
    result("s-plan2", "", PLAN),
  );
  const project = repoProject(folder, brain);
  const [slackBridge, slackWeb] = bridge(folder, project, [ME]);
  slackBridge.startPumps();
  const featureId = await project.orch.startFeature("build a login API", { chat: CHAT });
  await project.orch.waitIdle();
  await settle(slackBridge);
  const click = (payload: Json): Promise<Json | undefined> =>
    feed(slackBridge, "interactive", payload);

  const slipPost = slackWeb.posts().at(-1) as Json;
  assert.ok(slipPost.text.includes(`Gate \`spec\` · ${featureId}`));
  assert.equal(slipPost.blocks[0].text, slipPost.text);
  const [approve, reject] = slipButtons(slackWeb);
  assert.equal(approve.style, "primary");
  assert.equal(reject.style, "danger");
  assert.equal(approve.text.text, "Approve");
  assert.equal(reject.text.text, "Reject");

  await click(press(approve.action_id, { user: { id: "U999" } }));
  assert.deepEqual(
    slackWeb.ephemerals().at(-1),
    {
      channel: CHANNEL,
      user: "U999",
      text: "not allowed",
    },
    'a stranger\'s press does nothing but a private "not allowed"',
  );
  assert.equal(project.orch.feature(featureId).state, State.SPEC_GATE);
  assert.equal(slackWeb.updates().length, 0);

  const specKey = (reject.action_id as string).slice(1);
  const requests = brain.requests.length;
  const errors = (value: string): Json | undefined =>
    slackBridge.event("interactive", submit(specKey, value));
  assert.deepEqual(
    errors("use sk-ant-secret-key please"),
    {
      response_action: "errors",
      errors: {
        why: "luxebots: /login and keys go in the web UI, not Slack: it would keep it on its servers.",
      },
    },
    "a key in the Reject modal decides nothing and keeps the slip",
  );
  assert.equal(
    (errors("my token is xoxb-1-abc") as Json).errors.why,
    "luxebots: Slack tokens go in the web UI (Settings), not Slack: it would keep it on its servers.",
  );
  await slackBridge.settled();
  assert.equal(project.orch.feature(featureId).state, State.SPEC_GATE);
  await project.orch.waitIdle();
  await settle(slackBridge);
  assert.equal(brain.requests.length, requests);
  assert.equal(slackWeb.updates().length, 0, "the slip and its buttons are untouched");
  const seen = JSON.stringify([
    brain.requests,
    project.log.load(featureId),
    project.log.load(CHAT),
    slackWeb.calls,
  ]);
  assert.ok(!seen.includes("sk-ant-secret") && !seen.includes("xoxb-1-abc"));

  assert.equal(
    await click(press(approve.action_id)),
    undefined,
    "Approve: the buttons go first, then the gate is decided",
  );
  const gone = slackWeb.updates().at(-1) as Json;
  assert.deepEqual(gone, {
    channel: CHANNEL,
    ts: slackWeb.ts.get(slipPost),
    text: slipPost.text,
    blocks: [{ type: "markdown", text: slipPost.text }],
  });
  const updates = slackWeb.updates().length;
  await click(press(approve.action_id));
  assert.equal(slackWeb.updates().length, updates + 1);
  assert.equal(slackWeb.ephemerals().length, 1);
  await project.orch.waitIdle();
  await settle(slackBridge);
  assert.equal(project.orch.feature(featureId).state, State.PLAN_GATE);
  assert.ok(slackWeb.said().includes("spec approved"));
  assert.ok((slackWeb.posts().at(-1) as Json).text.includes(`Gate \`plan\` · ${featureId}`));

  const [, reject2] = slipButtons(slackWeb);
  const key = reject2.action_id.slice(1);
  await click(press(reject2.action_id));
  const open = slackWeb.to("views.open").at(-1) as Json;
  assert.equal(
    open.trigger_id,
    "trig",
    "Reject opens a modal; a closed modal leaves the buttons working",
  );
  assert.equal(open.view.type, "modal");
  assert.equal(open.view.callback_id, `why${key}`);
  assert.equal(open.view.private_metadata, CHANNEL);
  assert.equal(open.view.title.text, "Reject the plan");
  const input = open.view.blocks[0];
  assert.equal(input.block_id, "why");
  assert.equal(input.label.text, "What should change?");
  assert.deepEqual(input.element, { type: "plain_text_input", action_id: "why", multiline: true });
  await click(press(reject2.action_id));
  assert.equal(slackWeb.to("views.open").length, 2);
  assert.equal(project.orch.feature(featureId).state, State.PLAN_GATE);
  assert.equal(
    await click({ type: "view_closed", user: { id: ME }, view: { callback_id: `why${key}` } }),
    undefined,
  );
  assert.equal(project.orch.feature(featureId).state, State.PLAN_GATE);

  assert.equal(await feed(slackBridge, "interactive", submit(key, "add logout")), undefined);
  await project.orch.waitIdle();
  await settle(slackBridge);
  assert.ok(
    brain.requests.at(-1)?.instruction.includes("add logout"),
    "the tech-lead replans with it",
  );
  assert.ok(slackWeb.said().includes("plan rejected: add logout"));
  assert.deepEqual(
    (slackWeb.updates().at(-1) as Json).blocks.map((b: Json) => b.type),
    ["markdown"],
  );
  await feed(slackBridge, "interactive", submit(key, "again"));
  assert.equal(brain.requests.filter((r) => r.instruction.includes("again")).length, 0);

  const old = slackWeb.updates().length;
  await click(press(`a${"0".repeat(8)}`));
  const notice = slackWeb.ephemerals().at(-1) as Json;
  assert.equal(
    notice.user,
    ME,
    "a slip from before a restart: told so, only to the user, and its buttons go",
  );
  assert.equal(
    notice.text,
    "This slip is from before a restart: /lux approve or /lux reject <what to change> answers what waits now.",
  );
  assert.equal(notice.channel, CHANNEL);
  const stripped = slackWeb.updates().at(-1) as Json;
  assert.equal(slackWeb.updates().length, old + 1);
  assert.deepEqual(
    [stripped.channel, stripped.ts, stripped.text, stripped.blocks.length],
    [CHANNEL, "7", "slip", 1],
  );
});

test("test_a_gate_slip_button_and_reject_modal_still_work_after_a_restart_without_reposting_and_the_same_tokens_keep_the_slip", async () => {
  const folder = tmpDir();
  const brain = new FakeBrain(
    result("s-ba", "", SPEC),
    result("s-plan", "", PLAN),
    result("s-plan2", "", PLAN),
    result("s-ba2", "", SPEC),
    result("s-plan3", "", PLAN),
  );
  const project = repoProject(folder, brain);
  const [first, web1] = bridge(folder, project, [ME]);
  first.startPumps();
  const featureId = await project.orch.startFeature("persisted gate", { chat: CHAT });
  await project.orch.waitIdle();
  await settle(first);
  const [approve] = slipButtons(web1);
  const slipPost = web1.posts().at(-1) as Json;
  const slipTs = web1.ts.get(slipPost) as string;

  const home = path.join(folder, "home");
  const hub: Hub = {
    current: () => project,
    projects: () => [project],
    command: async () => {},
    known: () => [project.repo],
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

  assert.equal(web2.posts().length, 0, "Must NOT re-post a duplicate slip message on startup");

  await feed(second, "interactive", press(approve.action_id));
  await project.orch.waitIdle();
  assert.equal(
    project.orch.feature(featureId).state,
    State.PLAN_GATE,
    "Clicking the pre-restart Approve button works directly AND strips buttons from the original ts",
  );
  assert.ok(web2.updates().some((u) => u.ts === slipTs && u.blocks.length === 1));

  await settle(second);
  const [, reject] = slipButtons(web2);
  const rejectKey = (reject.action_id as string).slice(1);
  const [third, web3] = restart();
  await feed(third, "interactive", press(reject.action_id));
  assert.equal(
    web3.to("views.open").length,
    1,
    "Note: even BEFORE `startPumps()` finishes, clicking/submitting resolves from disk!",
  );
  assert.equal(await feed(third, "interactive", submit(rejectKey, "add caching")), undefined);
  await project.orch.waitIdle();
  assert.equal(project.orch.feature(featureId).state, State.PLAN_GATE);
  assert.equal(web3.updates().length, 1, "original plan-gate message buttons removed");

  await second.command(`token ${TOKENS}`);
  const kept = await project.orch.startFeature("kept across a restart", { chat: "slack:D0KEEP" });
  await project.orch.waitIdle();
  await settle(second);
  const [keep] = slipButtons(web2);
  const [fourth, web4] = restart();
  await fourth.command(`token ${TOKENS}`);
  await feed(fourth, "interactive", press(keep.action_id));
  await project.orch.waitIdle();
  assert.equal(project.orch.feature(kept).state, State.PLAN_GATE);
  assert.equal(web4.ephemerals().length, 0, "not told it is from before a restart");

  const [fifth, web5] = restart();
  await feed(fifth, "interactive", press(approve.action_id));
  assert.equal(
    web5.ephemerals().length,
    1,
    "a slip decided before a restart is forgotten by the file: its button is told it is from before a restart",
  );
  assert.ok((web5.ephemerals()[0].text as string).startsWith("This slip is from before a restart"));
  assert.equal(web5.updates().length, 1, "and its buttons go");
});

test("test_a_slip_whose_edit_failed_stays_a_decided_one_is_forgotten_and_the_same_bot_keeps_its_open_slips", async (context: TestContext) => {
  const folder = tmpDir();
  const project = repoProject(folder, new FakeBrain());
  const decided: [string, boolean][] = [];
  project.orch.decide = (async (featureId: string, approved: boolean) => {
    decided.push([featureId, approved]);
    return "done";
  }) as typeof project.orch.decide;
  const ask = (featureId: string): SlipMessage => ({
    type: "ask" as const,
    kind: "gate" as const,
    key: "gate:spec:",
    channel: featureId,
    gate: "spec",
    text: "t",
    taskId: null,
  });
  await context.test("a failed edit leaves the slip and a second click decides once", async () => {
    const [slackBridge, slackWeb] = bridge(folder, project, [ME]);
    const out = Object.assign(slackBridge.box(CHAT), {
      slips: [[project, ask("f1")]] as ChatOutbox["slips"],
    });
    await slackBridge.flush(CHAT, out);
    const approve = slipButtons(slackWeb)[0].action_id;

    const call = slackWeb.call.bind(slackWeb);
    let failing = true;
    slackWeb.call = async (method: string, params?: Json): Promise<Json> => {
      if (failing && method === "chat.update")
        throw new OperatingSystemError("Slack unreachable: late");
      return call(method, params);
    };
    await feed(slackBridge, "interactive", press(approve));
    assert.equal(decided.length, 0, "not edited: not decided, and the key is not burned");
    assert.ok(slackBridge.error.startsWith("event:"));
    failing = false;
    slackBridge.event("interactive", press(approve));
    slackBridge.event("interactive", press(approve));
    await slackBridge.settled();
    assert.deepEqual(decided, [["f1", true]]);
  });
  decided.length = 0;
  await context.test(
    "a decided slip is forgotten and a new token clears what is kept",
    async () => {
      const home = tmpDir();
      const [slackBridge, slackWeb] = bridge(home, project, [ME]);
      const out = Object.assign(slackBridge.box(CHAT), {
        slips: [[project, ask("f1")]] as ChatOutbox["slips"],
      });
      await slackBridge.flush(CHAT, out);
      assert.deepEqual(slackBridge.held(), [1, 0], "its message is kept while it waits");
      await feed(slackBridge, "interactive", press(slipButtons(slackWeb)[0].action_id));
      assert.deepEqual(slackBridge.held(), [0, 1], "decided: the message goes, the key stays");

      out.slips.push([project, ask("f3")]);
      await slackBridge.flush(CHAT, out);
      const slipsFile = (): unknown[] =>
        JSON.parse(readFileSync(path.join(home, "home", "slack.json"), "utf-8")).slips;
      assert.equal(
        slipsFile().length,
        1,
        "an open slip is kept in the bot's file until another bot's tokens come",
      );

      slackWeb.botId = "B2";
      await slackBridge.command("token xapp-2-good xoxb-2-good");
      assert.deepEqual(slackBridge.held(), [0, 0]);
      assert.deepEqual(slipsFile(), []);
      slackBridge.markAnswered("k");
      await slackBridge.command("disconnect");
      assert.deepEqual(slackBridge.held(), [0, 0]);

      for (let i = 0; i < 250; i++) slackBridge.markAnswered(`k${i}`);
      assert.deepEqual(slackBridge.held(), [0, 200], "the keys kept are the last 200");
    },
  );
  decided.length = 0;
  await context.test(
    "the same bot reconnected keeps its open slips and their messages",
    async () => {
      const [slackBridge, slackWeb] = bridge(tmpDir(), project, [ME]);
      await slackBridge.command("token xapp-1-good xoxb-1-good");
      const out = Object.assign(slackBridge.box(CHAT), {
        slips: [[project, ask("f1")]] as ChatOutbox["slips"],
      });
      await slackBridge.flush(CHAT, out);
      const first = slipButtons(slackWeb)[0].action_id;
      await feed(slackBridge, "interactive", press(first));
      out.slips.push(...([[project, ask("f2")]] as ChatOutbox["slips"]));
      await slackBridge.flush(CHAT, out);
      const open = slipButtons(slackWeb)[0].action_id;
      assert.deepEqual(slackBridge.held(), [1, 1]);

      await slackBridge.command("token xapp-1-good xoxb-1-good");
      await slackBridge.command("token xapp-9-rotated xoxb-1-good");
      assert.deepEqual(
        slackBridge.held(),
        [1, 1],
        "the same tokens pasted again, then the app-level one rotated: the same bot",
      );

      const updates = slackWeb.updates().length;
      await feed(slackBridge, "interactive", press(open));
      assert.deepEqual(decided, [
        ["f1", true],
        ["f2", true],
      ]);
      const gone = slackWeb.updates().at(-1) as Json;
      assert.equal(slackWeb.updates().length, updates + 1);
      assert.equal(gone.ts, slackWeb.ts.get(slackWeb.posts().at(-1) as Json));
      assert.deepEqual(gone.blocks, [{ type: "markdown", text: gone.text }]);
      assert.equal(slackWeb.ephemerals().length, 0);

      await feed(slackBridge, "interactive", press(first));
      assert.equal(
        slackWeb.ephemerals().length,
        0,
        'a click on the slip decided before the reconnect is not "from before a restart"',
      );

      slackWeb.botId = "B2";
      await slackBridge.command("token xapp-2-good xoxb-2-good");
      assert.deepEqual(
        slackBridge.held(),
        [0, 0],
        "another bot: its slips are gone, and a late click says so",
      );
      await feed(slackBridge, "interactive", press(first));
      assert.equal(slackWeb.ephemerals().length, 1);
    },
  );
});

test("test_a_reject_reason_typed_in_a_modal_for_a_withdrawn_slip_is_answered_not_dropped", async () => {
  const { dir: folder, repo, project, brain, turn } = toolCallerApp();
  writeFileSync(path.join(repo, "a.txt"), "old");
  const [slackBridge, slackWeb] = bridge(folder, project, [ME]);
  slackBridge.startPumps();
  brain.writes = { "a.txt": "new" };
  await (await turn(CHAT)).promise;
  await settle(slackBridge);
  const [first] = slipsOf(slackWeb);
  const key = first.buttons[1].id.slice(1);
  await feed(slackBridge, "interactive", press(first.buttons[1].id));
  brain.writes = { "b.txt": "b" };
  await (await turn(CHAT)).promise;
  await settle(slackBridge);
  const ack = await feed(slackBridge, "interactive", submit(key, "keep the old one"));
  assert.deepEqual(ack, {
    response_action: "errors",
    errors: {
      why: "that slip is not waiting any more; /lux approve or /lux reject answers what waits now",
    },
  });
  assert.equal(waitingSlips(project, "change").length, 1);
  assert.equal(brain.asked.length, 2, "the reason did not send the developer back");
});

interface BareSlack {
  slackBridge: SlackChat;
  slackWeb: FakeWeb;
  socket: FakeSocket;
}

function bare(folder: string, secrets?: Secrets): BareSlack {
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
  return {
    slackBridge: new SlackChat(folder, hub, { web: web.make, socket: socket.make, secrets }),
    slackWeb: web,
    socket,
  };
}

test("test_the_slack_command_wants_both_tokens_checks_each_never_echoes_them_and_answers_with_the_link_and_the_steps", async () => {
  const folder = tmpDir();
  const { slackBridge, slackWeb: web } = bare(folder);
  const none = await slackBridge.command("");
  assert.ok(
    none.includes("slack-app-manifest.json") && none.includes("xapp-") && none.includes("xoxb-"),
  );

  const note = async (arg: string): Promise<string> => await slackBridge.command(arg);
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
  assert.ok(
    (await note("token a b c")).startsWith("usage: /slack"),
    "three words are none of ours",
  );

  const bot = await note("token xapp-1-good xoxb-bad");
  assert.ok(bot.includes("refused") && bot.includes("bot token: Slack answered invalid_auth"));
  assert.ok(!bot.includes("xoxb-bad") && !bot.includes("xapp-1-good"));
  const app = await note("token xapp-bad xoxb-1-good");
  assert.ok(app.includes("app-level token: Slack answered invalid_auth"));
  assert.ok(!app.includes("xapp-bad") && !app.includes("xoxb-1-good"));
  assert.ok(!slackBridge.status().connected);

  const said = await note("token xoxb-1-good xapp-1-good");
  assert.ok(said.startsWith("connected as @crewbot."), "either order");
  assert.ok(said.includes("https://slack.com/app_redirect?app=A1&team=T1"));
  assert.ok(said.includes("Open https://slack.com/app_redirect?app=A1&team=T1"));
  assert.ok(said.includes("Messages tab") && said.includes("/slack allow <member id>"));
  assert.ok(!said.includes("xoxb-1-good") && !said.includes("xapp-1-good"));
  assert.ok((await slackBridge.command("")).includes("To reach it"));
  assert.equal(slackBridge.status().link, "https://slack.com/app_redirect?app=A1&team=T1");
  await note("allow U123ABC");
  await note("allow W9ZZ");
  await note("allow U7");
  await note("deny U7");
  await note("allow u123abc");
  await note("allow 12345");
  const saved = JSON.parse(readFileSync(path.join(folder, "slack.json"), "utf-8"));
  assert.ok(!("token" in saved), "the tokens are in the store, not in the bot's file");
  const kept = Secrets.in(folder);
  assert.deepEqual(
    [kept.get("slack.app_token"), kept.get("slack.bot_token")],
    ["xapp-1-good", "xoxb-1-good"],
  );
  assert.deepEqual(saved.allow, ["U123ABC", "W9ZZ"]);
  const status = JSON.stringify(slackBridge.status()) + (await note(""));
  assert.ok(!status.includes("xoxb-1-good") && !status.includes("xapp-1-good"));
  assert.ok(status.includes("Slack @crewbot: on, for U123ABC, W9ZZ"), status);

  web.noApp = true;
  const link = await slackBridge.command("token xapp-2-good xoxb-2-good");
  assert.ok(
    !link.includes("app_redirect") && link.includes("Messages tab"),
    "`bots.info` fails: the token is kept, the steps come without the link",
  );
  assert.equal(slackBridge.status().link, "");
  assert.deepEqual(
    [kept.get("slack.app_token"), kept.get("slack.bot_token")],
    ["xapp-2-good", "xoxb-2-good"],
  );
});

test("test_the_two_slack_tokens_are_followed_together_once_both_are_in_the_store", async () => {
  const folder = tmpDir();
  const secrets = Secrets.in(folder);
  const { slackBridge, socket } = bare(folder, secrets);
  const stop = new AbortController();
  const server = slackBridge.run(stop.signal);
  try {
    secrets.set("slack.bot_token", "xoxb-1-good");
    await slackBridge.adopted();
    assert.equal(slackBridge.status().connected, false);

    secrets.set("slack.app_token", "xapp-1-good");
    await slackBridge.adopted();
    assert.deepEqual(
      [slackBridge.status().connected, slackBridge.status().name],
      [true, "crewbot"],
    );
    await eventually(() => socket.appTokens.length >= 1);
    assert.deepEqual(socket.appTokens, ["xapp-1-good"]);

    secrets.drop("slack.app_token");
    await slackBridge.adopted();
    assert.equal(slackBridge.status().connected, false);
    assert.equal(secrets.get("slack.bot_token"), "xoxb-1-good", "the other stays kept");

    await slackBridge.command("token xapp-2-good xoxb-2-good");
    await slackBridge.adopted();
    await eventually(() => socket.appTokens.length >= 2);
    assert.deepEqual(
      socket.appTokens,
      ["xapp-1-good", "xapp-2-good"],
      "what `/slack token` writes is both tokens in one write: one connection, not two",
    );
  } finally {
    stop.abort();
    await server;
  }
});

test("test_the_socket_feeds_the_bot_shows_a_drop_and_a_send_error_opens_a_new_session_on_a_token_change_and_closes_when_stopped", async () => {
  const folder = tmpDir();
  const brain = new FakeBrain(result("s-route", "", ROUTE), result("s-dev", "xong"));
  const project = repoProject(folder, brain);
  const [slackBridge, slackWeb, socket] = bridge(folder, project, [ME], {
    tokens: "xoxb-1-good xapp-1-A0APP-good",
  });
  const stop = new AbortController();
  const server = slackBridge.run(stop.signal);
  await sleep(20);
  assert.equal(
    socket.made,
    1,
    "the tokens saved in the other order: the app-level one still opens the socket",
  );
  assert.deepEqual(socket.appTokens, ["xapp-1-A0APP-good"]);
  assert.equal(socket.feed?.("events_api", dm(ME, "sửa lỗi đăng nhập")), undefined);
  await eventually(() => JSON.stringify(slackWeb.calls).includes("xong"));
  assert.ok(JSON.stringify(slackWeb.calls).includes("xong"), slackBridge.error);

  await slackBridge.command("token xapp-2-good xoxb-2-good");
  await eventually(() => socket.made >= 2);
  assert.equal(socket.made, 2, "a new token: the old session ends and a new one opens");
  assert.equal(socket.closed, 1);
  assert.equal(socket.appTokens[1], "xapp-2-good");

  (socket.last as Session).error = "closed 1006, reconnecting";
  await sleep(650);
  assert.ok(
    (await slackBridge.command("")).includes("gateway: closed 1006, reconnecting"),
    "a socket drop shows in the command and clears when connected again",
  );
  (socket.last as Session).error = "";
  await sleep(650);
  assert.ok(!(await slackBridge.command("")).includes("gateway"));

  (socket.last as Session).error = "closed 1006, reconnecting";
  await slackBridge.command("token xapp-3-good xoxb-3-good");
  await eventually(() => socket.made >= 3);
  assert.equal(
    socket.made,
    3,
    "a token change while a drop is being retried: the new session opens (not a refused token)",
  );
  assert.ok(!slackBridge.error.startsWith("gateway: closed"));

  await feed(slackBridge, "events_api", dm("U999", "let me in"));
  slackWeb.failPosts = true;
  await slackBridge.command("allow U999");
  assert.ok(slackBridge.error.startsWith("send: "), slackBridge.error);
  (socket.last as Session).error = "closed 1006, reconnecting";
  await sleep(650);
  assert.ok(slackBridge.error.startsWith("send: "), slackBridge.error);
  (socket.last as Session).error = "";
  await sleep(650);
  assert.ok(slackBridge.error.startsWith("send: "), slackBridge.error);

  const stoppedAt = Date.now();
  stop.abort();
  await server;
  assert.ok(Date.now() - stoppedAt < 1000);
  assert.equal(socket.closed, 3);
});

test("test_a_refused_app_token_is_reported_and_the_socket_is_not_retried", async () => {
  const folder = tmpDir();
  const project = repoProject(folder, new FakeBrain());
  const [slackBridge, , socket] = bridge(folder, project, [ME]);
  socket.failWith = "Slack answered invalid_auth";
  const stop = new AbortController();
  const server = slackBridge.run(stop.signal);
  await sleep(100);
  assert.equal(socket.made, 1);
  assert.ok(slackBridge.error.startsWith("gateway: Slack answered invalid_auth"));
  assert.ok((await slackBridge.command("")).includes("last error: gateway:"));
  await sleep(2300);
  assert.equal(socket.made, 1, "no endless retries");
  const stoppedAt = Date.now();
  stop.abort();
  await server;
  assert.ok(Date.now() - stoppedAt < 1000);
});

test("test_a_report_goes_to_the_dm_of_an_allowed_user_which_is_remembered_until_the_bot_changes", async () => {
  const folder = tmpDir();
  const project = repoProject(folder, new FakeBrain());
  const [slackBridge, slackWeb] = bridge(folder, project, [ME]);
  slackBridge.startPumps();
  await project.channels.notify(INBOX_CHAT, "daily digest · 3 mails");
  await settle(slackBridge);
  assert.deepEqual(slackWeb.to("conversations.open"), [{ users: ME }]);
  const post = slackWeb.posts().find((m) => m.channel === "D0DM9");
  assert.ok(post?.text.endsWith("daily digest · 3 mails\n"));
  await project.channels.notify(INBOX_CHAT, "again");
  await settle(slackBridge);
  assert.equal(slackWeb.to("conversations.open").length, 1, "the DM is remembered");

  slackWeb.dmId = "D0DM10";
  await slackBridge.command("token xapp-2-A2 xoxb-2-good");
  await project.channels.notify(INBOX_CHAT, "second");
  await settle(slackBridge);
  assert.equal(
    slackWeb.to("conversations.open").length,
    2,
    "a token change makes the next report open a DM of the new bot",
  );
  assert.ok(slackWeb.posts().some((m) => m.channel === "D0DM10"));

  slackWeb.dmId = "D0DM11";
  await slackBridge.command("disconnect");
  await slackBridge.command("token xapp-3-A3 xoxb-3-good");
  await project.channels.notify(INBOX_CHAT, "third");
  await settle(slackBridge);
  assert.ok(slackWeb.posts().some((m) => m.channel === "D0DM11"));
});

test("test_a_mention_in_a_channel_is_answered_in_its_thread_for_a_named_guest_and_one_ts_runs_one_turn", async () => {
  const [project, slackBridge, slackWeb] = guestChannel([
    "First answer",
    "Second answer",
    "<!channel> hi",
  ]);
  await feed(slackBridge, "events_api", channelSays("1700.1", MENTION, undefined, "app_mention"));
  await feed(slackBridge, "events_api", channelSays("1700.1", MENTION));
  await answered(slackBridge, threadOf("1700.1"));
  const asked = project.log.load(threadOf("1700.1")).filter((m) => m.type === "human");
  assert.equal(asked.length, 1, "an app_mention and a message for one ts run one turn");
  const reply = slackWeb.posts().find((m) => (m.text as string).includes("First answer"));
  assert.equal(reply?.channel, CHAN, "answered in its thread");
  assert.equal(reply?.thread_ts, "1700.1");
  const human = asked[0];
  assert.equal(
    human?.type === "human" ? human.text : "",
    "name of U0GUEST9: how does auth work?",
    "reaching the lobby as a named guest without the bot's mention",
  );
  assert.equal(human?.type === "human" ? human.seat : "", "guest");

  await feed(slackBridge, "events_api", channelSays("1700.2", "tell me more", "1700.1"));
  await answered(slackBridge, threadOf("1700.1"));
  assert.ok(
    slackWeb.posts().some((m) => (m.text as string).includes("Second answer")),
    "a follow-up in a thread the bot answered needs no mention",
  );

  await feed(slackBridge, "events_api", channelSays("1701.1", MENTION, undefined, "app_mention"));
  await answered(slackBridge, threadOf("1701.1"));
  const sent = [...slackWeb.posts(), ...slackWeb.updates()].map(
    (m) => `${m.text} ${m.blocks?.[0]?.text}`,
  );
  assert.ok(
    sent.some((t) => t.includes("&lt;!channel>")),
    "a reply that pings a channel reaches Slack without the live mention",
  );
  assert.ok(sent.every((t) => !t.includes("<!channel>")));
});

test("test_a_thread_the_bot_is_in_is_found_from_its_replies_and_a_failed_lookup_is_asked_once_for_five_minutes", async () => {
  let now = 0;
  const [, slackBridge, slackWeb] = guestChannel(["After restart", "Deep answer", "After outage"], {
    clock: () => now,
  });
  slackWeb.replies.set(`${CHAN}:1600.1`, [{ user: GUEST }]);
  await feed(slackBridge, "events_api", channelSays("1600.2", "not for bot", "1600.1"));
  assert.equal(
    slackBridge.peek(threadOf("1600.1")),
    undefined,
    "a thread the bot is not in is ignored",
  );
  assert.equal(slackWeb.posts().length, 0);

  slackWeb.replies.set(`${CHAN}:1500.1`, [{ user: GUEST }, { bot_id: "B1" }]);
  await feed(slackBridge, "events_api", channelSays("1500.2", "after restart", "1500.1"));
  await answered(slackBridge, threadOf("1500.1"));
  assert.ok(
    slackWeb.posts().some((m) => (m.text as string).includes("After restart")),
    "a thread the bot joined before a restart is recognised from its replies",
  );

  const replies: { user?: string; bot_id?: string }[] = Array.from({ length: 29 }, () => ({
    user: GUEST,
  }));
  replies.push({ bot_id: "B1" });
  slackWeb.replies.set(`${CHAN}:1400.1`, replies);
  await feed(slackBridge, "events_api", channelSays("1400.2", "and now?", "1400.1"));
  await answered(slackBridge, threadOf("1400.1"));
  assert.ok(slackWeb.posts().some((m) => (m.text as string).includes("Deep answer")));
  assert.equal(slackWeb.to("conversations.replies").at(-1)?.limit, 200);

  const asks = (): number => slackWeb.to("conversations.replies").length;
  slackWeb.failReplies = true;
  const before = asks();
  await feed(slackBridge, "events_api", channelSays("1300.2", "during outage", "1300.1"));
  now += 4 * 60 * 1000;
  await feed(slackBridge, "events_api", channelSays("1300.3", "still down", "1300.1"));
  assert.equal(asks() - before, 1);
  assert.equal(slackBridge.peek(threadOf("1300.1")), undefined);
  assert.equal(slackBridge.error, "");

  slackWeb.replies.set(`${CHAN}:1200.1`, [{ user: GUEST }, { bot_id: "B1" }]);
  await feed(slackBridge, "events_api", channelSays("1200.2", "during outage", "1200.1"));
  slackWeb.failReplies = false;
  now += 5 * 60 * 1000 + 1;
  await feed(slackBridge, "events_api", channelSays("1200.3", "after outage", "1200.1"));
  await answered(slackBridge, threadOf("1200.1"));
  assert.ok(slackWeb.posts().some((m) => (m.text as string).includes("After outage")));
});

test("test_in_a_work_channel_only_allowed_users_talk_and_only_the_owner_answers_slips", async () => {
  const folder = tmpDir();
  const brain = new FakeBrain(result("s-ba", "", SPEC), result("s-plan", "", PLAN));
  const project = repoProject(folder, brain);
  const [slackBridge, slackWeb] = bridge(folder, project, [ME, MEMBER]);
  slackBridge.startPumps();

  assert.ok((await slackBridge.command("channel add bad")).includes("starts with C or G"));
  assert.ok((await slackBridge.command(`channel add ${CHAN}`)).includes(CHAN));
  assert.ok((await slackBridge.command("")).includes(CHAN));

  await feed(slackBridge, "events_api", {
    event: {
      type: "app_mention",
      channel: CHAN,
      user: GUEST,
      ts: "1800.1",
      text: "<@U0BOT> edit code",
    },
  });
  assert.ok(
    slackWeb
      .posts()
      .some((m) => (m.text as string).includes("only with the people the owner allowed")),
  );
  assert.equal(slackBridge.peek(`slack:${CHAN}:1800.1`), undefined);

  const seats = lending(project, [spawn(async () => {})]);
  await feed(slackBridge, "events_api", {
    event: {
      type: "app_mention",
      channel: CHAN,
      user: MEMBER,
      ts: "1800.2",
      text: "<@U0BOT> fix the bug",
    },
  });
  assert.deepEqual(seats, ["member"]);

  const threadChat = `slack:${CHAN}:1800.2`;
  const featureId = await project.orch.startFeature("work channel feature", { chat: threadChat });
  await project.orch.waitIdle();
  await settle(slackBridge);
  const [approve] = slipButtons(slackWeb);
  await feed(slackBridge, "interactive", {
    type: "block_actions",
    user: { id: ME },
    trigger_id: "trig",
    channel: { id: CHAN },
    container: { channel_id: CHAN, message_ts: "t2", thread_ts: "1800.2" },
    message: { ts: "t2", thread_ts: "1800.2", text: "slip" },
    actions: [{ action_id: approve.action_id }],
  });
  assert.deepEqual(slackWeb.ephemerals().at(-1), {
    channel: CHAN,
    user: ME,
    text: OWNER_ONLY,
    thread_ts: "1800.2",
  });
  assert.equal(project.orch.feature(featureId).state, State.SPEC_GATE);

  let aborted = 0;
  slackBridge.box(threadChat).turn = {
    done: false,
    abort: () => aborted++,
  } as unknown as ChatOutbox["turn"];
  await feed(slackBridge, "interactive", {
    type: "block_actions",
    user: { id: GUEST },
    channel: { id: CHAN },
    container: { channel_id: CHAN, thread_ts: "1800.2" },
    message: { ts: "t2", thread_ts: "1800.2" },
    actions: [{ action_id: "stop" }],
  });
  assert.equal(aborted, 0);
  await feed(slackBridge, "interactive", {
    type: "block_actions",
    user: { id: MEMBER },
    channel: { id: CHAN },
    container: { channel_id: CHAN, thread_ts: "1800.2" },
    message: { ts: "t2", thread_ts: "1800.2" },
    actions: [{ action_id: "stop" }],
  });
  assert.equal(aborted, 1);

  assert.ok((await slackBridge.command(`channel remove ${CHAN}`)).includes("no work channel yet"));
});

test("test_guest_limits_cap_concurrent_threads_and_images_and_pass_download_limit", async (context) => {
  const folder = tmpDir();
  const project = repoProject(folder, new FakeBrain());
  const long = spawn((signal) => sleep(60_000, signal));
  context.after(() => long.abort());
  const seenImages: number[] = [];
  mock.method(project.lobby, "say", (_text: string, options?: { images?: unknown[] }) => {
    seenImages.push(options?.images?.length ?? 0);
    return long;
  });
  const [slackBridge, slackWeb] = bridge(folder, project, [ME]);
  const files = Array.from({ length: 6 }, (_, i) => ({
    mimetype: "image/png",
    size: 100,
    url_private_download: `https://files.slack.com/files-pri/T1-F${i}/img.png`,
  }));
  await feed(slackBridge, "events_api", {
    event: {
      type: "app_mention",
      channel: CHAN,
      user: GUEST,
      ts: "1900.1",
      text: "<@U0BOT> look at these",
      files,
    },
  });
  assert.deepEqual(seenImages, [4], "guests capped at 4 images");
  assert.equal(slackWeb.downloads.length, 4);
  assert.ok(slackWeb.limits.every((l) => l === 5 * 1024 * 1024));

  await feed(slackBridge, "events_api", {
    event: {
      type: "app_mention",
      channel: CHAN,
      user: GUEST,
      ts: "1900.2",
      text: "<@U0BOT> another question",
    },
  });
  assert.ok(slackWeb.posts().some((m) => (m.text as string).includes("one question at a time")));
  assert.equal(slackBridge.peek(`slack:${CHAN}:1900.2`), undefined);
});

interface StreamedTurn {
  outbox: ChatOutbox;
  stopped: { aborted: number };
}

async function streamedTurn(slackBridge: SlackProbe, chat: string): Promise<StreamedTurn> {
  const stopped = { aborted: 0 };
  const out = slackBridge.box(chat);
  out.turn = { done: false, abort: () => stopped.aborted++ } as unknown as ChatOutbox["turn"];
  out.text = "Hello";
  await slackBridge.flush(chat, out);
  return { outbox: out, stopped };
}

const stopIn = (messageTs: string, thread_ts: string): Json => ({
  type: "block_actions",
  user: { id: ME },
  channel: { id: CHAN },
  container: { channel_id: CHAN, message_ts: messageTs, thread_ts },
  message: { ts: messageTs, thread_ts },
  actions: [{ action_id: "stop" }],
});

test("test_native_streaming_starts_appends_and_stops_a_stream_with_its_own_stop_message_and_a_dm_never_streams", async (context: TestContext) => {
  await context.test(
    "start, append the delta only, stop with the rest; the Stop message goes when the stream ends",
    async () => {
      let now = 0;
      const folder = tmpDir();
      const project = repoProject(folder, new FakeBrain());
      const [slackBridge, slackWeb] = bridge(folder, project, [ME], { clock: () => now });
      slackWeb.streaming = true;
      const threadChat = `slack:${CHAN}:2000.1`;

      mock.method(
        project.lobby,
        "say",
        () => ({ done: false, abort: () => {} }) as unknown as Handle<void>,
      );
      await feed(slackBridge, "events_api", {
        event: {
          type: "app_mention",
          channel: CHAN,
          user: GUEST,
          ts: "2000.1",
          text: "<@U0BOT> stream this",
        },
      });
      const out = slackBridge.box(threadChat);
      out.live = true;
      out.text = "Hello";
      await slackBridge.flush(threadChat, out);

      const started = slackWeb.to("chat.startStream");
      assert.equal(started.length, 1);
      assert.deepEqual(started[0], {
        channel: CHAN,
        thread_ts: "2000.1",
        markdown_text: "Hello",
        recipient_user_id: GUEST,
        recipient_team_id: "T1",
      });

      now = 500;
      out.text = "Hello world";
      await slackBridge.flush(threadChat, out);
      assert.equal(slackWeb.to("chat.appendStream").length, 0, "Before 1.5s: no append yet");

      now = 1600;
      await slackBridge.flush(threadChat, out);
      assert.deepEqual(
        slackWeb.to("chat.appendStream"),
        [{ channel: CHAN, ts: "s1", markdown_text: " world" }],
        "After 1.5s: appends only the delta",
      );

      out.text = "Hello world!";
      out.live = false;
      out.turn = null;
      await slackBridge.flush(threadChat, out);
      assert.deepEqual(
        slackWeb.to("chat.stopStream"),
        [{ channel: CHAN, ts: "s1", markdown_text: "!" }],
        "Turn ends: finalizes with `chat.stopStream` carrying the remaining delta",
      );
      assert.equal(
        slackWeb.posts().length,
        1,
        "its Stop message was the only post, and it is gone now the stream ended",
      );
      assert.deepEqual(slackWeb.to("chat.delete"), [
        { channel: CHAN, ts: slackWeb.ts.get(slackWeb.posts()[0]) },
      ]);
    },
  );
  await context.test(
    "a streamed turn has its own Stop message that stops it and goes when it ends",
    async () => {
      const [, slackBridge, slackWeb] = guestChannel([]);
      slackWeb.streaming = true;
      const { outbox: out, stopped } = await streamedTurn(slackBridge, THREAD);
      assert.equal(slackWeb.to("chat.startStream").length, 1);
      const stop = slackWeb.posts()[0];
      assert.equal(stop.thread_ts, "2100.1");
      assert.equal(stop.blocks[1].elements[0].action_id, "stop");
      const messageTs = slackWeb.ts.get(stop) as string;

      await feed(slackBridge, "interactive", stopIn(messageTs, "2100.1"));
      assert.equal(stopped.aborted, 1);

      out.turn = { done: true } as unknown as ChatOutbox["turn"];
      await slackBridge.flush(THREAD, out);
      assert.deepEqual(slackWeb.to("chat.delete"), [{ channel: CHAN, ts: messageTs }]);
    },
  );
  await context.test("a stop message Slack will not delete loses its button instead", async () => {
    const [, slackBridge, slackWeb] = guestChannel([]);
    slackWeb.streaming = true;
    slackWeb.failDelete = true;
    const { outbox: out } = await streamedTurn(slackBridge, THREAD);
    const messageTs = slackWeb.ts.get(slackWeb.posts()[0]) as string;
    out.turn = { done: true } as unknown as ChatOutbox["turn"];
    await slackBridge.flush(THREAD, out);
    const edited = slackWeb.updates().find((u) => u.ts === messageTs);
    assert.equal(edited?.blocks.length, 1, "the text alone");
  });
  await context.test("a streamed reply does not ping a channel", async () => {
    const [, slackBridge, slackWeb] = guestChannel([]);
    slackWeb.streaming = true;
    const out = slackBridge.box(THREAD);
    out.live = true;
    out.text = "<!here> hi";
    await slackBridge.flush(THREAD, out);
    assert.equal(slackWeb.to("chat.startStream")[0].markdown_text, "&lt;!here> hi");
  });
  await context.test(
    "the stream runs without its Stop button when that message cannot be posted",
    async () => {
      const [, slackBridge, slackWeb] = guestChannel([]);
      slackWeb.streaming = true;
      const call = slackWeb.call.bind(slackWeb);
      slackWeb.call = async (method: string, params?: Json): Promise<Json> => {
        if (method === "chat.postMessage")
          throw new OperatingSystemError("Slack answered 500 down");
        return call(method, params);
      };
      const out = slackBridge.box(THREAD);
      out.live = true;
      out.text = "Hello";
      await slackBridge.flush(THREAD, out);
      assert.equal(slackWeb.to("chat.startStream").length, 1);
      assert.ok(slackBridge.error.startsWith("send:"), slackBridge.error);
    },
  );
  await context.test(
    "a DM never starts a native stream and shows its Stop button on the message",
    async () => {
      const [, slackBridge, slackWeb] = guestChannel([]);
      slackWeb.streaming = true;
      const out = slackBridge.box(CHAT);
      out.live = true;
      out.text = "working";
      await slackBridge.flush(CHAT, out);
      assert.equal(slackWeb.to("chat.startStream").length, 0);
      assert.equal(slackWeb.posts()[0].blocks[1].elements[0].action_id, "stop");
    },
  );
});

test("test_when_native_streaming_is_refused_or_hits_the_nine_minute_cap_the_message_goes_on_by_chat_update", async (context: TestContext) => {
  await context.test(
    "refused: falls back to chat.update with a Stop button, and the refusal is remembered",
    async () => {
      let now = 0;
      const folder = tmpDir();
      const project = repoProject(folder, new FakeBrain());
      const [slackBridge, slackWeb] = bridge(folder, project, [ME], { clock: () => now });
      slackWeb.failStream = "unknown_method";

      const out = slackBridge.box(THREAD);
      out.live = true;
      out.text = "working";
      await slackBridge.flush(THREAD, out);
      assert.equal(slackWeb.to("chat.startStream").length, 1);
      assert.equal(slackWeb.posts().length, 1);
      assert.equal(slackWeb.posts()[0].blocks[1].elements[0].action_id, "stop");

      out.live = false;
      out.text = "done";
      await slackBridge.flush(THREAD, out);
      out.live = true;
      out.text = "next turn";
      now = 2000;
      await slackBridge.flush(THREAD, out);
      assert.equal(slackWeb.to("chat.startStream").length, 1);
      assert.equal(slackWeb.posts().length, 2);
    },
  );
  await context.test(
    "a stream hitting the nine-minute cap switches to chat.update without duplicating",
    async () => {
      let now = 0;
      const folder = tmpDir();
      const project = repoProject(folder, new FakeBrain());
      const [slackBridge, slackWeb] = bridge(folder, project, [ME], { clock: () => now });
      slackWeb.streaming = true;

      const out = slackBridge.box(THREAD);
      out.live = true;
      out.text = "Part 1";
      await slackBridge.flush(THREAD, out);
      assert.equal(slackWeb.to("chat.startStream").length, 1);

      now = 9 * 60 * 1000 + 1000;
      out.text = "Part 1 and 2";
      await slackBridge.flush(THREAD, out);
      assert.equal(
        slackWeb.to("chat.stopStream").length,
        1,
        "Advance past the 9-minute cap: closes stream and switches the same message to `chat.update` + Stop",
      );
      assert.equal(slackWeb.updates().length, 1);
      assert.equal(slackWeb.updates()[0].ts, "s1");
      assert.equal(slackWeb.updates()[0].text, "Part 1 and 2");
      assert.equal(slackWeb.to("chat.startStream").length, 1, "no duplicate second stream");
      assert.equal(
        slackWeb.posts().length,
        1,
        "no duplicate post: the Stop message is the only one",
      );
      assert.equal(slackWeb.to("chat.delete").length, 1, "and it went when the stream closed");

      now += 2000;
      out.text = "Part 1 and 2 done";
      out.live = false;
      await slackBridge.flush(THREAD, out);
      assert.equal(
        slackWeb.to("chat.stopStream").length,
        1,
        "Subsequent updates continue editing `s1`, and finalization strips the Stop button cleanly; never double-stopped",
      );
      assert.equal(slackWeb.updates().at(-1)?.ts, "s1");
      assert.equal(slackWeb.updates().at(-1)?.text, "Part 1 and 2 done");
      assert.equal(slackWeb.updates().at(-1)?.blocks.length, 1);
    },
  );
});
