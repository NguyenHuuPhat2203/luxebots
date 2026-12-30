import type { Seat } from "../../chat/seats.ts";
import type { Attachment } from "../../core/domain.ts";
import { Secrets } from "../../core/secrets.ts";
import type { SlipMessage } from "../../core/wire.ts";
import {
  DIRECT_MESSAGES,
  Gateway,
  type GatewayApi,
  GUILD_MESSAGES,
  MESSAGE_CHARS,
  MESSAGE_CONTENT,
  Rest,
  type RestApi,
} from "../../integrations/discord.ts";
import { errorText, isSystemFailure } from "../../std/errors.ts";
import type { Json } from "../../std/values.ts";
import { MAX_IMAGE_BYTES } from "../images.ts";
import { rejectTarget, type Verb } from "../lines.ts";
import type { PressRight } from "./bot_access.ts";
import { DirectMessageCache } from "./bounded.ts";
import {
  type BotSession,
  type BridgeTiming,
  ChatBridge,
  OWNER_ANSWERS,
  REJECT_QUESTION,
  rejectModalId,
  rejectModalKeyOf,
  restartNotice,
  type SlipButton,
  staleNotice,
  verbOfButton,
  WORK_ONLY,
  withoutMention,
} from "./chat_bridge.ts";
import { ASCII_DIGITS } from "./chat_commands.ts";
import { BUTTON_STYLE, COMPONENT, DiscordOut, TEXT_INPUT_PARAGRAPH } from "./discord_out.ts";
import { GuestLimiter } from "./guest_limiter.ts";
import type { Hub } from "./hub.ts";
import { type AttachedFile, downloadImages } from "./image_download.ts";
import { STOP_BUTTON_ID } from "./live_message.ts";
import type { TailPreview } from "./outbox.ts";
import type { Verdict } from "./slip_book.ts";

const CALLBACK_TYPE = { message: 4, defer: 6, update: 7, modal: 9 } as const;
type CallbackType = (typeof CALLBACK_TYPE)[keyof typeof CALLBACK_TYPE];
const EPHEMERAL_FLAG = 64;
const INTERACTION = { component: 3, modalSubmit: 5 } as const;
const MESSAGE_KIND = { default: 0, reply: 19 } as const;
const THREAD_CHANNEL_TYPES: readonly number[] = [10, 11, 12];
const ARCHIVE_AFTER_MINUTES = 1440;
const THREAD_NAME_MAX_CHARS = 80;
const CLOSE_DISALLOWED_INTENTS = 4014;
const BUTTON_STYLE_OF_VERB: Record<Verb, number> = {
  approve: BUTTON_STYLE.success,
  chat: BUTTON_STYLE.secondary,
  reject: BUTTON_STYLE.danger,
  deny: BUTTON_STYLE.danger,
};

interface DiscordChatDependencies extends BridgeTiming {
  rest?: (token: string) => RestApi;
  gateway?: (
    token: string,
    onEvent: (type: string, data: Json) => Promise<void>,
    intents: number,
  ) => GatewayApi;
  clock?: () => number;
  secrets?: Secrets;
}

type DiscordUser = {
  id: string;
  username?: string;
  global_name?: string | null;
  bot?: boolean;
};
type DiscordMessage = {
  id: string;
  type?: number;
  channel_id: string;
  guild_id?: string;
  content?: string;
  author?: DiscordUser;
  mentions?: DiscordUser[];
  referenced_message?: { author?: DiscordUser } | null;
  attachments?: { url: string; content_type?: string; size?: number }[];
};
type Interaction = {
  id: string;
  token: string;
  type: number;
  channel_id: string;
  guild_id?: string;
  user?: DiscordUser;
  member?: { user?: DiscordUser };
  message?: { id?: string; content?: string };
  data?: {
    custom_id?: string;
    components?: { components?: { value?: string }[] }[];
  };
};

const INTENTS: number = DIRECT_MESSAGES | GUILD_MESSAGES | MESSAGE_CONTENT;
const PERMISSION = {
  viewChannel: 1n << 10n,
  sendMessages: 1n << 11n,
  readMessageHistory: 1n << 16n,
  createPublicThreads: 1n << 35n,
  sendMessagesInThreads: 1n << 38n,
} as const;
const PERMISSIONS: bigint = Object.values(PERMISSION).reduce((all, bit) => all | bit, 0n);
const REACH =
  " the bot to a server you are in, open its profile there and send it a message: it waits" +
  " under Connections in the web UI until you Allow it (or /discord allow <id>). In a channel" +
  " of that server anyone may mention it: it answers in a thread, reading only; in a channel" +
  " opened with /discord channel add, it writes code for the people you allowed.";
