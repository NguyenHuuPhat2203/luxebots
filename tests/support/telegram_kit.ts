import { mkdirSync } from "node:fs";
import path from "node:path";
import type { FakeBrain } from "../../src/brains/brain.ts";
import type { BridgeTiming } from "../../src/server/chat_apps/chat_bridge.ts";
import type { BotApi } from "../../src/server/chat_apps/telegram_chat.ts";
import type { Project } from "../../src/server/project.ts";
import { sleep } from "../../src/std/aio.ts";
import { SystemFailureError } from "../../src/std/errors.ts";
import type { Json } from "../../src/std/values.ts";
import {
  checked,
  fakeHub,
  type Guard,
  isAnything,
  isNumber,
  isText,
  listOf,
  optional,
  personalApp,
  shapeOf,
  writeBotFile,
} from "./helpers.ts";
import { TelegramProbe } from "./probes.ts";

export interface TelegramButton {
  readonly text: string;
  readonly callback_data: string;
}

export interface TelegramMarkup {
  readonly inline_keyboard?: TelegramButton[][];
  readonly force_reply?: boolean;
}

export interface TelegramParams {
  readonly chat_id?: unknown;
  readonly text?: string;
  readonly reply_markup?: TelegramMarkup;
  readonly can_stop?: boolean;
  readonly timeout?: number;
  readonly offset?: number;
}

export interface TelegramMessage extends TelegramParams {
  readonly text: string;
}

const isButton = shapeOf<TelegramButton>({ text: isText, callback_data: isText });
const isMarkup = shapeOf<TelegramMarkup>({
  inline_keyboard: optional(listOf(listOf(isButton))),
  force_reply: optional((value: unknown): value is boolean => typeof value === "boolean"),
});
const parameterFields: { [K in keyof TelegramParams]-?: Guard<TelegramParams[K]> } = {
  chat_id: isAnything,
  text: optional(isText),
  reply_markup: optional(isMarkup),
  can_stop: optional((value: unknown): value is boolean => typeof value === "boolean"),
  timeout: optional(isNumber),
  offset: optional(isNumber),
};
const isParams = shapeOf<TelegramParams>(parameterFields);
const isMessage = shapeOf<TelegramMessage>({ ...parameterFields, text: isText });

export const OWNER_ID: number = 42;

export const CHAT: string = "telegram:42";
export const MEMBER: number = 43;

const EMPTY_LONG_POLL_MS: number = 10;

export class FakeBot implements BotApi {
  calls: [string, Json][] = [];
  updates: Json[][] = [];
  token: string = "";

  make = (token: string): FakeBot => {
    this.token = token;
    return this;
  };

  async call(method: string, params: Json = {}): Promise<unknown> {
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

  sent(method: string = "sendMessage"): TelegramMessage[] {
    return this.paramsOf(method).map((params) => checked(params, isMessage));
  }

  callsTo(method: string): TelegramParams[] {
    return this.paramsOf(method).map((params) => checked(params, isParams));
  }

  private paramsOf(method: string): Json[] {
    return this.calls.filter(([name]) => name === method).map(([, params]) => params);
  }
}

export interface TelegramBridgeOptions extends BridgeTiming {
  readonly dir: string;
  readonly project: Project;
  readonly allow: number[];
  readonly owner?: number | null;
}

export interface TelegramRig {
  readonly bridge: TelegramProbe;
  readonly bot: FakeBot;
}

export function telegramBridge({
  dir,
  project,
  allow,
  owner = allow.includes(OWNER_ID) ? OWNER_ID : null,
  ...timing
}: TelegramBridgeOptions): TelegramRig {
  const home = path.join(dir, "home");
  mkdirSync(home, { recursive: true });
  writeBotFile(home, "telegram", { token: "t0k3n", allow, owner });
  const bot = new FakeBot();
  const dependencies = { bot: bot.make, ...timing };
  return { bridge: new TelegramProbe(home, fakeHub(project), dependencies), bot };
}

export function restarted(dir: string, project: Project): TelegramRig {
  const bot = new FakeBot();
  const home = path.join(dir, "home");
  return { bridge: new TelegramProbe(home, fakeHub(project), { bot: bot.make }), bot };
}

export function privateMessage(user: number, text: string): Json {
  return { message: { chat: { id: user, type: "private" }, from: { id: user }, text } };
}

export async function settle(bridge: TelegramProbe): Promise<void> {
  await bridge.drained();
  await bridge.flushAll();
}

export function repoProject(dir: string, brain: FakeBrain): Project {
  return personalApp(dir, brain).project;
}

export interface SentSlip {
  text: string;
  buttons: [label: string, data: string][];
}

export const sentSlips = (bot: FakeBot): SentSlip[] =>
  bot.sent().flatMap((message) => {
    const keyboard = message.reply_markup?.inline_keyboard;
    if (!keyboard) return [];
    const buttons = keyboard
      .flat()
      .map((button): SentSlip["buttons"][number] => [button.text, button.callback_data]);
    return [{ text: message.text, buttons }];
  });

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
    .map((message) => message.text)
    .join("\n");
