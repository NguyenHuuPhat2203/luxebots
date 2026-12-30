/**
 * The three chat windows (Slack, Discord, Telegram) behind one small interface, for the tests of
 * what they share through `ChatBridge`: slips, members, reports. What one window says and does
 * differently is read from `Outcome`, not asserted by the shared test.
 */

import type { Project } from "../../src/server/project.ts";
import * as discord from "./discord_kit.ts";
import * as slack from "./slack_kit.ts";
import * as telegram from "./telegram_kit.ts";

/** What one press (or one reject reason) did for the user: a private text, and whether the buttons went. */
export interface Outcome {
  told: string | null;
  stripped: boolean;
}

export interface Slip {
  text: string;
  buttons: { label: string; style: unknown; id: string }[];
}

export type Who = "owner" | "member";

export interface Win {
  readonly app: "slack" | "discord" | "telegram";
  /** the chat an owner's DM is: where the project's slips and turns are */
  readonly chat: string;
  /** the owner's id in this window, as a string */
  readonly owner: string;
  /** the styles a tool slip's three buttons have (a window with none has `undefined`) */
  readonly toolStyles: unknown[];
  start(): void;
  settle(): Promise<void>;
  /** a message typed in the DM of `who` */
  say(text: string, who?: Who): Promise<void>;
  /** a command typed in the DM of `who` (a slash in Slack's way) */
  cmd(text: string, who?: Who): Promise<void>;
  slips(): Slip[];
  press(id: string, who?: Who): Promise<Outcome>;
  /** the Reject button and then the reason, typed in this window's way */
  reject(id: string, reason: string, who?: Who): Promise<Outcome>;
  /** the text of every message sent, in order */
  said(): string;
  /** the running turn of the DM of `who` */
  turn(who: Who): { signal: AbortSignal } | null | undefined;
  /** how many calls reached the app's API at all */
  calls(): number;
  /** the user ids a report was addressed to, as strings */
  recipients(): string[];
}

export interface Options {
  /** the owner and a member are allowed (default: the owner alone) */
  member?: boolean;
  /** nobody is the owner */
  ownerless?: boolean;
}

export type Open = (dir: string, p: Project, options?: Options) => Win;

const addedSince = <T>(all: T[], before: number): T[] => all.slice(before);

function slackWin(dir: string, p: Project, o: Options = {}): Win {
  const { ME, MEMBER, MEMBER_DM, CHANNEL } = slack;
  const [dc, rest] = slack.bridge(dir, p, o.member ? [ME, MEMBER] : [ME], {
    owner: o.ownerless ? null : ME,
  });
  rest.dmOf[ME] = CHANNEL;
  rest.dmOf[MEMBER] = MEMBER_DM;
  const user = (who: Who) => (who === "owner" ? ME : MEMBER);
  const channel = (who: Who) => (who === "owner" ? CHANNEL : MEMBER_DM);
  const outcome = async (act: () => Promise<unknown>): Promise<Outcome> => {
    const [e, u] = [rest.ephemerals().length, rest.updates().length];
    await act();
    const told = addedSince(rest.ephemerals(), e).at(-1)?.text ?? null;
    const stripped = addedSince(rest.updates(), u).some((m) => m.blocks?.length === 1);
    return { told, stripped };
  };
  const lux = (text: string, who: Who) => ({
    command: "/lux",
    text,
    channel_id: channel(who),
    user_id: user(who),
    trigger_id: "trig",
  });
  return {
    app: "slack",
    chat: slack.CHAT,
    owner: ME,
    toolStyles: ["primary", undefined, "danger"],
    start: () => dc.startPumps(),
    settle: () => slack.settle(dc),
    say: async (text, who = "owner") => {
      await slack.feed(dc, "events_api", slack.dm(user(who), text, { channel: channel(who) }));
    },
    cmd: async (text, who = "owner") => {
      await slack.feed(dc, "slash_commands", lux(text, who));
    },
    slips: () => slack.slipsOf(rest),
    press: (id, who = "owner") =>
      outcome(() => slack.feed(dc, "interactive", slack.press(id, { user: { id: user(who) } }))),
    reject: async (id, reason, who = "owner") => {
      await slack.feed(dc, "interactive", slack.press(id, { user: { id: user(who) } }));
      return outcome(() =>
        slack.feed(dc, "interactive", slack.submit(id.slice(1), reason, user(who))),
      );
    },
    said: () => rest.said(),
    turn: (who) => dc.peek(`slack:${channel(who)}`)?.turn,
    calls: () => rest.calls.length,
    recipients: () => rest.to("conversations.open").map((c) => String(c.users)),
  };
}

