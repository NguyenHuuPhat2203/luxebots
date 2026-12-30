import { mkdirSync } from "node:fs";
import path from "node:path";
import type { FakeBrain } from "../../src/brains/brain.ts";
import { newBrainResult } from "../../src/core/domain.ts";
import type { Hub } from "../../src/server/chat_apps/hub.ts";
import type { BotApi } from "../../src/server/chat_apps/telegram_chat.ts";
import type { Project } from "../../src/server/project.ts";
import { sleep } from "../../src/std/aio.ts";
import { OperatingSystemError } from "../../src/std/compat.ts";
import { personalApp, writeBotFile } from "./helpers.ts";
import { TelegramProbe } from "./probes.ts";

// biome-ignore lint/suspicious/noExplicitAny: Bot API params and updates are JSON, read by key
export type Json = Record<string, any>;

export const ME = 42;
export const CHAT = "telegram:42";
export const ROUTE = {
  department: "it-department",
  model: "sonnet",
  effort: "medium",
  flow: "none",
  feature_id: "",
  approved: false,
  reason: "",
};
export const SPEC = {
  title: "T",
  userStories: ["s"],
  acceptanceCriteria: [{ text: "ac1", verify: "read" }],
  questions: [],
};
export const PLAN = {
  tasks: [{ id: "api", role: "software-engineer", instruction: "i", dependsOn: [] }],
};

export const result = (sessionId: string, text: string, structured?: Json) =>
  newBrainResult({ sessionId, text, structured: structured ?? null });

/**
 * The Bot API in memory: every call recorded, `getMe` refuses the token "bad",
 * `getUpdates` hands out `updates` one batch per poll (then none).
 */
export class FakeBot implements BotApi {
  calls: [string, Json][] = [];
  updates: Json[][] = [];
  token = "";

  make = (token: string): FakeBot => {
    this.token = token;
    return this;
  };

  async call(method: string, _wait = 30, params: Json = {}): Promise<Json> {
    if (method === "getMe" && this.token === "bad") {
      throw new OperatingSystemError("Telegram answered 401 Unauthorized");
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

export function bridge(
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

export const hubOf = (p: Project): Hub => ({
  current: () => p,
  projects: () => [p],
  command: async (p_, text, chat) => p_.channels.notify(chat, `ran ${text}`),
  known: () => [p.repo],
  switch: () => {},
  loggedIn: async () => true,
  changed: () => {},
});

/** The same bot after a restart: a new bridge over the files the old one left in `dir`. */
export function restarted(dir: string, p: Project): [TelegramProbe, FakeBot] {
  const bot = new FakeBot();
  return [new TelegramProbe(path.join(dir, "home"), hubOf(p), { bot: bot.make }), bot];
}

export function msg(user: number, text: string): Json {
  return { message: { chat: { id: user, type: "private" }, from: { id: user }, text } };
}

/** Let the followers take what was pushed, then send it. */
export async function settle(tg: TelegramProbe): Promise<void> {
  await sleep(50);
  await tg.flushAll();
}

export function repoProject(dir: string, brain: FakeBrain): Project {
  return personalApp(dir, brain).project;
}

/** The slips sent so far: a message with a keyboard, its text and its buttons as `[label, callback data]`. */
export const slips = (bot: FakeBot): { text: string; buttons: [string, string][] }[] =>
  bot
    .sent()
    .filter((m) => m.reply_markup?.inline_keyboard)
    .map((m) => ({
      text: m.text as string,
      buttons: m.reply_markup.inline_keyboard.flat().map((b: Json) => [b.text, b.callback_data]),
    }));

export const pressing = (data: string): Json => ({
  callback_query: { id: "q", from: { id: ME }, data, message: { chat: { id: ME }, message_id: 7 } },
});

export const told = (bot: FakeBot): string =>
  bot
    .sent()
    .map((m) => m.text as string)
    .join("\n");

export const MEMBER = 43;
