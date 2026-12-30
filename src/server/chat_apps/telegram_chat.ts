import { randomInt } from "node:crypto";
import type { Attachment } from "../../core/domain.ts";
import { Secrets } from "../../core/secrets.ts";
import type { SlipMessage } from "../../core/wire.ts";
import { MESSAGE_CHARS, markdownToTelegramHtml, TelegramBot } from "../../integrations/telegram.ts";
import { isAbort, sleep, untilAborted } from "../../std/aio.ts";
import { errorText, isSystemFailure } from "../../std/errors.ts";
import type { Json } from "../../std/values.ts";
import { MAX_IMAGE_BYTES } from "../images.ts";
import { rejectWhat, type Verb } from "../lines.ts";
import type { Project } from "../project.ts";
import { decide } from "../slips.ts";
import type { PressRight } from "./bot_access.ts";
import {
  type BridgeTiming,
  ChatBridge,
  OWNER_ANSWERS,
  restartNotice,
  type SlipButton,
  staleNotice,
  verbOfButton,
} from "./chat_bridge.ts";
import { ASCII_DIGITS } from "./chat_commands.ts";
import type { Hub } from "./hub.ts";
import type { TailPreview } from "./outbox.ts";
import type { HeldSlip, Verdict } from "./slip_book.ts";

const UPDATE_KINDS = ["message", "callback_query", "stopped_message_generation"];
const DRAFT_REFRESH_MS = 20_000;
const CALL_TIMEOUT_S = 30;
const POLL_CALL_TIMEOUT_S = 40;
const POLL_HOLD_S = 10;
const POLL_RETRY_MS = 5000;
const DRAFT_ID_LIMIT = 2 ** 31;
const MAX_CHOICES_IN_A_ROW = 2;

interface TelegramChatDependencies extends BridgeTiming {
  bot?: (token: string) => BotApi;
  clock?: () => number;
  secrets?: Secrets;
  pollRetryMs?: number;
}

export interface BotApi {
  call(method: string, params?: Json, options?: { timeoutS?: number }): Promise<unknown>;
  download(fileId: string, options?: { limit?: number }): Promise<Uint8Array>;
}

type TelegramUser = { id: number; first_name?: string; last_name?: string; username?: string };
type TelegramMessage = {
  message_id: number;
  chat: { id: number; type: string };
  from?: TelegramUser;
  text?: string;
  caption?: string;
  photo?: { file_id: string }[];
  is_topic_message?: boolean;
  message_thread_id?: number;
};
type TelegramCallback = {
  id: string;
  data?: string;
  from: TelegramUser;
  message?: TelegramMessage;
};
type TelegramUpdate = {
  update_id: number;
  message?: TelegramMessage;
  callback_query?: TelegramCallback;
  stopped_message_generation?: { chat: { id: number }; message_thread_id?: number };
};

interface Draft {
  id: number;
  text: string | null;
  sentAt: number;
}

interface ChatAddress {
  readonly chatId: number;
  readonly topicId: number | null;
}

function displayName(user: TelegramUser | undefined): string {
  const fullName: string = [user?.first_name, user?.last_name].filter(Boolean).join(" ");
  return fullName || (user?.username ? `@${user.username}` : String(user?.id ?? ""));
}

export class TelegramChat extends ChatBridge<number> {
  private client: BotApi | null;

  protected readonly noBotHelp: string =
    "Telegram: no bot yet. Make one with @BotFather, then paste its token under Connections in the" +
    " web UI (or type /telegram token <it> there)";
  protected readonly startGreeting: string =
    "luxebots: write what you need, as in the web UI or VS Code. What I change waits for the" +
    " owner of this bot to approve it. /stop stops a turn; the owner's /help lists the other" +
    " commands.";

  private readonly makeClient: (token: string) => BotApi;
  private readonly clock: () => number;
  private readonly pollRetryMs: number;
  private nextUpdateId = 0;
  private readonly drafts = new Map<string, Draft>();

  constructor(root: string, hub: Hub, dependencies: TelegramChatDependencies = {}) {
    super(
      root,
      hub,
      "telegram",
      dependencies.secrets ?? Secrets.inHome(root),
      ["telegram.token"],
      dependencies,
    );
    this.makeClient = dependencies.bot ?? ((token: string): BotApi => new TelegramBot(token));
    this.clock = dependencies.clock ?? ((): number => performance.now());
    this.pollRetryMs = dependencies.pollRetryMs ?? POLL_RETRY_MS;
    const storedToken: string = this.adoptStoredTokens();
    this.client = storedToken ? this.makeClient(storedToken) : null;
    if (!this.botFile.link && this.botFile.name) {
      this.botFile.relink(`https://t.me/${this.botFile.name}`);
    }
  }