const NO_CONTENT =
  "no Message Content intent: in a thread, only a mention or a reply reaches the bot (turn it" +
  " on under Bot in the Developer Portal, then /discord off and on)";

interface Place {
  readonly isOwnThread: boolean;
  readonly parent: string;
}

interface ServerTarget {
  readonly channel: string;
  readonly seat?: Seat;
}

export class DiscordChat extends ChatBridge<string> {
  private rest: RestApi | null;
  private readonly clock: () => number;

  protected readonly noBotHelp: string =
    "Discord: no bot yet. Make one in the Discord developer portal (turn on its Message Content" +
    " intent so a thread goes on without a mention; no Interactions Endpoint URL needed), then" +
    " paste its token under Connections in the web UI (or type /discord token <it> there): the" +
    " reply has its invite link. Add" +
    REACH;
  protected readonly startGreeting = null;

  protected override get reachSteps(): string {
    const { link } = this.botFile;
    return `${link ? `Invite link: ${link}\nOpen it and add` : "Add"}${REACH}`;
  }

  private readonly makeRest: (token: string) => RestApi;
  private readonly makeGateway: NonNullable<DiscordChatDependencies["gateway"]>;
  private token: string;
  private readonly discordOut: DiscordOut;
  private readonly directMessages: DirectMessageCache = new DirectMessageCache(
    (user: string): Promise<string> => this.openDirectMessage(user),
  );
  private readonly places = new Map<string, Place>();
  private readonly guests = new GuestLimiter();
  private botUserId = "";
  private intents: number = INTENTS;

  constructor(root: string, hub: Hub, dependencies: DiscordChatDependencies = {}) {
    super(
      root,
      hub,
      "discord",
      dependencies.secrets ?? Secrets.inHome(root),
      ["discord.token"],
      dependencies,
    );
    this.makeRest = dependencies.rest ?? ((token: string): RestApi => new Rest(token));
    this.makeGateway =
      dependencies.gateway ??
      ((
        token: string,
        onEvent: (type: string, data: Json) => Promise<void>,
        intents: number,
      ): GatewayApi =>
        new Gateway(token, intents, onEvent, {
          onError: (error: unknown): void => this.fail("event", errorText(error)),
        }));
    this.clock = dependencies.clock ?? ((): number => performance.now());
    this.discordOut = new DiscordOut({
      prefix: this.prefix,
      api: (): RestApi => this.api(),
      clock: (): number => this.clock(),
      fail: (kind: "send", text: string): void => this.fail(kind, text),
    });
    this.token = this.adoptStoredTokens();
    this.rest = this.token ? this.makeRest(this.token) : null;
  }

  private api(): RestApi {
    if (this.rest === null) throw new Error("no bot");
    return this.rest;
  }

  protected get connected(): boolean {
    return this.rest !== null;
  }

  override get error(): string {
    const lastFailure: string = super.error;
    if (this.intents & MESSAGE_CONTENT) return lastFailure;
    return lastFailure ? `${lastFailure}; ${NO_CONTENT}` : NO_CONTENT;
  }

  protected serve(signal: AbortSignal): Promise<void> {
    return this.holdSessions(signal, {
      client: (): RestApi | null => this.rest,
      open: (): GatewayApi =>
        this.makeGateway(
          this.token,
          (type: string, data: Json): Promise<void> => this.event(type, data),
          this.intents,
        ),
      onOff: (): void => {
        this.intents = INTENTS;
      },
      retriesAtOnce: (session: BotSession): boolean => this.dropRefusedIntent(session),
    });
  }

  private dropRefusedIntent(session: BotSession): boolean {
    if (!session.error.endsWith(` ${CLOSE_DISALLOWED_INTENTS}`)) return false;
    if (!(this.intents & MESSAGE_CONTENT)) return false;
    this.intents &= ~MESSAGE_CONTENT;
    return true;
  }

