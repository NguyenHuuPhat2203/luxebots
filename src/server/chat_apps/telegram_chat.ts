/**
 * Telegram as a chat window, like VS Code's: a private chat with the bot is a lobby chat
 * (`telegram:<chat>`, a topic of it `telegram:<chat>-<topic>`). What its user types is a turn,
 * a steer of the developer at work or a `/` command; the chat's turns, the features it set off
 * and their gate slips (Approve / Reject buttons) come back, a running turn as a draft the
 * user can stop. The inbox digest and the routines' reports go to the owner's chat only.
 * What does not depend on Telegram is `ChatBridge`'s.
 *
 * Personal install only. Updates come by long polling (`getUpdates`): no public URL needed.
 * `<home>/telegram.json` = token, on/off, allowed Telegram user ids, reports on/off. The token
 * is set in the web UI (Connections, or `/telegram token` typed in its composer), never typed in
 * Telegram and refused on the VS Code path.
 */
import { randomInt } from "node:crypto";
import type { Attachment } from "../../core/domain.ts";
import { Secrets } from "../../core/secrets.ts";
import { LIMIT, markdownToTelegramHtml, TelegramBot } from "../../integrations/telegram.ts";
import { isAbort, sleep, untilAborted } from "../../std/aio.ts";
import { errorText, isOSError, type Json } from "../../std/compat.ts";
import { MAX_IMAGE_BYTES } from "../images.ts";
import { rejectWhat } from "../lines.ts";
import { decide } from "../slips.ts";
import {
  ChatBridge,
  OWNER_ANSWERS,
  RESTART,
  type SlipButton,
  STALE_NOTICE,
  verbOfButton,
} from "./chat_bridge.ts";
import { ASCII_DIGITS } from "./chat_commands.ts";
import type { Hub } from "./hub.ts";

const UPDATES = ["message", "callback_query", "stopped_message_generation"];
const DRAFT_EVERY = 20; // seconds: a draft shows for 30 unless sent again
/** Seconds a call may take: the long poll's own wait is set where it is made. */
const CALL_WAIT = 30;

/** What a test replaces: `bot` makes the client for a token, `clock` is in milliseconds (the draft's rate), `secrets` is where the token is kept (default: the store of the home the bridge is built over). */
interface Parts {
  bot?: (token: string) => BotApi;
  clock?: () => number;
  secrets?: Secrets;
}

/** What the bridge needs of the Bot API client (tests pass a fake). */
export interface BotApi {
  call(method: string, wait?: number, params?: Json): Promise<unknown>;
  download(fileId: string, limit?: number): Promise<Uint8Array>;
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

/** The name Telegram shows for a user: `first last`, else `@username`, else the id. */
function displayName(u: TUser | undefined): string {
  const full = [u?.first_name, u?.last_name].filter(Boolean).join(" ");
  return full || (u?.username ? `@${u.username}` : String(u?.id ?? ""));
}

export class TelegramChat extends ChatBridge<number> {
  private bot: BotApi | null;

  protected readonly noBot =
    "Telegram: no bot yet. Make one with @BotFather, then paste its token under Connections in the" +
    " web UI (or type /telegram token <it> there)";
  protected readonly hello =
    "luxebots: write what you need, as in the web UI or VS Code. What I change waits for the" +
    " owner of this bot to approve it. /stop stops a turn; the owner's /help lists the other" +
    " commands.";

  private readonly make: (token: string) => BotApi;
  private readonly clock: () => number;
  private offset = 0;
  private readonly drafts = new Map<string, Draft>();

  constructor(root: string, hub: Hub, parts: Parts = {}) {
    super(root, hub, "telegram", parts.secrets ?? Secrets.in(root), ["telegram.token"]);
    this.make = parts.bot ?? ((t) => new TelegramBot(t));
    this.clock = parts.clock ?? (() => performance.now());
    const token = this.start();
    this.bot = token ? this.make(token) : null;
    if (!this.file.link && this.file.name) {
      this.file.relink(`https://t.me/${this.file.name}`);
    }
  }

  private api(): BotApi {
    if (this.bot === null) throw new Error("no bot");
    return this.bot;
  }

  private async call<T = unknown>(method: string, wait = CALL_WAIT, params: Json = {}): Promise<T> {
    return (await this.api().call(method, wait, params)) as T;
  }

  protected get connected(): boolean {
    return this.bot !== null;
  }

  // -- in -------------------------------------------------------------------------------

  protected async serve(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      if (!(this.bot && this.file.on)) {
        await sleep(2000, signal);
        continue;
      }
      let updates: TUpdate[];
      try {
        updates = await untilAborted(
          this.call<TUpdate[]>("getUpdates", 40, {
            offset: this.offset,
            timeout: 10,
            allowed_updates: UPDATES,
          }),
          signal,
        );
        this.clear("poll");
      } catch (e) {
        if (isAbort(e)) throw e;
        // offline, a bad answer: poll again later
        this.fail("poll", errorText(e));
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
        const chat = this.chatOf(s.chat.id, s.message_thread_id);
        if (this.allowed(s.chat.id)) this.stop(chat);
      }
    } catch (e) {
      // one bad update must not stop the bot
      const m = u.message;
      await this.failed(e, async () => {
        if (m)
          await this.call("sendMessage", CALL_WAIT, {
            chat_id: m.chat.id,
            text: `failed: ${errorText(e)}`,
          });
      });
    }
  }

