import type { Project } from "../../src/server/project.ts";
import type { Json } from "../../src/std/values.ts";
import * as discord from "./discord_kit.ts";
import * as slack from "./slack_kit.ts";
import * as telegram from "./telegram_kit.ts";

export interface Outcome {
  told: string | null;
  stripped: boolean;
}

export interface Slip {
  text: string;
  buttons: { label: string; style: unknown; id: string }[];
}

export type Who = "owner" | "member";

export interface ChatWindow {
  readonly app: "slack" | "discord" | "telegram";
  readonly chat: string;
  readonly owner: string;
  readonly toolStyles: unknown[];
  start(): void;
  settle(): Promise<void>;
  say(text: string, who?: Who): Promise<void>;
  command(text: string, who?: Who): Promise<void>;
  slips(): Slip[];
  press(id: string, who?: Who): Promise<Outcome>;
  reject(id: string, reason: string, who?: Who): Promise<Outcome>;
  said(): string;
  turn(who: Who): { signal: AbortSignal } | null | undefined;
  calls(): number;
  recipients(): string[];
}

export interface WindowOptions {
  member?: boolean;
  ownerless?: boolean;
}

export type OpenChatWindow = (dir: string, project: Project, options?: WindowOptions) => ChatWindow;

const PRIVATE_REPLY: number = 4;
const MESSAGE_UPDATE: number = 7;

const isStripped = (body: Json): boolean =>
  Array.isArray(body.components) && body.components.length === 0;
const addedSince = <T>(all: T[], before: number): T[] => all.slice(before);

function slackWindow(dir: string, project: Project, options: WindowOptions = {}): ChatWindow {
  const { OWNER_ID: ownerId, MEMBER, MEMBER_DM, CHANNEL } = slack;
  const { bridge: slackBridge, web: slackWeb } = slack.slackBridge({
    dir,
    project,
    allow: options.member ? [ownerId, MEMBER] : [ownerId],
    owner: options.ownerless ? null : ownerId,
  });
  slackWeb.dmOf[ownerId] = CHANNEL;
  slackWeb.dmOf[MEMBER] = MEMBER_DM;
  const user = (who: Who): string => (who === "owner" ? ownerId : MEMBER);
  const channel = (who: Who): string => (who === "owner" ? CHANNEL : MEMBER_DM);
  const outcome = async (act: () => Promise<unknown>): Promise<Outcome> => {
    const ephemeralsBefore = slackWeb.ephemerals().length;
    const updatesBefore = slackWeb.updates().length;
    await act();
    const told = addedSince(slackWeb.ephemerals(), ephemeralsBefore).at(-1)?.text ?? null;
    const stripped = addedSince(slackWeb.updates(), updatesBefore).some(
      (update) => update.blocks?.length === 1,
    );
    return { told, stripped };
  };
  const luxCommand = (text: string, who: Who): Json => ({
    command: "/lux",
    text,
    channel_id: channel(who),
    user_id: user(who),
    trigger_id: "trig",
  });
  return {
    app: "slack",
    chat: slack.CHAT,
    owner: ownerId,
    toolStyles: ["primary", undefined, "danger"],
    start: (): void => slackBridge.startPumps(),
    settle: (): Promise<void> => slack.settle(slackBridge),
    say: async (text: string, who: Who = "owner"): Promise<void> => {
      await slack.feed(
        slackBridge,
        "events_api",
        slack.directMessage(user(who), text, { channel: channel(who) }),
      );
    },
    command: async (text: string, who: Who = "owner"): Promise<void> => {
      await slack.feed(slackBridge, "slash_commands", luxCommand(text, who));
    },
    slips: (): Slip[] => slack.slipsOf(slackWeb),
    press: (id: string, who: Who = "owner"): Promise<Outcome> =>
      outcome(() =>
        slack.feed(slackBridge, "interactive", slack.buttonClick(id, { user: { id: user(who) } })),
      ),
    reject: async (id: string, reason: string, who: Who = "owner"): Promise<Outcome> => {
      await slack.feed(
        slackBridge,
        "interactive",
        slack.buttonClick(id, { user: { id: user(who) } }),
      );
      return outcome(() =>
        slack.feed(slackBridge, "interactive", slack.submit(id.slice(1), reason, user(who))),
      );
    },
    said: (): string => slackWeb.said(),
    turn: (who: Who): ReturnType<ChatWindow["turn"]> =>
      slackBridge.outboxIfAny(`slack:${channel(who)}`)?.turn,
    calls: (): number => slackWeb.calls.length,
    recipients: (): string[] => slackWeb.callsTo("conversations.open").map((c) => String(c.users)),
  };
}