  async event(type: string, data: Json): Promise<void> {
    if (type === "INTERACTION_CREATE") {
      void this.interact(data);
      return;
    }
    if (type !== "MESSAGE_CREATE") return;
    const message = data as DiscordMessage;
    if (message.author?.bot) return;
    const target: ServerTarget | null = message.guild_id
      ? await this.serverTarget(message)
      : { channel: String(message.channel_id) };
    if (target === null) return;
    try {
      await this.message(message, target);
    } catch (error) {
      await this.reportEventFailure(error, (notice) =>
        this.discordOut.post(this.chatIn(target.channel), notice),
      );
    }
  }

  private chatIn(channel: string): string {
    return this.prefix + channel;
  }

  private async serverTarget(message: DiscordMessage): Promise<ServerTarget | null> {
    const kind: number = message.type ?? MESSAGE_KIND.default;
    if (kind !== MESSAGE_KIND.default && kind !== MESSAGE_KIND.reply) return null;
    if (!message.content && !message.attachments?.length) return null;
    try {
      return await this.targetForBot(message);
    } catch (error) {
      this.fail("event", errorText(error));
      return null;
    }
  }

  private async targetForBot(message: DiscordMessage): Promise<ServerTarget | null> {
    const botId: string = await this.ownUserId();
    const channel = String(message.channel_id);
    const isCalled: boolean =
      (message.mentions ?? []).some((user) => String(user.id) === botId) ||
      String(message.referenced_message?.author?.id ?? "") === botId;
    const place: Place = await this.place(channel);
    if (!(isCalled || place.isOwnThread)) return null;
    const isWorkChannel: boolean = this.botFile.channels.includes(place.parent);
    if (isWorkChannel && !this.allowed(String(message.author?.id ?? ""))) {
      if (isCalled) await this.discordOut.post(this.chatIn(channel), WORK_ONLY);
      return null;
    }
    const answerIn: string = place.isOwnThread
      ? channel
      : await this.openThread(message, channel, place.parent);
    return { channel: answerIn, seat: isWorkChannel ? "member" : "guest" };
  }

  private async ownUserId(): Promise<string> {
    if (!this.botUserId) {
      const bot = (await this.api().call("GET", "/users/@me")) as DiscordUser;
      this.botUserId = String(bot.id);
    }
    return this.botUserId;
  }

  private async place(channel: string): Promise<Place> {
    let place: Place | undefined = this.places.get(channel);
    if (place === undefined) {
      const found = (await this.api().call("GET", `/channels/${channel}`)) as {
        type?: number;
        owner_id?: string;
        parent_id?: string | null;
      };
      place = THREAD_CHANNEL_TYPES.includes(found.type ?? -1)
        ? {
            isOwnThread: String(found.owner_id ?? "") === this.botUserId,
            parent: String(found.parent_id ?? ""),
          }
        : { isOwnThread: false, parent: channel };
      this.places.set(channel, place);
    }
    return place;
  }

  private async openThread(
    message: DiscordMessage,
    channel: string,
    parent: string,
  ): Promise<string> {
    const name: string =
      this.textWithoutMention(message).split("\n")[0].slice(0, THREAD_NAME_MAX_CHARS) || "question";
    try {
      const thread = (await this.api().call(
        "POST",
        `/channels/${channel}/messages/${message.id}/threads`,
        { body: { name, auto_archive_duration: ARCHIVE_AFTER_MINUTES } },
      )) as { id: string };
      this.places.set(String(thread.id), { isOwnThread: true, parent });
      return String(thread.id);
    } catch (error) {
      if (!isSystemFailure(error)) throw error;
      return channel;
    }
  }

  private textWithoutMention(message: DiscordMessage): string {
    const text: string = message.content ?? "";
    return message.guild_id ? withoutMention(text, this.botUserId) : text;
  }

  async interact(data: Json): Promise<void> {
    try {
      await this.interaction(data as Interaction);
    } catch (error) {
      this.fail("event", errorText(error));
    }
  }

  private async message(message: DiscordMessage, target: ServerTarget): Promise<void> {
    const author: DiscordUser | undefined = message.author;
    const user = String(author?.id);
    const chat: string = this.chatIn(target.channel);
    const post = (text: string): Promise<unknown> => this.discordOut.post(chat, text);
    const isGuest: boolean = target.seat === "guest";
    if (
      isGuest &&
      !(await this.guests.admit({
        user,
        chat,
        running: (other: string): boolean => this.running(other),
        post,
      }))
    ) {
      return;
    }
    await this.receive({
      user,
      senderName: String(author?.global_name || author?.username || author?.id),
      chat,
      text: this.textWithoutMention(message),
      seat: target.seat,
      images: (): Promise<Attachment[]> => this.imagesOf(message, isGuest),
      reply: async (text: string): Promise<void> => {
        await post(text);
      },
    });
  }

