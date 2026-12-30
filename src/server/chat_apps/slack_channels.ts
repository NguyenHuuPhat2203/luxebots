import type { Seat } from "../../chat/seats.ts";
import type { WebApi } from "../../integrations/slack_bot.ts";
import { errorText, isSystemFailure } from "../../std/errors.ts";
import { dropOldest, rememberBounded } from "./bounded.ts";
import { WORK_ONLY, withoutMention } from "./chat_bridge.ts";
import { GuestLimiter } from "./guest_limiter.ts";

const LOOKUP_RETRY_MS = 5 * 60 * 1000;
const REPLIES_READ = 200;
const COMPANY_NO_CHANNEL =
  "luxebots: channel chats are not available on a company server; message me in a DM.";

export type SlackFile = { mimetype?: string; size?: number; url_private_download?: string };
export type SlackMessage = {
  type?: string;
  channel?: string;
  channel_type?: string;
  ts?: string;
  thread_ts?: string;
  user?: string;
  bot_id?: string;
  subtype?: string;
  text?: string;
  files?: SlackFile[];
};

export type SlackIdentity = { bot_id?: string; user_id?: string; team_id?: string };
type ThreadReply = { user?: string; bot_id?: string };

export interface Routed {
  readonly user: string;
  readonly chat: string;
  readonly text: string;
  readonly isDirect: boolean;
  readonly seat?: Seat;
}

export interface SlackChannelsHost {
  readonly prefix: string;
  api(): WebApi;
  clock(): number;
  company(): boolean;
  allowed(user: string): boolean;
  workChannels(): readonly string[];
  post(chat: string, text: string): Promise<unknown>;
  running(chat: string): boolean;
  fail(kind: "event", text: string): void;
}

interface ChannelPost {
  readonly message: SlackMessage;
  readonly channel: string;
  readonly user: string;
}

export function isDirectChannel(channel: string): boolean {
  return channel.startsWith("D");
}

function isChannelMessage(message: SlackMessage, channel: string): boolean {
  if (isDirectChannel(channel)) return false;
  if (message.type === "app_mention") return true;
  return (
    message.type === "message" &&
    (message.channel_type === "channel" || message.channel_type === "group")
  );
}

export class SlackChannels {
  private readonly host: SlackChannelsHost;
  private readonly guests = new GuestLimiter();
  botId = "";
  private botUserId = "";
  private teamId = "";
  private isIdentified = false;
  private readonly threads = new Set<string>();
  private readonly otherThreads = new Set<string>();
  private readonly failedLookups = new Map<string, number>();
  private readonly seenMessages = new Set<string>();

  constructor(host: SlackChannelsHost) {
    this.host = host;
  }

  adopt(identity: SlackIdentity): void {
    this.forgetThreads();
    this.botId = identity.bot_id ?? "";
    this.botUserId = identity.user_id ?? "";
    this.teamId = identity.team_id ?? "";
    this.isIdentified = true;
  }

  clear(): void {
    this.forgetThreads();
    this.botId = "";
    this.botUserId = "";
    this.teamId = "";
    this.isIdentified = false;
    this.seenMessages.clear();
  }

  private forgetThreads(): void {
    this.threads.clear();
    this.otherThreads.clear();
    this.failedLookups.clear();
  }

  private async identify(): Promise<void> {
    if (this.isIdentified) return;
    const identity = (await this.host.api().call("auth.test")) as SlackIdentity;
    if (identity.bot_id) this.botId = identity.bot_id;
    if (identity.user_id) this.botUserId = identity.user_id;
    if (identity.team_id) this.teamId = identity.team_id;
    this.isIdentified = true;
  }

  async team(): Promise<string> {
    if (!this.teamId) {
      await Promise.allSettled([this.identify()]);
    }
    return this.teamId;
  }

  private async isOurThread(channel: string, threadTs: string): Promise<boolean> {
    const key = `${channel}:${threadTs}`;
    if (this.threads.has(key)) return true;
    if (this.otherThreads.has(key)) return false;
    const now: number = this.host.clock();
    if (now < (this.failedLookups.get(key) ?? 0)) return false;
    this.failedLookups.delete(key);
    const messages: ThreadReply[] | null = await this.threadMessages(channel, threadTs);
    if (messages === null) {
      this.failedLookups.set(key, now + LOOKUP_RETRY_MS);
      dropOldest(this.failedLookups);
      return false;
    }
    const isOurs: boolean = messages.some((message) => this.isFromBot(message));
    rememberBounded(isOurs ? this.threads : this.otherThreads, key);
    return isOurs;
  }

