import assert from "node:assert/strict";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { Secrets } from "../src/core/secrets.ts";
import { INBOX_CHAT } from "../src/mail/inbox.ts";
import { FLOWS_OFF } from "../src/orchestrator/orchestrator.ts";
import { State } from "../src/orchestrator/state.ts";
import type { Hub } from "../src/server/chat_apps/hub.ts";
import type { ChatOutbox } from "../src/server/chat_apps/outbox.ts";
import { asking } from "../src/server/slips.ts";
import { sleep } from "../src/std/aio.ts";
import { OperatingSystemError } from "../src/std/compat.ts";
import { BASH, eventually, toolCallerApp, waitingSlips } from "./support/hand.ts";
import { tmpDir } from "./support/helpers.ts";
import { TelegramProbe } from "./support/probes.ts";
import {
  bridge,
  CHAT,
  FakeBot,
  type Json,
  ME,
  MEMBER,
  msg,
  PLAN,
  pressing,
  ROUTE,
  repoProject,
  restarted,
  result,
  SPEC,
  settle,
  slips,
  told,
} from "./support/telegram_kit.ts";

test("test_a_telegram_chat_is_a_lobby_chat_its_owner_alone_can_use_a_photo_needs_no_caption_and_a_member_start_waits", async () => {
  {
    const dir = tmpDir();
    const brain = new FakeBrain(result("s-route", "", ROUTE), result("s-dev", "**Chào** <anh>"));
    const p = repoProject(dir, brain);
    const [tg, bot] = bridge(dir, p, [ME, MEMBER]);
    await tg.handle(msg(999, "hi"));
    await tg.handle(msg(999, "again"));
    const stranger = bot.sent();
    assert.equal(stranger.length, 1);
    assert.ok(brain.requests.length === 0);
    assert.ok(stranger[0].text.startsWith("luxebots: I asked the owner of this bot"));

    await tg.handle(msg(ME, "/login api sk-ant-secret"));
    await tg.handle(msg(ME, "xin chào"));
    const out = tg.peek(CHAT);
    assert.ok(out?.turn);
    await tg.flush(CHAT, out); // the turn has only just started: a "Thinking" draft
    // Python's draft is empty here (its follower has not run yet); in Node it already shows the refusal
    const draft = bot.sent("sendMessageDraft")[0];
    assert.equal(draft.can_stop, true);
    assert.ok(!draft.text.includes("sk-ant-secret"));
    await out.turn?.promise;
    await settle(tg);
    const texts = bot
      .sent()
      .slice(1)
      .map((m) => m.text as string);
    assert.ok(texts.some((t) => t.includes("go in the web UI")));
    assert.ok(!texts.some((t) => t.includes("sk-ant-secret")));
    assert.ok(texts.some((t) => t.includes("<b>Chào</b> &lt;anh&gt;")));
    const log = p.log.load(CHAT);
    assert.equal(log[0].type, "notify"); // the refusal
    assert.equal(log[1].type, "human");
    assert.equal(log[1].text, "xin chào");

    await p.channels.notify(INBOX_CHAT, "daily digest · 3 mails");
    await settle(tg);
    assert.ok(bot.sent().at(-1)?.text.endsWith("daily digest · 3 mails\n"));

    await tg.handle(msg(ME, "/start"));
    await tg.handle({ message: { chat: { id: ME, type: "private" }, from: { id: ME } } }); // no text
    await tg.handle(msg(MEMBER, "/start")); // a member's /start waits for the owner
    await settle(tg);
    const said = bot.sent().map((m) => m.text as string);
    assert.ok(said.some((t) => t.includes("luxebots: write what you need")));
    assert.ok(said.some((t) => t.includes("luxebots reads text and photos only")));
    assert.ok(said.some((t) => t.includes("waits for the owner of this bot")));
  }
  {
    // a photo with no caption reaches the developer as images only
    const dir = tmpDir();
    const brain = new FakeBrain(result("s-dev", "nice"));
    const p = repoProject(dir, brain);
    const [tg] = bridge(dir, p, [ME]);
    await tg.handle({
      message: {
        chat: { id: ME, type: "private" },
        from: { id: ME },
        photo: [{ file_id: "F1" }],
      },
    });
    await tg.peek(CHAT)?.turn?.promise;
    assert.equal(brain.requests.length, 1); // the developer: no router read an empty text
    assert.equal(brain.requests[0].instruction, "");
    assert.equal(brain.requests[0].images.length, 1);
  }
});

