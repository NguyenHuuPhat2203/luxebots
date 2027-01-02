import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { Secrets } from "../src/core/secrets.ts";
import type { ChannelMessage } from "../src/core/wire.ts";
import { INBOX_CHAT } from "../src/mail/inbox.ts";
import { FLOWS_OFF, type GateAnswer } from "../src/orchestrator/orchestrator.ts";
import { State } from "../src/orchestrator/state.ts";
import type { Hub } from "../src/server/chat_apps/hub.ts";
import type { ChatOutbox } from "../src/server/chat_apps/outbox.ts";
import { asking } from "../src/server/slips.ts";
import { SystemFailureError } from "../src/std/errors.ts";
import type { Json } from "../src/std/values.ts";
import { BASH, toolCallerApp, waitingSlips } from "./support/hand.ts";
import { eventually, present, temporaryFolder } from "./support/helpers.ts";
import { TelegramProbe } from "./support/probes.ts";
import { PLAN, ROUTE, result, SPEC } from "./support/scripts.ts";
import {
  buttonClick,
  CHAT,
  FakeBot,
  MEMBER,
  OWNER_ID,
  privateMessage,
  repoProject,
  restarted,
  sentSlips,
  sentText,
  settle,
  type TelegramButton,
  telegramBridge,
} from "./support/telegram_kit.ts";

const STOP_DEADLINE_MS = 1000;

type ButtonPress = {
  readonly callback_query: {
    readonly id: string;
    readonly from: { id: number };
    data: string;
    readonly message: { chat: { id: number }; message_id: number };
  };
};

const sentTexts = (bot: FakeBot): string[] => bot.sent().map((message) => message.text);

const lastKeyboard = (bot: FakeBot): TelegramButton[][] =>
  present(
    bot
      .sent()
      .reverse()
      .find((message) => message.reply_markup !== undefined)?.reply_markup?.inline_keyboard,
  );

async function assertStopsAtOnce(stop: AbortController, server: Promise<void>): Promise<void> {
  const startedAt: number = Date.now();
  stop.abort();
  await server;
  assert.ok(Date.now() - startedAt < STOP_DEADLINE_MS);
}

test("test_a_telegram_chat_is_a_lobby_chat_its_owner_alone_can_use_a_photo_needs_no_caption_and_a_member_start_waits", async () => {
  {
    const directory: string = temporaryFolder();
    const brain = new FakeBrain(result("s-route", "", ROUTE), result("s-dev", "**Chào** <anh>"));
    const project = repoProject(directory, brain);
    const { bridge: telegram, bot } = telegramBridge({
      dir: directory,
      project,
      allow: [OWNER_ID, MEMBER],
    });
    await telegram.handle(privateMessage(999, "hi"));
    await telegram.handle(privateMessage(999, "again"));
    const stranger = bot.sent();
    assert.equal(stranger.length, 1);
    assert.ok(brain.requests.length === 0);
    assert.ok(stranger[0].text.startsWith("luxebots: I asked the owner of this bot"));

    await telegram.handle(privateMessage(OWNER_ID, "/login api sk-ant-secret"));
    await telegram.handle(privateMessage(OWNER_ID, "xin chào"));
    const outbox: ChatOutbox | undefined = telegram.outboxIfAny(CHAT);
    assert.ok(outbox?.turn);
    await telegram.flush(CHAT, outbox);
    const draft = bot.sent("sendMessageDraft")[0];
    assert.equal(draft.can_stop, true, "a turn that has only just started already has a draft");
    assert.ok(!draft.text.includes("sk-ant-secret"), "the draft shows the refusal, not the key");
    await outbox.turn?.promise;
    await settle(telegram);
    const texts: string[] = sentTexts(bot).slice(1);
    assert.ok(texts.some((text) => text.includes("go in the web UI")));
    assert.ok(!texts.some((text) => text.includes("sk-ant-secret")));
    assert.ok(texts.some((text) => text.includes("<b>Chào</b> &lt;anh&gt;")));
    const log = project.log.load(CHAT);
    assert.equal(log[0].type, "notify", "the refusal comes first in the log");
    assert.equal(log[1].type, "human");
    assert.equal(log[1].text, "xin chào");

    await project.channels.notify(INBOX_CHAT, "daily digest · 3 mails");
    await settle(telegram);
    assert.ok(bot.sent().at(-1)?.text.endsWith("daily digest · 3 mails\n"));

    await telegram.handle(privateMessage(OWNER_ID, "/start"));
    await telegram.handle({
      message: { chat: { id: OWNER_ID, type: "private" }, from: { id: OWNER_ID } },
    });
    await telegram.handle(privateMessage(MEMBER, "/start"));
    await settle(telegram);
    const said: string[] = sentTexts(bot);
    assert.ok(said.some((text) => text.includes("luxebots: write what you need")));
    assert.ok(
      said.some((text) => text.includes("luxebots reads text and photos only")),
      "a message without text or photo",
    );
    assert.ok(
      said.some((text) => text.includes("waits for the owner of this bot")),
      "a member's /start waits for the owner",
    );
  }
  {
    const directory: string = temporaryFolder();
    const brain = new FakeBrain(result("s-dev", "nice"));
    const project = repoProject(directory, brain);
    const { bridge: telegram } = telegramBridge({ dir: directory, project, allow: [OWNER_ID] });
    await telegram.handle({
      message: {
        chat: { id: OWNER_ID, type: "private" },
        from: { id: OWNER_ID },
        photo: [{ file_id: "F1" }],
      },
    });
    await telegram.outboxIfAny(CHAT)?.turn?.promise;
    assert.equal(
      brain.requests.length,
      1,
      "a photo without caption goes to the developer: no router reads an empty text",
    );
    assert.equal(brain.requests[0].instruction, "");
    assert.equal(brain.requests[0].images.length, 1);
  }
});

