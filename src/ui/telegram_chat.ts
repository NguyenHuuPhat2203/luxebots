/**
 * Telegram as a chat window, like VS Code's: a private chat with the bot is a lobby chat
 * (`telegram:<chat>`, a topic of it `telegram:<chat>-<topic>`). What its user types is a turn,
 * a steer of the developer at work or a `/` command; the chat's turns, the features it set off
 * and their gate slips (Approve / Reject buttons) come back, a running turn as a draft the
 * user can stop. The inbox digest and the routines' reports go to every allowed user.
 * What does not depend on Telegram is `ChatBridge`'s.
 *
 * Personal install only. Updates come by long polling (`getUpdates`): no public URL needed.
 * `<home>/telegram.json` = token, on/off, allowed Telegram user ids, reports on/off. The token
 * is set in the web UI (Connections, or `/telegram token` typed in its composer), never typed in
 * Telegram and refused on the VS Code path.
 */
import { randomInt } from "node:crypto";
import { abortable, isAbort, sleep } from "../aio.ts";
import { errorText, isOSError, type Json, pieces } from "../compat.ts";
import type { Image } from "../domain.ts";
import { Bot, html, LIMIT } from "../telegram.ts";
import { ChatBridge, DIGITS, type Hub, type Out } from "./chat_bridge.ts";
import type { TelegramCommand } from "./commands.ts";

export const PREFIX = "telegram:";
export const UPDATES = ["message", "callback_query", "stopped_message_generation"];
const DRAFT_EVERY = 20; // seconds: a draft shows for 30 unless sent again

/** What the bridge needs of the Bot API client (tests pass a fake). */
export interface BotApi {
  call(method: string, wait?: number, params?: Json): Promise<unknown>;
  download(fileId: string): Promise<Uint8Array>;
}

// What is read of the Bot API's updates. Aliases, not interfaces: `handle` takes them as `Json`.
type TUser = { id: number; first_name?: string; last_name?: string; username?: string };
type TMessage = {
  message_id: number;
  chat: { id: number; type: string };
  from?: TUser;
  text?: string;
  caption?: string;
  photo?: { file_id: string }[];
  is_topic_message?: boolean;
  message_thread_id?: number;
};
type TCallback = { id: string; data?: string; from: TUser; message?: TMessage };
type TUpdate = {
  update_id: number;
  message?: TMessage;
  callback_query?: TCallback;
  stopped_message_generation?: { chat: { id: number }; message_thread_id?: number };
};

/** One chat's draft: the preview of a running turn, which shows for 30 seconds. */
interface Draft {
  id: number; // 0 while no turn runs
  text: string | null;
  at: number;
}

/** `telegram:<chat>[-<topic>]` -> (chat id, topic id). */
function where(chat: string): [number, number | null] {
  const rest = chat.slice(PREFIX.length);
  const i = rest.indexOf("-");
  const [cid, topic] = i < 0 ? [rest, ""] : [rest.slice(0, i), rest.slice(i + 1)];
  return [Number(cid), topic ? Number(topic) : null];
}

/** The name Telegram shows for a user: `first last`, else `@username`, else the id. */
function person(u: TUser | undefined): string {
  const full = [u?.first_name, u?.last_name].filter(Boolean).join(" ");
  return full || (u?.username ? `@${u.username}` : String(u?.id ?? ""));
}

export class TelegramChat extends ChatBridge<number> implements TelegramCommand {
  private bot: BotApi | null;

  protected readonly noBot =
    "Telegram: no bot yet. Make one with @BotFather, then paste its token under Connections in the" +
    " web UI (or type /telegram token <it> there)";
  protected readonly hello =
    "luxebots: write what you need, as in the web UI or VS Code. A feature's gates come here" +
    " with Approve / Reject. /repo [n] picks the project, /stop stops a turn, /help lists the" +
    " other commands.";