  private imagesOf(message: DiscordMessage, guest: boolean): Promise<Attachment[]> {
    const files = (message.attachments ?? []).map(
      (attachment: { url: string; content_type?: string; size?: number }): AttachedFile => ({
        mediaType: String(attachment.content_type ?? "").split(";")[0],
        url: attachment.url,
        sizeBytes: attachment.size,
      }),
    );
    return downloadImages(files, {
      guest,
      oversize: "skip",
      download: (url: string): Promise<Uint8Array> =>
        this.api().download(url, { limit: MAX_IMAGE_BYTES }),
    });
  }

  private respond(
    interaction: Interaction,
    type: CallbackType,
    data?: Json,
  ): Promise<Json | undefined> {
    return this.api().call(
      "POST",
      `/interactions/${interaction.id}/${interaction.token}/callback`,
      { body: { type, data } },
    );
  }

  private replyPrivately(interaction: Interaction, content: string): Promise<Json | undefined> {
    return this.respond(interaction, CALLBACK_TYPE.message, { content, flags: EPHEMERAL_FLAG });
  }

  private async answerStaleRestart(interaction: Interaction): Promise<void> {
    await this.replyPrivately(interaction, restartNotice());
    if (interaction.message?.id) {
      await this.discordOut.edit(
        this.chatIn(String(interaction.channel_id)),
        String(interaction.message.id),
        interaction.message.content ?? "",
        [],
      );
    }
  }

  private async answerIfSlipGone(
    interaction: Interaction,
    key: string,
    acknowledgement: CallbackType,
  ): Promise<boolean> {
    const verdict: Verdict = this.slipBook.verdictOf(key);
    if (verdict === "live") return false;
    if (verdict === "answered") {
      const cleared: Json | undefined =
        acknowledgement === CALLBACK_TYPE.update ? { components: [] } : undefined;
      await this.respond(interaction, acknowledgement, cleared);
    } else {
      await this.answerStaleRestart(interaction);
    }
    return true;
  }

  private async interaction(interaction: Interaction): Promise<void> {
    if (interaction.guild_id) {
      await this.serverPress(interaction);
      return;
    }
    const user = String(interaction.user?.id ?? interaction.member?.user?.id ?? "");
    const right: PressRight = this.pressRightOf(user);
    if (right === "stranger") {
      await this.replyPrivately(interaction, "not allowed");
      return;
    }
    const id: string = interaction.data?.custom_id ?? "";
    const submittedKey: string | null =
      interaction.type === INTERACTION.modalSubmit ? rejectModalKeyOf(id) : null;
    if (right === "member" && (verbOfButton(id) !== null || submittedKey !== null)) {
      await this.replyPrivately(interaction, OWNER_ANSWERS);
      return;
    }
    if (interaction.type === INTERACTION.component) await this.button(interaction, id);
    else if (submittedKey !== null) await this.submittedReason(interaction, submittedKey);
    else await this.respond(interaction, CALLBACK_TYPE.defer);
  }

  private async serverPress(interaction: Interaction): Promise<void> {
    const id: string = interaction.data?.custom_id ?? "";
    if (id !== STOP_BUTTON_ID) {
      if (verbOfButton(id) !== null) await this.replyPrivately(interaction, OWNER_ANSWERS);
      else await this.respond(interaction, CALLBACK_TYPE.defer);
      return;
    }
    await this.respond(interaction, CALLBACK_TYPE.defer);
    const channel = String(interaction.channel_id);
    const chat: string = this.chatIn(channel);
    if (!this.running(chat)) return;
    const { parent } = await this.place(channel);
    const presser = String(interaction.member?.user?.id ?? interaction.user?.id ?? "");
    this.stopFromThread(chat, parent, presser);
  }

