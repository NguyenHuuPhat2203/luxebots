import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { mock, test } from "node:test";
import { FakeBrain } from "../src/brains/brain.ts";
import { newBrainResult } from "../src/core/domain.ts";
import { Secrets } from "../src/core/secrets.ts";
import { INBOX_CHAT } from "../src/mail/inbox.ts";
import { FLOWS_OFF } from "../src/orchestrator/service.ts";
import { State } from "../src/orchestrator/state.ts";
import { sleep, spawn } from "../src/std/aio.ts";
import { OSError } from "../src/std/compat.ts";
import type { Hub } from "../src/ui/chat_apps/hub.ts";
import type { Out } from "../src/ui/chat_apps/outbox.ts";
import type { BotApi } from "../src/ui/chat_apps/telegram_chat.ts";
import type { Project } from "../src/ui/project.ts";
import { asking } from "../src/ui/slips.ts";
import { BASH, EDIT, handApp, until, waiting } from "./support/hand.ts";
import { personalApp, tmpDir, writeBotFile } from "./support/helpers.ts";
import { TelegramProbe } from "./support/probes.ts";

// biome-ignore lint/suspicious/noExplicitAny: Bot API params and updates are JSON, read by key
type Json = Record<string, any>;

const ME = 42;
const CHAT = "telegram:42";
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
 * The Bot API in memory: every call recorded, `getMe` refuses the token "bad",
 * `getUpdates` hands out `updates` one batch per poll (then none).
 */
class FakeBot implements BotApi {
  calls: [string, Json][] = [];
  updates: Json[][] = [];
  token = "";

  make = (token: string): FakeBot => {
    this.token = token;
    return this;
  };

  async call(method: string, _wait = 30, params: Json = {}): Promise<Json> {
    if (method === "getMe" && this.token === "bad") {
      throw new OSError("Telegram answered 401 Unauthorized");
    }
    this.calls.push([method, params]);
    if (method === "getUpdates") {
      await sleep(10); // a long poll that comes back empty
      return this.updates.shift() ?? [];
    }
    return method === "getMe" ? { username: "crewbot" } : { message_id: this.calls.length };
  }

  async download(): Promise<Uint8Array> {
    return new Uint8Array();
  }

  sent(method = "sendMessage"): Json[] {
    return this.calls.filter(([m]) => m === method).map(([, p]) => p);
  }
}