test("test_the_bot_polls_and_answers_while_the_server_runs_and_stopping_does_not_wait_for_a_send_that_never_answers", async () => {
  {
    const dir = tmpDir();
    const brain = new FakeBrain(result("s-route", "", ROUTE), result("s-dev", "xong"));
    const p = repoProject(dir, brain);
    const [tg, bot] = bridge(dir, p, [ME]);
    bot.updates = [[{ update_id: 5, ...msg(ME, "sửa lỗi đăng nhập") }]];
    const stop = new AbortController();
    const server = tg.run(stop.signal);
    await eventually(() => bot.sent().some((m) => m.text.includes("xong"))); // the outbox is sent once a second
    stop.abort();
    await server;
    assert.ok(
      bot.sent().some((m) => m.text.includes("xong")),
      tg.error,
    );
    const polls = bot.sent("getUpdates");
    assert.equal(polls[0].timeout, 10);
    assert.equal(polls.at(-1)?.offset, 6);
  }
  {
    // a poll that fails is recorded and tried again later; stopping does not wait for the pause
    const dir = tmpDir();
    const p = repoProject(dir, new FakeBrain());
    const [tg, bot] = bridge(dir, p, [ME]);
    const call = bot.call.bind(bot);
    bot.call = async (method, wait, params) => {
      if (method === "getUpdates") throw new OperatingSystemError("Telegram unreachable: offline");
      return call(method, wait, params);
    };
    const stop = new AbortController();
    const server = tg.run(stop.signal);
    await eventually(() => tg.error.startsWith("poll:"));
    assert.equal(tg.error, "poll: Telegram unreachable: offline");
    const t = Date.now();
    stop.abort();
    await server;
    assert.ok(Date.now() - t < 1000);
  }
  {
    const dir = tmpDir();
    const p = repoProject(dir, new FakeBrain());
    const [tg, bot] = bridge(dir, p, [ME]);
    const call = bot.call.bind(bot);
    bot.call = async (method, wait, params) =>
      method === "sendMessage" ? new Promise<Json>(() => {}) : call(method, wait, params);
    const stop = new AbortController();
    const server = tg.run(stop.signal);
    await p.channels.notify(CHAT, "one");
    await p.channels.notify("telegram:43", "two");
    await sleep(1300); // the flusher is now stuck in its first send
    assert.ok(tg.peek(CHAT) && tg.peek("telegram:43"));
    const t = Date.now();
    stop.abort();
    await server;
    assert.ok(Date.now() - t < 1000);
  }
});