function discordWin(dir: string, p: Project, o: Options = {}): Win {
  const { ME, MEMBER, CHANNEL } = discord;
  const [dc, rest] = discord.bridge(
    dir,
    p,
    o.member ? [ME, MEMBER] : [ME],
    undefined,
    o.ownerless ? null : ME,
  );
  const user = (who: Who) => (who === "owner" ? ME : MEMBER);
  const channel = (who: Who) => (who === "owner" ? CHANNEL : "dm-m");
  const click = (who: Who, type: number, data: discord.Json) => ({
    id: "i1",
    token: "tok",
    type,
    channel_id: channel(who),
    user: { id: user(who) },
    message: { id: "7", content: "slip" },
    data,
  });
  const outcome = async (act: () => Promise<unknown>): Promise<Outcome> => {
    const [a, c] = [rest.answers().length, rest.calls.length];
    await act();
    const answers = addedSince(rest.answers(), a);
    const patched = addedSince(rest.calls, c).some(
      ([m, path, body]) =>
        m === "PATCH" && path.includes("/messages/7") && body.components?.length === 0,
    );
    const told = answers.find((x) => x.type === 4)?.data.content ?? null;
    return { told, stripped: patched || answers.some((x) => x.type === 7) };
  };
  return {
    app: "discord",
    chat: discord.CHAT,
    owner: ME,
    toolStyles: [3, 2, 4],
    start: () => dc.startPumps(),
    settle: () => discord.settle(dc),
    say: async (text, who = "owner") => {
      await dc.event("MESSAGE_CREATE", discord.dm(user(who), text, { channel_id: channel(who) }));
    },
    cmd: async (text, who = "owner") => {
      await dc.event(
        "MESSAGE_CREATE",
        discord.dm(user(who), `/${text}`, { channel_id: channel(who) }),
      );
    },
    slips: () => discord.slipsOf(rest),
    press: (id, who = "owner") => outcome(() => dc.interact(click(who, 3, { custom_id: id }))),
    reject: async (id, reason, who = "owner") => {
      await dc.interact(click(who, 3, { custom_id: id }));
      const data = {
        custom_id: `why${id.slice(1)}`,
        components: [{ components: [{ value: reason }] }],
      };
      return outcome(() => dc.interact(click(who, 5, data)));
    },
    said: () => discord.text(rest),
    turn: (who) => dc.peek(`discord:${channel(who)}`)?.turn,
    calls: () => rest.calls.length,
    recipients: () => rest.to("POST", "/users/@me/channels").map((c) => String(c.recipient_id)),
  };
}

function telegramWin(dir: string, p: Project, o: Options = {}): Win {
  const { ME, MEMBER } = telegram;
  const [tg, bot] = telegram.bridge(
    dir,
    p,
    o.member ? [ME, MEMBER] : [ME],
    o.ownerless ? null : ME,
  );
  const user = (who: Who) => (who === "owner" ? ME : MEMBER);
  const outcome = async (act: () => Promise<unknown>): Promise<Outcome> => {
    const n = bot.calls.length;
    await act();
    const fresh = addedSince(bot.calls, n);
    const answered = fresh.find(([m, params]) => m === "answerCallbackQuery" && params.text)?.[1]
      .text;
    const sent = fresh
      .filter(([m]) => m === "sendMessage")
      .map(([, params]) => String(params.text));
    return {
      told: answered ?? (sent.length ? sent.join("\n") : null),
      stripped: fresh.some(([m]) => m === "editMessageReplyMarkup"),
    };
  };
  const say = async (text: string, who: Who) => {
    await tg.handle(telegram.msg(user(who), text));
  };
  const press = (id: string, who: Who): Promise<Outcome> =>
    outcome(() =>
      tg.handle({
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
    owner: String(ME),
    toolStyles: [undefined, undefined, undefined],
    start: () => tg.startPumps(),
    settle: () => telegram.settle(tg),
    say: (text, who = "owner") => say(text, who),
    cmd: (text, who = "owner") => say(`/${text}`, who),
    slips: () =>
      telegram.slips(bot).map((s) => ({
        text: s.text,
        buttons: s.buttons.map(([label, id]) => ({ label, style: undefined, id })),
      })),
    press: (id, who = "owner") => press(id, who),
    reject: async (id, reason, who = "owner") => {
      await press(id, who);
      return outcome(() => say(reason, who));
    },
    said: () => telegram.told(bot),
    turn: (who) => tg.peek(`telegram:${user(who)}`)?.turn,
    calls: () => bot.calls.length,
    recipients: () => [...new Set(bot.sent().map((m) => String(m.chat_id)))],
  };
}

/** The chat of an owner's DM in each window, for a test that needs it before a window is open. */
export const CHATS: Record<string, string> = {
  slack: slack.CHAT,
  discord: discord.CHAT,
  telegram: telegram.CHAT,
};

/** The windows, as `[name, open]`. */
export const WINDOWS: [string, Open][] = [
  ["slack", slackWin],
  ["discord", discordWin],
  ["telegram", telegramWin],
];