  private readonly make: (token: string) => BotApi;
  private offset = 0;
  private readonly drafts = new Map<string, Draft>();

  /** `bot` makes the client for a token (tests pass a fake). */
  constructor(root: string, hub: Hub, bot: (token: string) => BotApi = (t) => new Bot(t)) {
    super(root, hub, "telegram");
    this.make = bot;
    this.bot = this.config.token ? bot(this.config.token) : null;
    if (!this.config.link && this.config.name) {
      this.config.link = `https://t.me/${this.config.name}`;
    }
  }

  private api(): BotApi {
    if (this.bot === null) throw new Error("no bot");
    return this.bot;
  }

  private async call<T = unknown>(method: string, wait = 30, params: Json = {}): Promise<T> {
    return (await this.api().call(method, wait, params)) as T;
  }

  protected get connected(): boolean {
    return this.bot !== null;
  }

  // -- in -------------------------------------------------------------------------------

  protected async serve(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      if (!(this.bot && this.config.on)) {
        await sleep(2000, signal);
        continue;
      }
      let updates: TUpdate[];
      try {
        updates = await abortable(
          this.call<TUpdate[]>("getUpdates", 40, {
            offset: this.offset,
            timeout: 10,
            allowed_updates: UPDATES,
          }),
          signal,
        );
        if (this.error.startsWith("poll")) this.error = "";
      } catch (e) {
        if (isAbort(e)) throw e;
        // offline, a bad answer: poll again later
        this.error = `poll: ${errorText(e)}`;
        await sleep(5000, signal);
        continue;
      }
      for (const u of updates) {
        this.offset = u.update_id + 1;
        await this.handle(u);
      }
    }
  }

  /** One update. A failure is recorded in `error` and told to the chat it came from, never stops the bot. */
  async handle(raw: Json): Promise<void> {
    const u = raw as TUpdate;
    try {
      if (u.message) {
        await this.message(u.message);
      } else if (u.callback_query) {
        await this.callback(u.callback_query);
      } else if (u.stopped_message_generation) {
        const s = u.stopped_message_generation;
        let chat = PREFIX + String(s.chat.id);
        if (s.message_thread_id) chat += `-${s.message_thread_id}`;
        if (this.config.allow.includes(s.chat.id)) this.stop(chat);
      }
    } catch (e) {
      // one bad update must not stop the bot
      this.error = `event: ${errorText(e)}`;
      try {
        if (u.message) {
          await this.call("sendMessage", 30, {
            chat_id: u.message.chat.id,
            text: `failed: ${errorText(e)}`,
          });
        }
      } catch {
        // the chat cannot be told either
      }
    }
  }

  private async message(m: TMessage): Promise<void> {
    if (m.chat.type !== "private") return;
    let chat = PREFIX + String(m.chat.id);
    if (m.is_topic_message && m.message_thread_id) chat += `-${m.message_thread_id}`;
    await this.receive({
      user: m.from?.id as number,
      who: person(m.from),
      chat,
      text: m.text || m.caption || "",
      images: async (): Promise<Image[]> => {
        if (!m.photo?.length) return [];
        const raw = await this.api().download(m.photo[m.photo.length - 1].file_id);
        return [{ media_type: "image/jpeg", data: Buffer.from(raw).toString("base64") }];
      },
      reply: async (text) => {
        await this.call("sendMessage", 30, { chat_id: m.chat.id, text });
      },
    });
  }

  private async callback(cb: TCallback): Promise<void> {
    const data = cb.data || "";
    const msg: Partial<TMessage> = cb.message || {};
    await this.call("answerCallbackQuery", 30, { callback_query_id: cb.id });
    if (!this.config.allow.includes(cb.from.id)) return;
    const slip = this.takeSlip(data.slice(1));
    if (msg.chat) {
      // the buttons go: one answer per slip
      try {
        await this.call("editMessageReplyMarkup", 30, {
          chat_id: msg.chat.id,
          message_id: msg.message_id,
          reply_markup: { inline_keyboard: [] },
        });
      } catch (e) {
        if (!isOSError(e)) throw e;
      }
    }
    if (slip === undefined) {
      if (msg.chat) {
        await this.call("sendMessage", 30, {
          chat_id: msg.chat.id,
          text:
            "This slip is from before a restart: /approve <feature> or" +
            " /reject <feature> <what to change>.",
        });
      }
      return;
    }
    const [p, chat, ask] = slip;
    if (data.slice(0, 1) === "a") {
      await this.decide(p, chat, ask, true, "");
      return;
    }
    this.expectReason(chat, p, ask);
    const [cid, topic] = where(chat);
    const what = `What should change in the ${ask.gate} of feature ${ask.feature_id}?`;
    await this.call("sendMessage", 30, {
      chat_id: cid,
      text: what,
      reply_markup: { force_reply: true },
      ...(topic ? { message_thread_id: topic } : {}),
    });
  }

  // -- out ------------------------------------------------------------------------------

  protected split(text: string): string[] {
    return pieces(text, LIMIT);
  }

  protected async writing(chat: string, out: Out, tail: string, running: boolean): Promise<void> {
    let draft = this.drafts.get(chat);
    if (draft === undefined) {
      draft = { id: 0, text: null, at: 0 };
      this.drafts.set(chat, draft);
    }
    if (running && !draft.id) draft.id = randomInt(1, 2 ** 31);
    else if (!running) draft.id = 0;
    if (running && out.slips.length === 0) {
      const now = performance.now() / 1000;
      if (tail !== draft.text || now - draft.at > DRAFT_EVERY) {
        const [cid, topic] = where(chat);
        try {
          // a preview: the message itself comes later
          await this.call("sendMessageDraft", 30, {
            chat_id: cid,
            draft_id: draft.id,
            text: html(tail),
            parse_mode: "HTML",
            can_stop: true,
            ...(topic ? { message_thread_id: topic } : {}),
          });
        } catch (e) {
          if (!isOSError(e)) throw e;
        }
        draft.text = tail;
        draft.at = now;
      }
    } else {
      draft.text = null;
    }
  }

  protected async sendSlip(chat: string, parts: string[], key: string): Promise<void> {
    const buttons = [
      [
        { text: "Approve", callback_data: `a${key}` },
        { text: "Reject", callback_data: `r${key}` },
      ],
    ];
    const last = parts.pop() as string;
    for (const part of parts) await this.sendText(chat, part);
    await this.send(chat, last, { inline_keyboard: buttons });
  }

  protected sendText(chat: string, text: string): Promise<void> {
    return this.send(chat, text);
  }

  private async send(chat: string, text: string, markup?: Json): Promise<void> {
    const [cid, topic] = where(chat);
    const params: Json = { chat_id: cid, link_preview_options: { is_disabled: true } };
    if (topic) params.message_thread_id = topic;
    if (markup) params.reply_markup = markup;
    try {
      await this.call("sendMessage", 30, { text: html(text), parse_mode: "HTML", ...params });
    } catch (e) {
      if (!isOSError(e) || !errorText(e).includes("parse entities")) throw e;
      await this.call("sendMessage", 30, { text, ...params }); // as typed, unformatted
    }
  }

  /** A user's private chat has the user's id. */
  protected reportChat(user: number): string {
    return `${PREFIX}${user}`;
  }

  // -- /telegram ------------------------------------------------------------------------

  protected parseUser(text: string): number | null {
    return DIGITS.test(text) ? Number(text) : null;
  }

  protected async connect(token: string): Promise<{ name: string; link: string }> {
    const bot = this.make(token);
    const me = (await bot.call("getMe")) as { username: string };
    this.bot = bot;
    this.offset = 0;
    return { name: me.username, link: `https://t.me/${me.username}` };
  }

  protected drop(): void {
    this.bot = null;
    this.offset = 0;
  }
}