test("test_a_gate_slip_is_answered_with_its_buttons_survives_a_restart_without_a_repost_and_says_when_the_flow_is_off", async () => {
  const dir = tmpDir();
  const brain = new FakeBrain(
    result("s-ba", "", SPEC),
    result("s-plan", "", PLAN),
    result("s-plan2", "", PLAN),
    result("s-ba2", "", SPEC),
    result("s-plan3", "", PLAN),
    result("s-ba3", "", SPEC),
  );
  const p = repoProject(dir, brain);
  const [tg, bot] = bridge(dir, p, [ME]);
  tg.startPumps();
  const fid = await p.orch.startFeature("build a login API", { chat: CHAT });
  await p.orch.waitIdle();
  await settle(tg);

  const press = (which: string): Json => {
    const slip = bot
      .sent()
      .reverse()
      .find((m) => "reply_markup" in m);
    const [approve, reject] = (slip as Json).reply_markup.inline_keyboard[0];
    const data = (which === "Approve" ? approve : reject).callback_data;
    const where = { chat: { id: ME }, message_id: 7 };
    return { callback_query: { id: "q", from: { id: ME }, data, message: where } };
  };
  const all = () => bot.sent().map((m) => m.text as string);

  assert.ok(bot.sent().at(-1)?.text.includes(`Gate <code>spec</code> · ${fid}`));
  const first = press("Approve");
  await tg.handle(first);
  await p.orch.waitIdle();
  await settle(tg);
  assert.equal(p.orch.feature(fid).state, State.PLAN_GATE);
  assert.ok(all().join("").includes("spec approved"));
  assert.ok(bot.sent().at(-1)?.text.includes(`Gate <code>plan</code> · ${fid}`));

  await tg.handle(press("Reject"));
  assert.deepEqual(bot.sent().at(-1)?.reply_markup, { force_reply: true });
  await tg.handle(msg(ME, "add logout"));
  await p.orch.waitIdle();
  await settle(tg);
  assert.ok(brain.requests.at(-1)?.instruction.includes("add logout")); // the tech-lead replans with it
  assert.ok(all().join("").includes("plan rejected: add logout"));
  await tg.handle(first); // the slip it answered, again: told to use /approve
  assert.ok(bot.sent().at(-1)?.text.includes("not waiting any more"));
  assert.ok(!bot.sent().at(-1)?.text.includes("<feature>")); // a chat's change or tool slip has no feature to name
  const unseen = press("Approve"); // a slip this run never sent (a restart): told so, not that it was answered
  unseen.callback_query.data = `a${"0".repeat(8)}`;
  await tg.handle(unseen);
  assert.ok(bot.sent().at(-1)?.text.includes("before a restart"));

  // a waiting gate slip is not posted again after a restart and its old button still answers
  const kept = await p.orch.startFeature("kept across a restart", { chat: CHAT });
  await p.orch.waitIdle();
  await settle(tg);
  const slip = bot
    .sent()
    .reverse()
    .find((m) => "reply_markup" in m) as Json;
  const [approve] = slip.reply_markup.inline_keyboard[0];
  const [again, bot2] = restarted(dir, p);
  again.startPumps();
  await settle(again);
  assert.equal(bot2.sent().length, 0);
  await again.handle(pressing(approve.callback_data));
  await p.orch.waitIdle();
  assert.equal(p.orch.feature(kept).state, State.PLAN_GATE);

  // a gate answered while the flow is off says only that it is off
  const off = await p.orch.startFeature("flow off", { chat: CHAT });
  await p.orch.waitIdle();
  await settle(tg);
  const offSlip = bot
    .sent()
    .reverse()
    .find((m) => "reply_markup" in m) as Json;
  const data = offSlip.reply_markup.inline_keyboard[0][0].callback_data;
  p.settings.setFlows(false);
  await tg.handle(pressing(data));
  await settle(tg);
  const said = bot.sent().map((m) => m.text as string);
  assert.ok(said.some((t) => t.includes(FLOWS_OFF)));
  assert.ok(!said.some((t) => t.includes(`feature ${off} ${FLOWS_OFF}`)));
  assert.equal(p.orch.feature(off).state, State.SPEC_GATE);
});

test("test_the_telegram_command_checks_the_token_and_never_echoes_it", async () => {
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
  const bot = new FakeBot();
  const tg = new TelegramProbe(dir, hub, { bot: bot.make });
  assert.ok((await tg.command("")).includes("@BotFather"));
  assert.ok((await tg.command("token bad")).includes("refused"));
  const said = await tg.command("token 123:good");
  assert.ok(said.includes("@crewbot") && !said.includes("123:good"));
  await tg.command("allow 42");
  await tg.command("allow 7");
  await tg.command("deny 7");
  const saved = JSON.parse(readFileSync(path.join(dir, "telegram.json"), "utf-8"));
  assert.ok(!("token" in saved)); // the token is in the store, not in the bot's file
  assert.equal(Secrets.in(dir).get("telegram.token"), "123:good");
  assert.deepEqual(saved.allow, [42]);
  assert.ok(!(await tg.command("")).includes("123:good"));
});