test("test_the_bot_polls_and_answers_while_the_server_runs_and_stopping_does_not_wait_for_a_send_that_never_answers", async () => {
  {
    const directory: string = temporaryFolder();
    const brain = new FakeBrain(result("s-route", "", ROUTE), result("s-dev", "xong"));
    const project = repoProject(directory, brain);
    const { bridge: telegram, bot } = telegramBridge({
      dir: directory,
      project,
      allow: [OWNER_ID],
    });
    bot.updates = [[{ update_id: 5, ...privateMessage(OWNER_ID, "sửa lỗi đăng nhập") }]];
    const stop = new AbortController();
    const server: Promise<void> = telegram.run(stop.signal);
    await eventually("the developer's answer is sent", () =>
      bot.sent().some((message) => message.text.includes("xong")),
    );
    stop.abort();
    await server;
    assert.ok(
      bot.sent().some((message) => message.text.includes("xong")),
      telegram.error,
    );
    const polls = bot.callsTo("getUpdates");
    assert.equal(polls[0].timeout, 10);
    assert.equal(polls.at(-1)?.offset, 6);
  }
  {
    const directory: string = temporaryFolder();
    const project = repoProject(directory, new FakeBrain());
    const { bridge: telegram, bot } = telegramBridge({
      dir: directory,
      project,
      allow: [OWNER_ID],
    });
    const call = bot.call.bind(bot);
    bot.call = async (method: string, params?: Json): Promise<unknown> => {
      if (method === "getUpdates") throw new SystemFailureError("Telegram unreachable: offline");
      return call(method, params);
    };
    const stop = new AbortController();
    const server: Promise<void> = telegram.run(stop.signal);
    await eventually("the failed poll shows", () => telegram.error.startsWith("poll:"));
    assert.equal(telegram.error, "poll: Telegram unreachable: offline");
    await assertStopsAtOnce(stop, server);
  }
  {
    const directory: string = temporaryFolder();
    const project = repoProject(directory, new FakeBrain());
    const { bridge: telegram, bot } = telegramBridge({
      dir: directory,
      project,
      allow: [OWNER_ID],
    });
    const call = bot.call.bind(bot);
    let isSendStuck = false;
    bot.call = async (method: string, params?: Json): Promise<unknown> => {
      if (method !== "sendMessage") return call(method, params);
      isSendStuck = true;
      return new Promise<unknown>(() => {});
    };
    const stop = new AbortController();
    const server: Promise<void> = telegram.run(stop.signal);
    await project.channels.notify(CHAT, "one");
    await project.channels.notify("telegram:43", "two");
    await eventually("the flusher is stuck in its first send", () => isSendStuck);
    assert.ok(isSendStuck, "the flusher is stuck in its first send");
    assert.ok(telegram.outboxIfAny(CHAT) && telegram.outboxIfAny("telegram:43"));
    await assertStopsAtOnce(stop, server);
  }
});