  private async message(m: TMessage): Promise<void> {
    if (m.chat.type !== "private" || m.from === undefined) return; // a private chat always has a sender
    const chat = this.chatOf(m.chat.id, m.is_topic_message ? m.message_thread_id : undefined);
    await this.receive({
      user: m.from.id,
      who: displayName(m.from),
      chat,
      text: m.text || m.caption || "",
      images: async (): Promise<Attachment[]> => {
        if (!m.photo?.length) return [];
        const raw = await this.api().download(m.photo[m.photo.length - 1].file_id, MAX_IMAGE_BYTES);
        return [{ mediaType: "image/jpeg", data: Buffer.from(raw).toString("base64") }];
      },
      reply: async (text) => {
        await this.call("sendMessage", CALL_WAIT, { chat_id: m.chat.id, text });
      },
    });
  }

  private async callback(cb: TCallback): Promise<void> {
    const data = cb.data || "";
    const msg: Partial<TMessage> = cb.message || {};
    const verb = verbOfButton(data);
    const allowed = this.allowed(cb.from.id);
    // an allowed user who is not the owner is told so, in the callback's own answer; the slip stays
    const refused = allowed && verb !== null && !this.owns(cb.from.id);
    await this.call("answerCallbackQuery", CALL_WAIT, {
      callback_query_id: cb.id,
      ...(refused ? { text: OWNER_ANSWERS } : {}),
    });
    if (!allowed || verb === null || refused) return; // no button of ours: the slip is not used up
    const key = data.slice(1);
    const verdict = this.book.press(key);
    const slip = this.book.take(key);
    if (msg.chat) {
      // the buttons go: one answer per slip
      try {
        await this.call("editMessageReplyMarkup", CALL_WAIT, {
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
        await this.call("sendMessage", CALL_WAIT, {
          chat_id: msg.chat.id,
          text: verdict === "answered" ? STALE_NOTICE : RESTART,
        });
      }
      return;
    }
    const [p, chat, ask] = slip;
    if (verb !== "reject") {
      await decide(p, chat, ask, verb);
      return;
    }
    this.expectReason(chat, p, ask);
    const [cid, topic] = this.where(chat);
    const what = `What should change in ${rejectWhat(ask)}?`;
    await this.call("sendMessage", CALL_WAIT, {
      chat_id: cid,
      text: what,
      reply_markup: { force_reply: true },
      ...(topic ? { message_thread_id: topic } : {}),
    });
  }

  // -- out ------------------------------------------------------------------------------

  protected readonly limit = LIMIT;

  protected async writing(
    chat: string,
    slipNext: boolean,
    tail: string,
    running: boolean,
  ): Promise<void> {
    let draft = this.drafts.get(chat);
    if (draft === undefined) {
      draft = { id: 0, text: null, at: 0 };
      this.drafts.set(chat, draft);
    }
    if (running && !draft.id) draft.id = randomInt(1, 2 ** 31);
    else if (!running) draft.id = 0;
    if (running && !slipNext) {
      const now = this.clock() / 1000;
      if (tail !== draft.text || now - draft.at > DRAFT_EVERY) {
        const [cid, topic] = this.where(chat);
        try {
          // a preview: the message itself comes later
          await this.call("sendMessageDraft", CALL_WAIT, {
            chat_id: cid,
            draft_id: draft.id,
            text: markdownToTelegramHtml(tail),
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

  protected async sendSlip(
    chat: string,
    parts: string[],
    _key: string,
    choices: SlipButton[],
  ): Promise<void> {
    const buttons = choices.map((c) => ({ text: c.label, callback_data: c.id }));
    // two answers share a row; three (a tool call's) have long names, one row each
    const rows = buttons.length > 2 ? buttons.map((b) => [b]) : [buttons];
    const last = parts.pop() as string;
    for (const part of parts) await this.sendText(chat, part);
    await this.send(chat, last, { inline_keyboard: rows });
  }

  protected sendText(chat: string, text: string): Promise<void> {
    return this.send(chat, text);
  }

  private async send(chat: string, text: string, markup?: Json): Promise<void> {
    const [cid, topic] = this.where(chat);
    const params: Json = { chat_id: cid, link_preview_options: { is_disabled: true } };
    if (topic) params.message_thread_id = topic;
    if (markup) params.reply_markup = markup;
    try {
      await this.call("sendMessage", CALL_WAIT, {
        text: markdownToTelegramHtml(text),
        parse_mode: "HTML",
        ...params,
      });
    } catch (e) {
      if (!isOSError(e) || !errorText(e).includes("parse entities")) throw e;
      await this.call("sendMessage", CALL_WAIT, { text, ...params }); // as typed, unformatted
    }
  }

  /** `telegram:<chat>[-<topic>]`. */
  private chatOf(id: number, topic: number | null = null): string {
    return topic ? `${this.prefix}${id}-${topic}` : `${this.prefix}${id}`;
  }

  /** `telegram:<chat>[-<topic>]` -> (chat id, topic id). */
  private where(chat: string): [number, number | null] {
    const rest = chat.slice(this.prefix.length);
    const i = rest.indexOf("-");
    const [cid, topic] = i < 0 ? [rest, ""] : [rest.slice(0, i), rest.slice(i + 1)];
    return [Number(cid), topic ? Number(topic) : null];
  }

  /** A user's private chat has the user's id. */
  protected reportChat(user: number): string {
    return this.chatOf(user);
  }

  // -- /telegram ------------------------------------------------------------------------

  protected parseUser(text: string): number | null {
    return ASCII_DIGITS.test(text) ? Number(text) : null;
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
