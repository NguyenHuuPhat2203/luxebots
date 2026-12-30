/** Who Slack's bot is and which channel messages are for it: its own ids, the threads it owns, a thread's guests and the rate limits they meet. */
import type { Seat } from "../../chat/seats.ts";
import type { WebApi } from "../../integrations/slack_bot.ts";
import { errorText, isOSError } from "../../std/compat.ts";
import { remember, trim } from "./bounded.ts";
import { WORK_ONLY } from "./chat_bridge.ts";
import { GuestLimiter } from "./guest_limiter.ts";

const LOOKUP_RETRY = 5 * 60 * 1000; // ms: a thread lookup that failed is not asked again for this long
const REPLIES_READ = 200; // replies read to find out whether the bot is in a thread
const COMPANY_NO_CHANNEL =
  "luxebots: channel chats are not available on a company server; message me in a DM.";

export type SFile = { mimetype?: string; size?: number; url_private_download?: string };
export type SMessage = {
  type?: string;
  channel?: string;
  channel_type?: string;
  ts?: string;
  thread_ts?: string;
  user?: string;
  bot_id?: string;
  subtype?: string;
  text?: string;
  files?: SFile[];
};

/** Where a message is answered and who asks: `dm`: the user's DM with the bot; `seat`: of a channel's thread. */
export interface Routed {
  readonly chat: string;
  readonly text: string;
  readonly dm: boolean;
  readonly seat?: Seat;
}

/** What the channel handling asks of the bridge. */
export interface SlackChannelsHost {
  /** `slack:`, the chats' prefix */
  readonly prefix: string;
  api(): WebApi;
  clock(): number;
  /** a company server answers no channel */
  company(): boolean;
  allowed(user: string): boolean;
  /** the channels opened for work */
  workChannels(): readonly string[];
  post(chat: string, said: string): Promise<unknown>;
  running(chat: string): boolean;
  fail(kind: "event", text: string): void;
}

export class SlackChannels {
  private readonly host: SlackChannelsHost;
  private readonly guests = new GuestLimiter();
  /** the bot the tokens belong to (`auth.test`): its slips outlive a reconnect */
  botId = "";
  /** the bot's own user id (`U…`), for mention detection and thread ownership */
  private botUserId = "";
  /** workspace team id (`T…`), passed to `chat.startStream` in channels */
  private teamId = "";
  private identified = false; // `auth.test` succeeded for the current bot
  private readonly threads = new Set<string>(); // `<channel>:<thread_ts>` threads this bot owns
  private readonly otherThreads = new Set<string>(); // `<channel>:<thread_ts>` threads this bot does not own
  private readonly failedLookups = new Map<string, number>(); // `<channel>:<thread_ts>` -> until when a failed lookup is not asked again
  private readonly seen = new Set<string>(); // `<channel>:<ts>` deduplicates `app_mention` + `message`

  constructor(host: SlackChannelsHost) {
    this.host = host;
  }

  /** The tokens are of the bot `me` (`auth.test`): its ids are known, and what was kept of another bot is forgotten. */
  adopt(me: { bot_id?: string; user_id?: string; team_id?: string }): void {
    this.botId = me.bot_id ?? "";
    this.botUserId = me.user_id ?? "";
    this.teamId = me.team_id ?? "";
    this.identified = true;
    this.threads.clear();
    this.otherThreads.clear();
    this.failedLookups.clear();
  }

  /** No bot any more. */
  clear(): void {
    this.botId = "";
    this.botUserId = "";
    this.teamId = "";
    this.identified = false;
    this.threads.clear();
    this.otherThreads.clear();
    this.failedLookups.clear();
    this.seen.clear();
  }

  /** Resolves and caches the bot's own ids via `auth.test` once. */
  private async identity(): Promise<void> {
    if (this.identified) return;
    const me = (await this.host.api().call("auth.test")) as {
      bot_id?: string;
      user_id?: string;
      team_id?: string;
    };
    if (me.bot_id) this.botId = me.bot_id;
    if (me.user_id) this.botUserId = me.user_id;
    if (me.team_id) this.teamId = me.team_id;
    this.identified = true;
  }

  /** The workspace team id, or "" when it cannot be found. */
  async team(): Promise<string> {
    if (!this.teamId) {
      try {
        await this.identity();
      } catch {
        // proceed without team id; Slack's rejection triggers fallback cleanly
      }
    }
    return this.teamId;
  }