test("test_a_gate_slip_is_answered_with_its_buttons_survives_a_restart_without_a_repost_and_says_when_the_flow_is_off", async () => {
  const directory: string = temporaryFolder();
  const brain = new FakeBrain(
    result("s-ba", "", SPEC),
    result("s-plan", "", PLAN),
    result("s-plan2", "", PLAN),
    result("s-ba2", "", SPEC),
    result("s-plan3", "", PLAN),
    result("s-ba3", "", SPEC),
  );
  const project = repoProject(directory, brain);
  const { bridge: telegram, bot } = telegramBridge({ dir: directory, project, allow: [OWNER_ID] });
  telegram.startPumps();
  const featureId: string = await project.orch.startFeature("build a login API", { chat: CHAT });
  await project.orch.waitIdle();
  await settle(telegram);

  const press = (which: "Approve" | "Reject"): ButtonPress => {
    const [approve, reject] = lastKeyboard(bot)[0];
    const data: string = (which === "Approve" ? approve : reject).callback_data;
    const where = { chat: { id: OWNER_ID }, message_id: 7 };
    return { callback_query: { id: "q", from: { id: OWNER_ID }, data, message: where } };
  };

  assert.ok(bot.sent().at(-1)?.text.includes(`Gate <code>spec</code> · ${featureId}`));
  const first = press("Approve");
  await telegram.handle(first);
  await project.orch.waitIdle();
  await settle(telegram);
  assert.equal(project.orch.feature(featureId).state, State.PLAN_GATE);
  assert.ok(sentTexts(bot).join("").includes("spec approved"));
  assert.ok(bot.sent().at(-1)?.text.includes(`Gate <code>plan</code> · ${featureId}`));

  await telegram.handle(press("Reject"));
  assert.deepEqual(bot.sent().at(-1)?.reply_markup, { force_reply: true });
  await telegram.handle(privateMessage(OWNER_ID, "add logout"));
  await project.orch.waitIdle();
  await settle(telegram);
  assert.ok(
    brain.requests.at(-1)?.instruction.includes("add logout"),
    "the tech-lead replans with the reason",
  );
  assert.ok(sentTexts(bot).join("").includes("plan rejected: add logout"));
  await telegram.handle(first);
  assert.ok(
    bot.sent().at(-1)?.text.includes("not waiting any more"),
    "a slip already answered says so",
  );
  assert.ok(
    !bot.sent().at(-1)?.text.includes("<feature>"),
    "a chat's change or tool slip has no feature to name",
  );
  const unseen = press("Approve");
  unseen.callback_query.data = `a${"0".repeat(8)}`;
  await telegram.handle(unseen);
  assert.ok(
    bot.sent().at(-1)?.text.includes("before a restart"),
    "a slip this run never sent is not said to be answered",
  );

  const kept: string = await project.orch.startFeature("kept across a restart", { chat: CHAT });
  await project.orch.waitIdle();
  await settle(telegram);
  const [approve] = lastKeyboard(bot)[0];
  const { bridge: again, bot: secondBot } = restarted(directory, project);
  again.startPumps();
  await settle(again);
  assert.equal(secondBot.sent().length, 0, "a waiting slip is not posted again after a restart");
  await again.handle(buttonClick(approve.callback_data));
  await project.orch.waitIdle();
  assert.equal(project.orch.feature(kept).state, State.PLAN_GATE, "its old button still answers");

  const off: string = await project.orch.startFeature("flow off", { chat: CHAT });
  await project.orch.waitIdle();
  await settle(telegram);
  const data: string = lastKeyboard(bot)[0][0].callback_data;
  project.settings.setFlows(false);
  await telegram.handle(buttonClick(data));
  await settle(telegram);
  const said: string[] = sentTexts(bot);
  assert.ok(said.some((text) => text.includes(FLOWS_OFF)));
  assert.ok(
    !said.some((text) => text.includes(`feature ${off} ${FLOWS_OFF}`)),
    "a gate answered while the flow is off says only that it is off",
  );
  assert.equal(project.orch.feature(off).state, State.SPEC_GATE);
});