function discordWindow(dir: string, project: Project, options: WindowOptions = {}): ChatWindow {
  const { OWNER_SNOWFLAKE_BEYOND_SAFE_INTEGER: ownerId, MEMBER, CHANNEL } = discord;
  const { bridge: discordBridge, rest: discordRest } = discord.discordBridge({
    dir,
    project,
    allow: options.member ? [ownerId, MEMBER] : [ownerId],
    owner: options.ownerless ? null : ownerId,
  });
  const user = (who: Who): string => (who === "owner" ? ownerId : MEMBER);
  const channel = (who: Who): string => (who === "owner" ? CHANNEL : "dm-m");
  const click = (who: Who, type: number, data: Json): Json => ({
    id: "i1",
    token: "tok",
    type,
    channel_id: channel(who),
    user: { id: user(who) },
    message: { id: "7", content: "slip" },
    data,
  });
  const outcome = async (act: () => Promise<unknown>): Promise<Outcome> => {
    const answersBefore = discordRest.answers().length;
    const callsBefore = discordRest.calls.length;
    await act();
    const answers = addedSince(discordRest.answers(), answersBefore);
    const patched = addedSince(discordRest.calls, callsBefore).some(
      ([method, path, body]) =>
        method === "PATCH" && path.includes("/messages/7") && isStripped(body),
    );
    const told = answers.find((answer) => answer.type === PRIVATE_REPLY)?.data?.content ?? null;
    const updated = answers.some((answer) => answer.type === MESSAGE_UPDATE);
    return { told, stripped: patched || updated };
  };
  return {
    app: "discord",
    chat: discord.CHAT,
    owner: ownerId,
    toolStyles: [3, 2, 4],
    start: (): void => discordBridge.startPumps(),
    settle: (): Promise<void> => discord.settle(discordBridge),
    say: async (text: string, who: Who = "owner"): Promise<void> => {
      await discordBridge.event(
        "MESSAGE_CREATE",
        discord.directMessage(user(who), text, { channel_id: channel(who) }),
      );
    },
    command: async (text: string, who: Who = "owner"): Promise<void> => {
      await discordBridge.event(
        "MESSAGE_CREATE",
        discord.directMessage(user(who), `/${text}`, { channel_id: channel(who) }),
      );
    },
    slips: (): Slip[] => discord.slipsOf(discordRest),
    press: (id: string, who: Who = "owner"): Promise<Outcome> =>
      outcome(() => discordBridge.interact(click(who, 3, { custom_id: id }))),
    reject: async (id: string, reason: string, who: Who = "owner"): Promise<Outcome> => {
      await discordBridge.interact(click(who, 3, { custom_id: id }));
      const data = {
        custom_id: `why${id.slice(1)}`,
        components: [{ components: [{ value: reason }] }],
      };
      return outcome(() => discordBridge.interact(click(who, 5, data)));
    },
    said: (): string => discord.sentText(discordRest),
    turn: (who: Who): ReturnType<ChatWindow["turn"]> =>
      discordBridge.outboxIfAny(`discord:${channel(who)}`)?.turn,
    calls: (): number => discordRest.calls.length,
    recipients: (): string[] =>
      discordRest.callsTo("POST", "/users/@me/channels").map((c) => String(c.recipient_id)),
  };
}

function telegramWindow(dir: string, project: Project, options: WindowOptions = {}): ChatWindow {
  const { OWNER_ID: ownerId, MEMBER } = telegram;
  const { bridge: telegramBridge, bot } = telegram.telegramBridge({
    dir,
    project,
    allow: options.member ? [ownerId, MEMBER] : [ownerId],
    owner: options.ownerless ? null : ownerId,
  });
  const user = (who: Who): number => (who === "owner" ? ownerId : MEMBER);
  const outcome = async (act: () => Promise<unknown>): Promise<Outcome> => {
    const callsBefore = bot.calls.length;
    await act();
    const fresh = addedSince(bot.calls, callsBefore);
    const answered = fresh.find(
      ([method, params]) => method === "answerCallbackQuery" && params.text,
    )?.[1].text;
    const toldByButton = answered === undefined ? null : String(answered);
    const sent = fresh
      .filter(([method]) => method === "sendMessage")
      .map(([, params]) => String(params.text));
    const sentTogether = sent.length ? sent.join("\n") : null;
    return {
      told: toldByButton ?? sentTogether,
      stripped: fresh.some(([method]) => method === "editMessageReplyMarkup"),
    };
  };
  const say = async (text: string, who: Who): Promise<void> => {
    await telegramBridge.handle(telegram.privateMessage(user(who), text));
  };
  const press = (id: string, who: Who): Promise<Outcome> =>
    outcome(() =>
      telegramBridge.handle({
        callback_query: {
          id: "q",
          from: { id: user(who) },
          data: id,
          message: { chat: { id: user(who) }, message_id: 7 },
        },
      }),
    );
  return {
    app: "telegram",
    chat: telegram.CHAT,
    owner: String(ownerId),
    toolStyles: [undefined, undefined, undefined],
    start: (): void => telegramBridge.startPumps(),
    settle: (): Promise<void> => telegram.settle(telegramBridge),
    say: (text: string, who: Who = "owner"): Promise<void> => say(text, who),
    command: (text: string, who: Who = "owner"): Promise<void> => say(`/${text}`, who),
    slips: (): Slip[] =>
      telegram.sentSlips(bot).map((s) => ({
        text: s.text,
        buttons: s.buttons.map(([label, id]) => ({ label, style: undefined, id })),
      })),
    press: (id: string, who: Who = "owner"): Promise<Outcome> => press(id, who),
    reject: async (id: string, reason: string, who: Who = "owner"): Promise<Outcome> => {
      await press(id, who);
      return outcome(() => say(reason, who));
    },
    said: (): string => telegram.sentText(bot),
    turn: (who: Who): ReturnType<ChatWindow["turn"]> =>
      telegramBridge.outboxIfAny(`telegram:${user(who)}`)?.turn,
    calls: (): number => bot.calls.length,
    recipients: (): string[] => [...new Set(bot.sent().map((m) => String(m.chat_id)))],
  };
}

export const CHATS: Record<string, string> = {
  slack: slack.CHAT,
  discord: discord.CHAT,
  telegram: telegram.CHAT,
};

export const WINDOWS: [string, OpenChatWindow][] = [
  ["slack", slackWindow],
  ["discord", discordWindow],
  ["telegram", telegramWindow],
];
