import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";
import { sleep } from "../src/aio.ts";
import { FakeBrain } from "../src/brain.ts";
import { OSError } from "../src/compat.ts";
import { newBrainResult } from "../src/domain.ts";
import { INBOX_CHAT } from "../src/inbox.ts";
import { FLOWS_OFF } from "../src/orchestrator/service.ts";
import { State } from "../src/orchestrator/state.ts";
import type { Hub } from "../src/ui/chat_bridge.ts";
import type { Project } from "../src/ui/project.ts";
import type { BotApi } from "../src/ui/telegram_chat.ts";
import { personalApp, tmpDir } from "./helpers.ts";
import { TelegramProbe } from "./probes.ts";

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

function bridge(dir: string, p: Project, allow: number[]): [TelegramProbe, FakeBot] {
  const home = path.join(dir, "home");
  mkdirSync(home, { recursive: true });
  writeFileSync(path.join(home, "telegram.json"), JSON.stringify({ token: "t0k3n", allow }));
  const hub: Hub = {
    current: () => p,
    projects: () => [p],
    command: async (p_, text, chat) => p_.channel.notify(chat, `ran ${text}`),
    known: () => [p.repo],
    switch: () => {},
    loggedIn: async () => true,
    changed: () => {},
  };
  const bot = new FakeBot();
  return [new TelegramProbe(home, hub, bot.make), bot];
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

  await p.channel.notify(INBOX_CHAT, "daily digest · 3 mails");
  await settle(tg);
  assert.ok(bot.sent().at(-1)?.text.endsWith("daily digest · 3 mails\n"));

  await tg.handle(msg(ME, "/start"));
  await tg.handle({ message: { chat: { id: ME, type: "private" }, from: { id: ME } } }); // no text
  await settle(tg);
  const said = bot.sent().map((m) => m.text as string);
  assert.ok(said.some((t) => t.includes("luxebots: write what you need")));
  assert.ok(said.some((t) => t.includes("luxebots reads text and photos only")));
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
  tg.follow();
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
  await tg.handle(press("Approve"));
  await p.orch.waitIdle();
  await settle(tg);
  assert.equal(p.orch.feature(fid).state, State.PLAN_REVIEW);
  assert.ok(all().join("").includes("spec approved"));
  assert.ok(bot.sent().at(-1)?.text.includes(`Gate <code>plan</code> · ${fid}`));

  await tg.handle(press("Reject"));
  assert.deepEqual(bot.sent().at(-1)?.reply_markup, { force_reply: true });
  await tg.handle(msg(ME, "add logout"));
  await p.orch.waitIdle();
  await settle(tg);
  assert.ok(brain.requests.at(-1)?.instruction.includes("add logout")); // the tech-lead replans with it
  assert.ok(all().join("").includes("plan rejected: add logout"));
  const old = press("Approve"); // the slip it answered, again: told to use /approve
  old.callback_query.data = `a${"0".repeat(8)}`;
  await tg.handle(old);
  assert.ok(bot.sent().at(-1)?.text.includes("before a restart"));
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
  const tg = new TelegramProbe(dir, hub, bot.make);
  assert.ok((await tg.command("")).includes("@BotFather"));
  assert.ok((await tg.command("token bad")).includes("refused"));
  const said = await tg.command("token 123:good");
  assert.ok(said.includes("@crewbot") && !said.includes("123:good"));
  await tg.command("allow 42");
  await tg.command("allow 7");
  await tg.command("deny 7");
  const saved = JSON.parse(readFileSync(path.join(dir, "telegram.json"), "utf-8"));
  assert.equal(saved.token, "123:good");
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
  await p.channel.notify(CHAT, "one");
  await p.channel.notify("telegram:43", "two");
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
  tg.follow();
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
  assert.equal(p.orch.feature(fid).state, State.SPEC_REVIEW);
});
