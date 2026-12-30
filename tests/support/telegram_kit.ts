import { mkdirSync } from "node:fs";
import path from "node:path";
import type { FakeBrain } from "../../src/brains/brain.ts";
import type { BotApi } from "../../src/server/chat_apps/telegram_chat.ts";
import type { Project } from "../../src/server/project.ts";
import { sleep } from "../../src/std/aio.ts";
import { SystemFailureError } from "../../src/std/compat.ts";
import { fakeHub, type Json, personalApp, writeBotFile } from "./helpers.ts";
import { TelegramProbe } from "./probes.ts";

export type { Json } from "./helpers.ts";
export { PLAN, ROUTE, result, SPEC } from "./scripts.ts";

const OWNER_ID: number = 42;

export { OWNER_ID as ME };
export const CHAT: string = "telegram:42";
export const MEMBER: number = 43;

const EMPTY_LONG_POLL_MS: number = 10;
const FOLLOWERS_TAKE_MS: number = 50;

export class FakeBot implements BotApi {
  calls: [string, Json][] = [];
  updates: Json[][] = [];
  token: string = "";

  make = (token: string): FakeBot => {
    this.token = token;
    return this;
  };

  async call(method: string, _wait: number = 30, params: Json = {}): Promise<Json> {
    if (method === "getMe" && this.token === "bad") {
      throw new SystemFailureError("Telegram answered 401 Unauthorized");
    }
    this.calls.push([method, params]);
    if (method === "getUpdates") {
      await sleep(EMPTY_LONG_POLL_MS);
      return this.updates.shift() ?? [];
    }
    return method === "getMe" ? { username: "crewbot" } : { message_id: this.calls.length };
  }

  async download(): Promise<Uint8Array> {
    return new Uint8Array();
  }

  sent(method: string = "sendMessage"): Json[] {
    return this.calls.filter(([name]) => name === method).map(([, params]) => params);
  }
}

export function bridge(
  dir: string,
  project: Project,
  allow: number[],
  owner: number | null = allow.includes(OWNER_ID) ? OWNER_ID : null,
): [TelegramProbe, FakeBot] {
  const home = path.join(dir, "home");
  mkdirSync(home, { recursive: true });
  writeBotFile(home, "telegram", { token: "t0k3n", allow, owner });
  const bot = new FakeBot();
  return [new TelegramProbe(home, fakeHub(project), { bot: bot.make }), bot];
}

export function restarted(dir: string, project: Project): [TelegramProbe, FakeBot] {
  const bot = new FakeBot();
  const home = path.join(dir, "home");
  return [new TelegramProbe(home, fakeHub(project), { bot: bot.make }), bot];
}

export function privateMessage(user: number, text: string): Json {
  return { message: { chat: { id: user, type: "private" }, from: { id: user }, text } };
}

export async function settle(telegramBridge: TelegramProbe): Promise<void> {
  await sleep(FOLLOWERS_TAKE_MS);
  await telegramBridge.flushAll();
}

export function repoProject(dir: string, brain: FakeBrain): Project {
  return personalApp(dir, brain).project;
}

export interface SentSlip {
  text: string;
  buttons: [label: string, data: string][];
}

export const sentSlips = (bot: FakeBot): SentSlip[] =>
  bot
    .sent()
    .filter((message) => message.reply_markup?.inline_keyboard)
    .map((message) => ({
      text: message.text as string,
      buttons: message.reply_markup.inline_keyboard
        .flat()
        .map((button: Json) => [button.text, button.callback_data]),
    }));

export const buttonClick = (data: string): Json => ({
  callback_query: {
    id: "q",
    from: { id: OWNER_ID },
    data,
    message: { chat: { id: OWNER_ID }, message_id: 7 },
  },
});

export const sentText = (bot: FakeBot): string =>
  bot
    .sent()
    .map((message) => message.text as string)
    .join("\n");