function bridge(
  dir: string,
  p: Project,
  allow: number[],
  owner: number | null = allow.includes(ME) ? ME : null,
): [TelegramProbe, FakeBot] {
  const home = path.join(dir, "home");
  mkdirSync(home, { recursive: true });
  writeBotFile(home, "telegram", { token: "t0k3n", allow, owner });
  const bot = new FakeBot();
  return [new TelegramProbe(home, hubOf(p), { bot: bot.make }), bot];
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
function restarted(dir: string, p: Project): [TelegramProbe, FakeBot] {
  const bot = new FakeBot();
  return [new TelegramProbe(path.join(dir, "home"), hubOf(p), { bot: bot.make }), bot];
}

function msg(user: number, text: string): Json {
  return { message: { chat: { id: user, type: "private" }, from: { id: user }, text } };
}

/** Let the followers take what was pushed, then send it. */
async function settle(tg: TelegramProbe): Promise<void> {
  await sleep(50);
  await tg.flushAll();
}

function repoProject(dir: string, brain: FakeBrain): Project {
  return personalApp(dir, brain).project;
}

test("test_a_telegram_chat_is_a_lobby_chat_its_owner_alone_can_use", async () => {
  const dir = tmpDir();
  const brain = new FakeBrain(result("s-route", "", ROUTE), result("s-dev", "**Chào** <anh>"));
  const p = repoProject(dir, brain);
  const [tg, bot] = bridge(dir, p, [ME]);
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
  await settle(tg);
  const said = bot.sent().map((m) => m.text as string);
  assert.ok(said.some((t) => t.includes("luxebots: write what you need")));
  assert.ok(said.some((t) => t.includes("luxebots reads text and photos only")));
});

test("test_a_photo_with_no_caption_reaches_the_developer_as_images_only", async () => {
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
});

test("test_the_bot_polls_and_answers_while_the_server_runs", async () => {
  const dir = tmpDir();
  const brain = new FakeBrain(result("s-route", "", ROUTE), result("s-dev", "xong"));
  const p = repoProject(dir, brain);
  const [tg, bot] = bridge(dir, p, [ME]);
  bot.updates = [[{ update_id: 5, ...msg(ME, "sửa lỗi đăng nhập") }]];
  const stop = new AbortController();
  const server = tg.run(stop.signal);
  for (let i = 0; i < 100; i++) {
    // the outbox is sent once a second
    await sleep(50);
    if (bot.sent().some((m) => m.text.includes("xong"))) break;
  }
  stop.abort();
  await server;
  assert.ok(
    bot.sent().some((m) => m.text.includes("xong")),
    tg.error,
  );
  const polls = bot.sent("getUpdates");
  assert.equal(polls[0].timeout, 10);
  assert.equal(polls.at(-1)?.offset, 6);
});

test("test_a_gate_slip_is_answered_with_its_buttons", async () => {
  const dir = tmpDir();
  const brain = new FakeBrain(
    result("s-ba", "", SPEC),
    result("s-plan", "", PLAN),
    result("s-plan2", "", PLAN),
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
});

test("test_a_waiting_gate_slip_is_not_posted_again_after_a_restart_and_its_old_button_still_answers", async () => {
  const dir = tmpDir();
  const brain = new FakeBrain(result("s-ba", "", SPEC), result("s-plan", "", PLAN));
  const p = repoProject(dir, brain);
  const [tg, bot] = bridge(dir, p, [ME]);
  tg.startPumps();
  const fid = await p.orch.startFeature("build a login API", { chat: CHAT });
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
  assert.equal(p.orch.feature(fid).state, State.PLAN_GATE);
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

test("test_stopping_the_bot_does_not_wait_for_a_send_that_never_answers", async () => {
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
});

test("test_a_gate_answered_while_the_flow_is_off_says_only_that_it_is_off", async () => {
  const dir = tmpDir();
  const p = repoProject(dir, new FakeBrain(result("s-ba", "", SPEC)));
  const [tg, bot] = bridge(dir, p, [ME]);
  tg.startPumps();
  const fid = await p.orch.startFeature("build a login API", { chat: CHAT });
  await p.orch.waitIdle();
  await settle(tg);
  const slip = bot
    .sent()
    .reverse()
    .find((m) => "reply_markup" in m) as Json;
  const data = slip.reply_markup.inline_keyboard[0][0].callback_data;
  p.settings.setFlows(false);
  const where = { chat: { id: ME }, message_id: 7 };
  await tg.handle({ callback_query: { id: "q", from: { id: ME }, data, message: where } });
  await settle(tg);
  const said = bot.sent().map((m) => m.text as string);
  assert.ok(said.some((t) => t.includes(FLOWS_OFF)));
  assert.ok(!said.some((t) => t.includes(`feature ${fid} ${FLOWS_OFF}`)));
  assert.equal(p.orch.feature(fid).state, State.SPEC_GATE);
});

/** The slips sent so far: a message with a keyboard, its text and its buttons as `[label, callback data]`. */
const slips = (bot: FakeBot): { text: string; buttons: [string, string][] }[] =>
  bot
    .sent()
    .filter((m) => m.reply_markup?.inline_keyboard)
    .map((m) => ({
      text: m.text as string,
      buttons: m.reply_markup.inline_keyboard.flat().map((b: Json) => [b.text, b.callback_data]),
    }));

const pressing = (data: string): Json => ({
  callback_query: { id: "q", from: { id: ME }, data, message: { chat: { id: ME }, message_id: 7 } },
});

const told = (bot: FakeBot): string =>
  bot
    .sent()
    .map((m) => m.text as string)
    .join("\n");

test("test_a_tool_slip_has_three_buttons_and_each_answers_its_call", async () => {
  const { dir, project: p, brain, turn } = handApp("always-ask");
  const [tg, bot] = bridge(dir, p, [ME]);
  tg.startPumps();
  brain.plan = [BASH, ["Bash", { command: "ls" }], EDIT];
  const done = await turn(CHAT);
  await settle(tg);
  const [bash, ls, edit] = slips(bot);
  assert.ok(bash.text.includes("Allow Bash?") && bash.text.includes("npm test"), bash.text);
  assert.ok(edit.text.includes("Allow Edit?"), edit.text);
  assert.ok(!bash.text.includes("Gate"), bash.text);
  assert.deepEqual(
    bash.buttons.map(([label]) => label),
    ["Approve", "Approve Bash for this chat", "Deny"],
  );
  assert.deepEqual(
    bash.buttons.map(([, data]) => data[0]),
    ["a", "c", "d"],
  );

  // Approve for this chat runs this call and the other Bash call that waits; Deny stops the Edit
  await tg.handle(pressing(bash.buttons[1][1]));
  await tg.handle(pressing(edit.buttons[2][1]));
  await done.promise;
  assert.deepEqual(brain.told, [null, null, "the human denied it"]);
  await settle(tg);
  assert.ok(told(bot).includes("approved Bash for this chat"), told(bot));
  assert.ok(told(bot).includes("denied Edit"), told(bot));
  // the chat has Bash now: the next call asks nothing
  brain.plan = [BASH];
  await (await turn(CHAT)).promise;
  assert.deepEqual(brain.told, [null]);
  assert.equal(slips(bot).length, 3);
  // the button of a call that was answered meanwhile says so, and runs nothing
  await tg.handle(pressing(ls.buttons[0][1]));
  await settle(tg);
  assert.ok(told(bot).includes("that slip is not waiting any more"), told(bot));
});

test("test_a_change_slip_has_approve_and_reject_and_a_reason_sends_the_developer_back", async () => {
  const { dir, repo, project: p, brain, turn } = handApp();
  writeFileSync(path.join(repo, "a.txt"), "old");
  const [tg, bot] = bridge(dir, p, [ME]);
  tg.startPumps();
  brain.writes = { "a.txt": "new" };
  await (await turn(CHAT)).promise;
  await settle(tg);
  const [change] = slips(bot);
  assert.ok(change.text.includes("Change #1: 1 file"), change.text);
  assert.ok(!change.text.includes("Gate"), change.text);
  assert.deepEqual(
    change.buttons.map(([label]) => label),
    ["Approve", "Reject"],
  );

  await tg.handle(pressing(change.buttons[1][1]));
  assert.deepEqual(bot.sent().at(-1)?.reply_markup, { force_reply: true });
  assert.ok(bot.sent().at(-1)?.text.includes("What should change in the change?"));
  await tg.handle(msg(ME, "keep the old one"));
  assert.equal(readFileSync(path.join(repo, "a.txt"), "utf-8"), "old");
  await until(() => brain.asked.length === 2); // the developer is sent back with the reason
  assert.ok(brain.asked[1]?.includes("keep the old one"), brain.asked.join("\n"));
  await settle(tg);
  assert.ok(told(bot).includes("change #1 rejected: keep the old one"), told(bot));

  // the next change is approved with its button
  brain.writes = { "b.txt": "b" };
  await (await turn(CHAT)).promise;
  await settle(tg);
  await tg.handle(pressing(slips(bot).at(-1)?.buttons[0][1] ?? ""));
  await settle(tg);
  assert.ok(told(bot).includes("change #2 approved"), told(bot));
  assert.deepEqual(waiting(p, "change"), []);
});

test("test_a_message_typed_while_a_tool_call_waits_denies_it_and_steers", async () => {
  const { dir, project: p, brain, turn } = handApp("always-ask");
  const [tg] = bridge(dir, p, [ME]);
  brain.plan = [BASH];
  brain.hear = true;
  const done = await turn(CHAT);
  assert.equal(waiting(p, "tool").length, 1);
  await tg.handle(msg(ME, "use lint instead"));
  await done.promise;
  assert.deepEqual(brain.told, ["the human sent a message instead: use lint instead"]);
  assert.deepEqual(brain.heard, ["use lint instead"]);
});

test("test_a_reject_reason_denies_the_calls_that_wait_before_it_rejects", async () => {
  const { dir, project: p, brain, turn } = handApp("always-ask");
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
    task_id: null,
  };
  await tg.flush(CHAT, Object.assign(tg.box(CHAT), { slips: [[p, gate]] as Out["slips"] }));
  await tg.handle(pressing(slips(bot)[0].buttons[1][1])); // Reject: its reason is the next message
  brain.plan = [BASH];
  const done = await turn(CHAT);
  await tg.handle(msg(ME, "add logout"));
  await done.promise;
  assert.deepEqual(order, [["f1", false, "add logout", null]]);
  assert.deepEqual(brain.told, ["the human sent a message instead: add logout"]);
});

test("test_a_bridge_that_first_follows_a_project_is_put_the_slips_already_waiting", async () => {
  // a tool call waiting and a change left before the bridge looked: nothing pushed them
  const { dir, repo, project: p, brain, turn } = handApp("always-ask");
  writeFileSync(path.join(repo, "a.txt"), "old");
  brain.writes = { "a.txt": "new" };
  brain.plan = [BASH];
  const done = await turn(CHAT);
  const [tg, bot] = bridge(dir, p, [ME]);
  tg.startPumps();
  await settle(tg);
  const [call] = slips(bot);
  assert.ok(call.text.includes("Allow Bash?"), call.text);
  assert.equal(call.buttons.length, 3);
  await tg.handle(pressing(call.buttons[0][1]));
  await done.promise;
  assert.deepEqual(brain.told, [null]);

  const [late, lateBot] = bridge(dir, p, [ME]); // another bridge, now that the turn left a change
  late.startPumps();
  await settle(late);
  const [change] = slips(lateBot);
  assert.ok(change.text.includes("Change #1: 1 file"), told(lateBot));
  assert.deepEqual(
    change.buttons.map(([label]) => label),
    ["Approve", "Reject"],
  );
});

test("test_the_old_buttons_of_a_withdrawn_change_slip_do_not_approve_the_bigger_change_put_up_again", async () => {
  const { dir, repo, project: p, brain, turn } = handApp();
  writeFileSync(path.join(repo, "a.txt"), "old");
  const [tg, bot] = bridge(dir, p, [ME]);
  tg.startPumps();
  brain.writes = { "a.txt": "new" };
  await (await turn(CHAT)).promise;
  await settle(tg);
  const [first] = slips(bot);
  assert.ok(first.text.includes("Change #1: 1 file"), first.text);
  // the next turn withdraws the slip; when it ends the same change is up again, with more in it
  brain.writes = { "b.txt": "b" };
  await (await turn(CHAT)).promise;
  await settle(tg);
  assert.ok(slips(bot).at(-1)?.text.includes("Change #1: 2 files"), told(bot));
  await tg.handle(pressing(first.buttons[0][1])); // Approve, on the slip that showed one file
  await settle(tg);
  assert.ok(told(bot).includes("not waiting any more"), told(bot));
  assert.equal(waiting(p, "change").length, 1); // the change nobody saw is still open
  await tg.handle(pressing(slips(bot).at(-1)?.buttons[0][1] ?? "")); // the slip that shows both
  await settle(tg);
  assert.ok(told(bot).includes("change #1 approved"), told(bot));
});

test("test_a_reject_reason_waiting_for_a_withdrawn_change_slip_is_not_spent_on_the_bigger_change", async () => {
  const { dir, repo, project: p, brain, turn } = handApp();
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
  await until(() => brain.asked.length === 3);
  assert.ok(brain.asked[2]?.includes("and add tests"), brain.asked.join("\n")); // an ordinary message, a turn
  assert.equal(readFileSync(path.join(repo, "a.txt"), "utf-8"), "new"); // nothing was put back
  assert.equal(waiting(p, "change").length, 1);
});

test("test_a_button_that_is_none_of_ours_does_not_use_up_the_slip", async () => {
  const { dir, repo, project: p, brain, turn } = handApp();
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
});

const MEMBER = 43;

test("test_an_allowed_user_who_is_not_the_owner_is_a_member_with_stop_and_start_only", async (t) => {
  const p = repoProject(tmpDir(), new FakeBrain());
  const seats: unknown[] = [];
  const long = spawn((signal) => sleep(60_000, signal));
  const turns = [spawn(async () => {}), spawn(async () => {}), long];
  t.after(() => long.abort());
  mock.method(p.lobby, "say", (_text: string, opts?: { seat?: string }) => {
    seats.push(opts?.seat ?? null);
    return turns.shift();
  });
  const [tg, bot] = bridge(tmpDir(), p, [ME, MEMBER]);
  await tg.handle(msg(MEMBER, "add a button"));
  await tg.handle(msg(ME, "and a link"));
  assert.deepEqual(seats, ["member", null]);

  await tg.handle(msg(MEMBER, "/settings"));
  await tg.handle(msg(MEMBER, "/repo"));
  await tg.handle(msg(MEMBER, "/start"));
  await tg.handle(msg(ME, "/settings"));
  await settle(tg);
  const said = bot.sent().map((m) => m.text as string);
  const all = said.join("");
  assert.equal(all.split("commands are for the owner of this bot").length - 1, 2);
  assert.equal(all.split("ran /").length - 1, 1); // the owner's alone
  assert.ok(all.includes("ran /settings"));
  assert.ok(said.some((t) => t.includes("waits for the owner of this bot")));

  await tg.handle(msg(MEMBER, "keep going"));
  const running = tg.peek(`telegram:${MEMBER}`)?.turn;
  await tg.handle(msg(MEMBER, "/stop"));
  assert.ok(running?.signal.aborted);
});

test("test_only_the_owner_answers_a_gate_slip_a_member_is_told_so_and_the_slip_stays", async () => {
  const dir = tmpDir();
  const brain = new FakeBrain(result("s-ba", "", SPEC), result("s-plan", "", PLAN));
  const p = repoProject(dir, brain);
  const [tg, bot] = bridge(dir, p, [ME, MEMBER]);
  tg.startPumps();
  const fid = await p.orch.startFeature("build a login API", { chat: CHAT });
  await p.orch.waitIdle();
  await settle(tg);
  const slip = bot
    .sent()
    .reverse()
    .find((m) => "reply_markup" in m) as Json;
  const data = slip.reply_markup.inline_keyboard[0][0].callback_data;
  const press = (user: number): Json => ({
    callback_query: {
      id: `q${user}`,
      from: { id: user },
      data,
      message: { chat: { id: ME }, message_id: 7 },
    },
  });
  await tg.handle(press(MEMBER));
  await p.orch.waitIdle();
  assert.equal(p.orch.feature(fid).state, State.SPEC_GATE);
  const asked = bot.sent("answerCallbackQuery");
  assert.equal(asked.at(-1)?.text, "only the owner of this bot answers this, in the web UI");
  assert.equal(bot.sent("editMessageReplyMarkup").length, 0); // its buttons stay

  await tg.handle(press(ME));
  await p.orch.waitIdle();
  assert.equal(p.orch.feature(fid).state, State.PLAN_GATE);
  assert.equal(bot.sent("answerCallbackQuery").at(-1)?.text, undefined);
});

test("test_a_report_goes_to_the_owners_dm_only_and_nowhere_without_an_owner", async () => {
  const dir = tmpDir();
  const p = repoProject(dir, new FakeBrain());
  const [tg, bot] = bridge(dir, p, [ME, MEMBER]);
  tg.startPumps();
  await p.channels.notify(INBOX_CHAT, "daily digest");
  await settle(tg);
  assert.deepEqual([...new Set(bot.sent().map((m) => m.chat_id))], [ME]);

  const [none, quiet] = bridge(tmpDir(), p, [ME, MEMBER], null);
  none.startPumps();
  await p.channels.notify(INBOX_CHAT, "another digest");
  await settle(none);
  assert.equal(quiet.sent().length, 0);
});