  private api(): BotApi {
    if (this.client === null) throw new Error("no bot");
    return this.client;
  }

  private async call<Reply = unknown>(
    method: string,
    params: Json,
    timeoutSeconds: number = CALL_TIMEOUT_S,
  ): Promise<Reply> {
    return (await this.api().call(method, params, { timeoutS: timeoutSeconds })) as Reply;
  }

  protected get connected(): boolean {
    return this.client !== null;
  }

  protected async serve(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      if (!(this.client && this.botFile.isOn)) {
        await sleep(this.retryDelayMs, signal);
        continue;
      }
      await this.poll(signal);
    }
  }

  private async poll(signal: AbortSignal): Promise<void> {
    let updates: TelegramUpdate[];
    try {
      updates = await untilAborted(
        this.call<TelegramUpdate[]>(
          "getUpdates",
          { offset: this.nextUpdateId, timeout: POLL_HOLD_S, allowed_updates: UPDATE_KINDS },
          POLL_CALL_TIMEOUT_S,
        ),
        signal,
      );
      this.clearFailure("poll");
    } catch (error) {
      if (isAbort(error)) throw error;
      this.fail("poll", errorText(error));
      await sleep(this.pollRetryMs, signal);
      return;
    }
    for (const update of updates) {
      this.nextUpdateId = update.update_id + 1;
      await this.handle(update);
    }
  }

  async handle(raw: Json): Promise<void> {
    const update = raw as TelegramUpdate;
    try {
      if (update.message) {
        await this.message(update.message);
      } else if (update.callback_query) {
        await this.callback(update.callback_query);
      } else if (update.stopped_message_generation) {
        const stopped = update.stopped_message_generation;
        const chat: string = this.chatKey(stopped.chat.id, stopped.message_thread_id);
        if (this.allowed(stopped.chat.id)) this.stop(chat);
      }
    } catch (error) {
      const { message } = update;
      await this.reportEventFailure(error, async (notice) => {
        if (message) await this.say(message.chat.id, notice);
      });
    }
  }

  private async say(chatId: number, text: string): Promise<void> {
    await this.call("sendMessage", { chat_id: chatId, text });
  }

  private async message(message: TelegramMessage): Promise<void> {
    const sender: TelegramUser | undefined = message.from;
    if (message.chat.type !== "private" || sender === undefined) return;
    const topicId: number | undefined = message.is_topic_message
      ? message.message_thread_id
      : undefined;
    await this.receive({
      user: sender.id,
      senderName: displayName(sender),
      chat: this.chatKey(message.chat.id, topicId),
      text: message.text || message.caption || "",
      images: (): Promise<Attachment[]> => this.photoOf(message),
      reply: (text: string): Promise<void> => this.say(message.chat.id, text),
    });
  }

  private async photoOf(message: TelegramMessage): Promise<Attachment[]> {
    const largest: { file_id: string } | undefined = message.photo?.at(-1);
    if (!largest) return [];
    const bytes: Uint8Array = await this.api().download(largest.file_id, {
      limit: MAX_IMAGE_BYTES,
    });
    return [{ mediaType: "image/jpeg", data: Buffer.from(bytes).toString("base64") }];
  }

  private async callback(callback: TelegramCallback): Promise<void> {
    const data: string = callback.data || "";
    const verb: Verb | null = verbOfButton(data);
    const right: PressRight = this.pressRightOf(callback.from.id);
    const isRefused: boolean = verb !== null && right === "member";
    await this.call("answerCallbackQuery", {
      callback_query_id: callback.id,
      ...(isRefused ? { text: OWNER_ANSWERS } : {}),
    });
    if (verb === null || right !== "answerer") return;
    const key: string = data.slice(1);
    const verdict: Verdict = this.slipBook.verdictOf(key);
    const held: HeldSlip | undefined = this.slipBook.take(key);
    if (callback.message?.chat) await this.removeButtons(callback.message);
    if (held === undefined) {
      if (callback.message?.chat) {
        const notice: string = verdict === "answered" ? staleNotice() : restartNotice();
        await this.say(callback.message.chat.id, notice);
      }
      return;
    }
    if (verb !== "reject") {
      await decide(held.project, held.chat, held.ask, verb);
      return;
    }
    await this.askForReason(held.chat, held.project, held.ask);
  }

  private async removeButtons(message: TelegramMessage): Promise<void> {
    try {
      await this.call("editMessageReplyMarkup", {
        chat_id: message.chat.id,
        message_id: message.message_id,
        reply_markup: { inline_keyboard: [] },
      });
    } catch (error) {
      if (!isSystemFailure(error)) throw error;
    }
  }

  private async askForReason(chat: string, project: Project, ask: SlipMessage): Promise<void> {
    this.expectReason(chat, project, ask);
    const { chatId, topicId } = this.chatAddress(chat);
    await this.call("sendMessage", {
      chat_id: chatId,
      text: `What should change in ${rejectWhat(ask)}?`,
      reply_markup: { force_reply: true },
      ...(topicId ? { message_thread_id: topicId } : {}),
    });
  }

  protected readonly maxMessageChars: number = MESSAGE_CHARS;

  protected async showRunningTail(
    chat: string,
    { tail, isRunning, isSlipNext }: TailPreview,
  ): Promise<void> {
    let draft: Draft | undefined = this.drafts.get(chat);
    if (draft === undefined) {
      draft = { id: 0, text: null, sentAt: 0 };
      this.drafts.set(chat, draft);
    }
    if (isRunning && !draft.id) draft.id = randomInt(1, DRAFT_ID_LIMIT);
    else if (!isRunning) draft.id = 0;
    if (!isRunning || isSlipNext) {
      draft.text = null;
      return;
    }
    const now: number = this.clock();
    if (tail === draft.text && now - draft.sentAt <= DRAFT_REFRESH_MS) return;
    await this.sendDraft(chat, draft.id, tail);
    draft.text = tail;
    draft.sentAt = now;
  }

  private async sendDraft(chat: string, draftId: number, tail: string): Promise<void> {
    const { chatId, topicId } = this.chatAddress(chat);
    try {
      await this.call("sendMessageDraft", {
        chat_id: chatId,
        draft_id: draftId,
        text: markdownToTelegramHtml(tail),
        parse_mode: "HTML",
        can_stop: true,
        ...(topicId ? { message_thread_id: topicId } : {}),
      });
    } catch (error) {
      if (!isSystemFailure(error)) throw error;
    }
  }

  protected async sendSlip(
    chat: string,
    parts: string[],
    _key: string,
    choices: SlipButton[],
  ): Promise<void> {
    const buttons: { text: string; callback_data: string }[] = choices.map((choice) => ({
      text: choice.label,
      callback_data: choice.id,
    }));
    const rows: (typeof buttons)[] =
      buttons.length > MAX_CHOICES_IN_A_ROW ? buttons.map((button) => [button]) : [buttons];
    const last: string = await this.sendLeadingParts(
      parts,
      (part: string): Promise<void> => this.sendText(chat, part),
    );
    await this.send(chat, last, { inline_keyboard: rows });
  }

  protected sendText(chat: string, text: string): Promise<void> {
    return this.send(chat, text);
  }

  private async send(chat: string, text: string, markup?: Json): Promise<void> {
    const { chatId, topicId } = this.chatAddress(chat);
    const params: Json = { chat_id: chatId, link_preview_options: { is_disabled: true } };
    if (topicId) params.message_thread_id = topicId;
    if (markup) params.reply_markup = markup;
    try {
      await this.call("sendMessage", {
        text: markdownToTelegramHtml(text),
        parse_mode: "HTML",
        ...params,
      });
    } catch (error) {
      if (!isSystemFailure(error) || !errorText(error).includes("parse entities")) throw error;
      await this.call("sendMessage", { text, ...params });
    }
  }

  private chatKey(chatId: number, topicId: number | null = null): string {
    return topicId ? `${this.prefix}${chatId}-${topicId}` : `${this.prefix}${chatId}`;
  }

  private chatAddress(chat: string): ChatAddress {
    const [chatId, topicId] = chat.slice(this.prefix.length).split("-");
    return { chatId: Number(chatId), topicId: topicId ? Number(topicId) : null };
  }

  protected reportChat(user: number): string {
    return this.chatKey(user);
  }

  protected parseUser(text: string): number | null {
    return ASCII_DIGITS.test(text) ? Number(text) : null;
  }

  protected async connect(token: string): Promise<{ name: string; link: string }> {
    const client: BotApi = this.makeClient(token);
    const account = (await client.call("getMe")) as { username: string };
    this.client = client;
    this.nextUpdateId = 0;
    return { name: account.username, link: `https://t.me/${account.username}` };
  }

  protected forgetClient(): void {
    this.client = null;
    this.nextUpdateId = 0;
  }
}