  private isFromBot(message: ThreadReply): boolean {
    return (
      (this.botId !== "" && message.bot_id === this.botId) ||
      (this.botUserId !== "" && message.user === this.botUserId)
    );
  }

  private async threadMessages(channel: string, threadTs: string): Promise<ThreadReply[] | null> {
    try {
      const reply = (await this.host.api().call("conversations.replies", {
        channel,
        ts: threadTs,
        limit: REPLIES_READ,
      })) as { messages?: ThreadReply[] };
      return reply.messages ?? [];
    } catch (error) {
      if (!isSystemFailure(error)) throw error;
      return null;
    }
  }

  private textWithoutMention(message: SlackMessage): string {
    const text: string = message.text ?? "";
    return this.botUserId ? withoutMention(text, this.botUserId) : text;
  }

  private async threadTarget(post: ChannelPost): Promise<{ chat: string; seat: Seat } | null> {
    const threadTs: string = post.message.thread_ts || post.message.ts || "";
    if (!threadTs) return null;
    const threadKey = `${post.channel}:${threadTs}`;
    try {
      await this.identify();
      return await this.targetForBot(post, threadKey);
    } catch (error) {
      this.host.fail("event", errorText(error));
      return null;
    }
  }

  private isCalledBy(message: SlackMessage): boolean {
    if (message.type === "app_mention") return true;
    return this.botUserId !== "" && (message.text ?? "").includes(`<@${this.botUserId}>`);
  }

  private async isForBot(
    isCalled: boolean,
    channel: string,
    threadTs: string | undefined,
  ): Promise<boolean> {
    const isOurs: boolean = threadTs ? await this.isOurThread(channel, threadTs) : false;
    return isCalled || isOurs;
  }

  private async targetForBot(
    { message, channel, user }: ChannelPost,
    threadKey: string,
  ): Promise<{ chat: string; seat: Seat } | null> {
    const chat: string = this.host.prefix + threadKey;
    if (this.botUserId !== "" && user === this.botUserId) return null;
    const isCalled: boolean = this.isCalledBy(message);
    if (this.host.company()) {
      if (isCalled) await this.host.post(chat, COMPANY_NO_CHANNEL);
      return null;
    }
    if (!(await this.isForBot(isCalled, channel, message.thread_ts))) return null;
    const isWorkChannel: boolean = this.host.workChannels().includes(channel);
    if (isWorkChannel && !this.host.allowed(user)) {
      if (isCalled) await this.host.post(chat, WORK_ONLY);
      return null;
    }
    rememberBounded(this.threads, threadKey);
    this.otherThreads.delete(threadKey);
    return { chat, seat: isWorkChannel ? "member" : "guest" };
  }

  private isUsersMessage(message: SlackMessage): boolean {
    if (message.bot_id) return false;
    if (this.botUserId !== "" && message.user === this.botUserId) return false;
    return !message.subtype || message.subtype === "file_share";
  }

  private isRepeated(message: SlackMessage): boolean {
    if (!message.ts) return false;
    const key = `${message.channel}:${message.ts}`;
    if (this.seenMessages.has(key)) return true;
    rememberBounded(this.seenMessages, key);
    return false;
  }

  async route(message: SlackMessage): Promise<Routed | null> {
    const { user, channel } = message;
    if (!user || !channel || !this.isUsersMessage(message)) return null;
    const isDm: boolean = message.type === "message" && message.channel_type === "im";
    if (!(isDm || isChannelMessage(message, channel))) return null;
    if (this.isRepeated(message)) return null;
    if (isDm) {
      return { user, chat: this.host.prefix + channel, text: message.text ?? "", isDirect: true };
    }
    const target: { chat: string; seat: Seat } | null = await this.threadTarget({
      message,
      channel,
      user,
    });
    if (target === null) return null;
    if (target.seat === "guest" && !(await this.admitGuest(user, target.chat))) return null;
    const text: string = this.textWithoutMention(message);
    return { user, chat: target.chat, text, isDirect: false, seat: target.seat };
  }

  private admitGuest(user: string, chat: string): Promise<boolean> {
    return this.guests.admit({
      user,
      chat,
      running: (other: string): boolean => this.host.running(other),
      post: (notice: string): Promise<unknown> => this.host.post(chat, notice),
    });
  }
}