test("test_the_telegram_command_checks_the_token_and_never_echoes_it", async () => {
  const directory: string = temporaryFolder();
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
  const bot = new FakeBot();
  const telegram = new TelegramProbe(directory, hub, { bot: bot.make });
  assert.ok((await telegram.command("")).includes("@BotFather"));
  assert.ok((await telegram.command("token bad")).includes("refused"));
  const said: string = await telegram.command("token 123:good");
  assert.ok(said.includes("@crewbot") && !said.includes("123:good"));
  await telegram.command("allow 42");
  await telegram.command("allow 7");
  await telegram.command("deny 7");
  const saved = JSON.parse(readFileSync(path.join(directory, "telegram.json"), "utf-8"));
  assert.ok(!("token" in saved), "the token is in the store, not in the bot's file");
  assert.equal(Secrets.inHome(directory).get("telegram.token"), "123:good");
  assert.deepEqual(saved.allow, [42]);
  assert.ok(!(await telegram.command("")).includes("123:good"));
});

test("test_a_reject_reason_denies_waiting_calls_is_not_spent_on_a_withdrawn_slip_and_a_button_of_none_of_ours_keeps_the_slip", async () => {
  {
    const { dir, project, brain, turn } = toolCallerApp("always-ask");
    const order: [string, boolean, string, string | null][] = [];
    project.orch.decide = (async (
      featureId: string,
      approved: boolean,
      options?: { reason?: string },
    ): Promise<GateAnswer> => {
      order.push([featureId, approved, options?.reason ?? "", asking(project, CHAT).tool]);
      return { gate: "spec", taskId: null, approved };
    }) as typeof project.orch.decide;
    const { bridge: telegram, bot } = telegramBridge({ dir, project, allow: [OWNER_ID] });
    const gate: ChannelMessage & { type: "ask" } = {
      type: "ask",
      kind: "gate",
      key: "gate:spec:",
      channel: "f1",
      gate: "spec",
      text: "t",
      taskId: null,
    };
    await telegram.flush(
      CHAT,
      Object.assign(telegram.outboxOf(CHAT), {
        slips: [{ project, ask: gate }] as ChatOutbox["slips"],
      }),
    );
    await telegram.handle(buttonClick(sentSlips(bot)[0].buttons[1][1]));
    brain.plan = [BASH];
    const done = await turn(CHAT);
    await telegram.handle(privateMessage(OWNER_ID, "add logout"));
    await done.promise;
    assert.deepEqual(
      order,
      [["f1", false, "add logout", null]],
      "the calls that wait are denied before the gate is rejected",
    );
    assert.deepEqual(brain.told, ["the human sent a message instead: add logout"]);
  }
  {
    const { dir, repo, project, brain, turn } = toolCallerApp();
    writeFileSync(path.join(repo, "a.txt"), "old");
    const { bridge: telegram, bot } = telegramBridge({ dir, project, allow: [OWNER_ID] });
    telegram.startPumps();
    brain.writes = { "a.txt": "new" };
    await (await turn(CHAT)).promise;
    await settle(telegram);
    await telegram.handle(buttonClick(sentSlips(bot)[0].buttons[1][1]));
    brain.writes = { "b.txt": "b" };
    await (await turn(CHAT)).promise;
    await settle(telegram);
    await telegram.handle(privateMessage(OWNER_ID, "and add tests"));
    await eventually("the developer gets the message", () => brain.asked.length === 3);
    assert.ok(
      brain.asked[2]?.includes("and add tests"),
      `a reason waiting for a withdrawn slip is an ordinary message: ${brain.asked.join("\n")}`,
    );
    assert.equal(readFileSync(path.join(repo, "a.txt"), "utf-8"), "new", "nothing was put back");
    assert.equal(waitingSlips(project, "change").length, 1);
  }
  {
    const { dir, repo, project, brain, turn } = toolCallerApp();
    writeFileSync(path.join(repo, "a.txt"), "old");
    const { bridge: telegram, bot } = telegramBridge({ dir, project, allow: [OWNER_ID] });
    telegram.startPumps();
    brain.writes = { "a.txt": "new" };
    await (await turn(CHAT)).promise;
    await settle(telegram);
    const [change] = sentSlips(bot);
    const sent: number = bot.sent().length;
    await telegram.handle(buttonClick(`x${change.buttons[0][1].slice(1)}`));
    assert.equal(bot.sent().length, sent, "a letter no button has does not use up the slip");
    await telegram.handle(buttonClick(change.buttons[0][1]));
    await settle(telegram);
    assert.ok(sentText(bot).includes("change #1 approved"), sentText(bot));
  }
});