test("test_a_reject_reason_denies_waiting_calls_is_not_spent_on_a_withdrawn_slip_and_a_button_of_none_of_ours_keeps_the_slip", async () => {
  {
    // a reject reason denies the calls that wait before it rejects
    const { dir, project: p, brain, turn } = toolCallerApp("always-ask");
    const order: [string, boolean, string, string | null][] = [];
    p.orch.decide = (async (fid: string, approved: boolean, opts?: { reason?: string }) => {
      // the calls that wait are already denied when the gate is rejected
      order.push([fid, approved, opts?.reason ?? "", asking(p, CHAT).tool]);
      return "spec rejected";
    }) as typeof p.orch.decide;
    const [tg, bot] = bridge(dir, p, [ME]);
    const gate = {
      type: "ask" as const,
      kind: "gate" as const,
      key: "gate:spec:",
      channel: "f1",
      gate: "spec",
      text: "t",
      taskId: null,
    };
    await tg.flush(
      CHAT,
      Object.assign(tg.box(CHAT), { slips: [[p, gate]] as ChatOutbox["slips"] }),
    );
    await tg.handle(pressing(slips(bot)[0].buttons[1][1])); // Reject: its reason is the next message
    brain.plan = [BASH];
    const done = await turn(CHAT);
    await tg.handle(msg(ME, "add logout"));
    await done.promise;
    assert.deepEqual(order, [["f1", false, "add logout", null]]);
    assert.deepEqual(brain.told, ["the human sent a message instead: add logout"]);
  }
  {
    // a reject reason waiting for a withdrawn change slip is not spent on the bigger change
    const { dir, repo, project: p, brain, turn } = toolCallerApp();
    writeFileSync(path.join(repo, "a.txt"), "old");
    const [tg, bot] = bridge(dir, p, [ME]);
    tg.startPumps();
    brain.writes = { "a.txt": "new" };
    await (await turn(CHAT)).promise;
    await settle(tg);
    await tg.handle(pressing(slips(bot)[0].buttons[1][1])); // Reject: the next message is its reason
    brain.writes = { "b.txt": "b" };
    await (await turn(CHAT)).promise; // a new turn: the slip is withdrawn and put up again
    await settle(tg);
    await tg.handle(msg(ME, "and add tests"));
    await eventually(() => brain.asked.length === 3);
    assert.ok(brain.asked[2]?.includes("and add tests"), brain.asked.join("\n")); // an ordinary message, a turn
    assert.equal(readFileSync(path.join(repo, "a.txt"), "utf-8"), "new"); // nothing was put back
    assert.equal(waitingSlips(p, "change").length, 1);
  }
  {
    // a button that is none of ours does not use up the slip
    const { dir, repo, project: p, brain, turn } = toolCallerApp();
    writeFileSync(path.join(repo, "a.txt"), "old");
    const [tg, bot] = bridge(dir, p, [ME]);
    tg.startPumps();
    brain.writes = { "a.txt": "new" };
    await (await turn(CHAT)).promise;
    await settle(tg);
    const [change] = slips(bot);
    const sent = bot.sent().length;
    await tg.handle(pressing(`x${change.buttons[0][1].slice(1)}`)); // a letter no button has
    assert.equal(bot.sent().length, sent);
    await tg.handle(pressing(change.buttons[0][1]));
    await settle(tg);
    assert.ok(told(bot).includes("change #1 approved"), told(bot));
  }
});