  /**
   * Whether `thread_ts` in `channel` is a thread this bot opened or participated in (asked once
   * after restart). A lookup that fails is not ours for `LOOKUP_RETRY`, quietly: a channel the bot
   * cannot read is no fault of the card.
   */
  private async isOurThread(channel: string, threadTs: string): Promise<boolean> {
    const key = `${channel}:${threadTs}`;
    if (this.threads.has(key)) return true;
    if (this.otherThreads.has(key)) return false;
    const now = this.host.clock();
    if (now < (this.failedLookups.get(key) ?? 0)) return false;
    this.failedLookups.delete(key);
    let res: { messages?: { user?: string; bot_id?: string }[] };
    try {
      res = (await this.host.api().call("conversations.replies", {
        channel,
        ts: threadTs,
        limit: REPLIES_READ,
      })) as typeof res;
    } catch (e) {
      if (!isOSError(e)) throw e;
      this.failedLookups.set(key, now + LOOKUP_RETRY);
      trim(this.failedLookups);
      return false;
    }
    const ours = (res.messages ?? []).some(
      (msg) =>
        (this.botId !== "" && msg.bot_id === this.botId) ||
        (this.botUserId !== "" && msg.user === this.botUserId),
    );
    remember(ours ? this.threads : this.otherThreads, key);
    return ours;
  }

  /** Strips the bot's own `<@U…>` mention from a channel message before handing it to the lobby. */
  private words(m: SMessage): string {
    const raw = m.text ?? "";
    if (!this.botUserId) return raw;
    return raw.replaceAll(`<@${this.botUserId}>`, "").trim();
  }

  /**
   * Where a channel message is answered (`chat`) and who asks (`seat`): in the thread of that
   * message when the bot is mentioned, or continuing a thread the bot participates in; null when
   * it is not for the bot. Working channels take only allowed users (`member`); other channels
   * take anyone as a rate-limited read-only `guest`.
   */
  private async asked(m: SMessage): Promise<{ chat: string; seat: Seat } | null> {
    const channel = m.channel as string;
    const user = m.user as string;
    const threadTs = m.thread_ts || m.ts || "";
    if (!threadTs) return null;
    const tkey = `${channel}:${threadTs}`;
    const chat = this.host.prefix + tkey;
    try {
      await this.identity();
      if (this.botUserId !== "" && user === this.botUserId) return null;
      const called =
        m.type === "app_mention" ||
        (this.botUserId !== "" && (m.text ?? "").includes(`<@${this.botUserId}>`));
      if (this.host.company()) {
        if (called) await this.host.post(chat, COMPANY_NO_CHANNEL);
        return null;
      }
      const ours = m.thread_ts ? await this.isOurThread(channel, m.thread_ts) : false;
      if (!(called || ours)) return null;
      const work = this.host.workChannels().includes(channel);
      if (work && !this.host.allowed(user)) {
        if (called) await this.host.post(chat, WORK_ONLY);
        return null;
      }
      remember(this.threads, tkey);
      this.otherThreads.delete(tkey);
      return { chat, seat: work ? "member" : "guest" };
    } catch (e) {
      this.host.fail("event", errorText(e));
      return null;
    }
  }

  /**
   * Where a DM message, or a channel mention or thread message, is answered, or null when it is
   * not for the bot: bot messages, edits, a message already seen and a guest over the limits are
   * left (a guest over them is told once).
   */
  async route(m: SMessage): Promise<Routed | null> {
    if (m.bot_id || !m.user || !m.channel) return null;
    if (this.botUserId !== "" && m.user === this.botUserId) return null;
    if (m.subtype && m.subtype !== "file_share") return null;
    const isDm = m.type === "message" && m.channel_type === "im";
    const isChannel =
      !m.channel.startsWith("D") &&
      (m.type === "app_mention" ||
        (m.type === "message" && (m.channel_type === "channel" || m.channel_type === "group")));
    if (!(isDm || isChannel)) return null;
    if (m.ts) {
      // Slack emits both `app_mention` and `message` for the same ts when both are subscribed.
      const dedup = `${m.channel}:${m.ts}`;
      if (this.seen.has(dedup)) return null;
      remember(this.seen, dedup);
    }
    if (isDm) return { chat: this.host.prefix + m.channel, text: m.text ?? "", dm: true };
    const to = await this.asked(m);
    if (to === null) return null;
    if (to.seat === "guest") {
      const said = this.guests.check(m.user, to.chat, (c) => this.host.running(c));
      if (said !== null) {
        if (said) await this.host.post(to.chat, said);
        return null;
      }
    }
    return { chat: to.chat, text: this.words(m), dm: false, seat: to.seat };
  }
}