  private async button(interaction: Interaction, id: string): Promise<void> {
    if (id === STOP_BUTTON_ID) {
      await this.respond(interaction, CALLBACK_TYPE.defer);
      this.stop(this.chatIn(String(interaction.channel_id)));
      return;
    }
    const verb: Verb | null = verbOfButton(id);
    if (verb === null) {
      await this.respond(interaction, CALLBACK_TYPE.defer);
      return;
    }
    const key: string = id.slice(1);
    if (await this.answerIfSlipGone(interaction, key, CALLBACK_TYPE.update)) return;
    if (verb === "reject") {
      await this.openRejectModal(interaction, key);
      return;
    }
    await this.respond(interaction, CALLBACK_TYPE.update, { components: [] });
    await this.answerHeldSlip(key, { verb });
  }

  private async openRejectModal(interaction: Interaction, key: string): Promise<void> {
    const ask: SlipMessage | undefined = this.slipBook.peek(key)?.ask;
    await this.respond(interaction, CALLBACK_TYPE.modal, {
      custom_id: rejectModalId(key),
      title: `Reject ${rejectTarget(ask)}`,
      components: [
        {
          type: COMPONENT.actionRow,
          components: [
            {
              type: COMPONENT.textInput,
              custom_id: "why",
              style: TEXT_INPUT_PARAGRAPH,
              label: REJECT_QUESTION,
              required: true,
            },
          ],
        },
      ],
    });
  }

  private async submittedReason(interaction: Interaction, key: string): Promise<void> {
    if (this.slipBook.verdictOf(key) === "answered") {
      await this.replyPrivately(interaction, staleNotice());
      return;
    }
    if (await this.answerIfSlipGone(interaction, key, CALLBACK_TYPE.defer)) return;
    const reason: string = interaction.data?.components?.[0]?.components?.[0]?.value ?? "";
    const refusal: string | null = this.secretRefusalFor(reason);
    if (refusal) {
      await this.replyPrivately(interaction, refusal);
      return;
    }
    await this.respond(interaction, CALLBACK_TYPE.update, { components: [] });
    await this.answerHeldSlip(key, { verb: "reject", reason });
  }

  protected readonly maxMessageChars: number = MESSAGE_CHARS;

  protected sendText(chat: string, text: string): Promise<void> {
    return this.discordOut.finish(chat, text);
  }

  protected showRunningTail(chat: string, { tail, isRunning }: TailPreview): Promise<void> {
    return this.discordOut.show(chat, tail, isRunning);
  }

  protected async sendSlip(
    chat: string,
    parts: string[],
    _key: string,
    choices: SlipButton[],
  ): Promise<void> {
    const buttons = [
      {
        type: COMPONENT.actionRow,
        components: choices.map((choice) => ({
          type: COMPONENT.button,
          style: BUTTON_STYLE_OF_VERB[choice.verb],
          label: choice.label,
          custom_id: choice.id,
        })),
      },
    ];
    const last: string = await this.sendLeadingParts(parts, (part) =>
      this.discordOut.post(chat, part),
    );
    await this.discordOut.post(chat, last, buttons);
  }

  protected reportChat(user: string): Promise<string> {
    return this.directMessages.chatOf(user);
  }

  private async openDirectMessage(user: string): Promise<string> {
    const opened = (await this.api().call("POST", "/users/@me/channels", {
      body: { recipient_id: user },
    })) as { id: string };
    return this.chatIn(String(opened.id));
  }

  protected override readonly workChannels = {
    valid: ASCII_DIGITS,
    refusal: "a channel id is digits: Copy Channel ID in Discord",
    unopened: "in a server, the bot only reads",
  };

  protected parseUser(text: string): string | null {
    return ASCII_DIGITS.test(text) ? text : null;
  }

  private forgetBot(): void {
    this.directMessages.clear();
    this.discordOut.reset();
    this.places.clear();
    this.botUserId = "";
  }

  protected async connect(token: string): Promise<{ name: string; link: string }> {
    const rest: RestApi = this.makeRest(token);
    const bot = (await rest.call("GET", "/users/@me")) as DiscordUser & { username: string };
    this.rest = rest;
    this.forgetBot();
    this.botUserId = String(bot.id);
    this.intents = INTENTS;
    this.token = token;
    const link: string = await this.linkOrEmpty(async () => {
      const { id } = (await rest.call("GET", "/applications/@me")) as { id: string };
      return `https://discord.com/oauth2/authorize?client_id=${id}&scope=bot&permissions=${PERMISSIONS}`;
    });
    return { name: bot.username, link };
  }

  protected forgetClient(): void {
    this.rest = null;
    this.forgetBot();
    this.token = "";
  }
}
