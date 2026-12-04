/**
 * Discord as a chat window, like Telegram's: a DM with the bot is a lobby chat
 * (`discord:<channel id>`). What its user types is a turn, a steer of the developer at work or
 * a `/` command; the chat's turns, the features it set off and their gate slips (Approve /
 * Reject buttons) come back, the unfinished tail of a running turn in a live message with a
 * Stop button. The inbox digest and the routines' reports go to the owner's DM only.
 * What does not depend on Discord is `ChatBridge`'s.
 *
 * In a server, a message that mentions the bot or replies to it opens a thread, which is a chat
 * of its own (`discord:<thread id>`), and every message there goes on with it. In a channel the
 * owner opened for work (`/discord channel add`) only allowed users talk, as members: the
 * developer works, and its changes and slips wait for the owner in the web UI. Anywhere else
 * anyone asks, as a guest: the developer only reads, one question at a time for each guest, a
 * few at once for all and a few a day. No command is taken in a server, and no button but Stop.
 *
 * Personal install only, no slash command registered with Discord. Messages come over the
 * Gateway. `<home>/discord.json` = token, on/off, allowed user ids (as strings: snowflakes pass
 * JS's safe integers), reports on/off. The token is set in the web UI (Connections, or
 * `/discord token` typed in its composer), never typed in Discord and refused on the VS Code path.
 */

import type { Seat } from "../../chat/lobby.ts";
import { asImageType, type Image } from "../../core/domain.ts";
import { Secrets } from "../../core/secrets.ts";
import {
  DIRECT_MESSAGES,
  Gateway,
  GUILD_MESSAGES,
  LIMIT,
  MESSAGE_CONTENT,
  Rest,
} from "../../integrations/discord.ts";
import { sleep } from "../../std/aio.ts";
import { errorText, isOSError, type Json } from "../../std/compat.ts";
import {
  ChatBridge,
  type Choice,
  DIGITS,
  type Hub,
  MAX_IMAGE_BYTES,
  OWNER_ANSWERS,
  RESTART,
  STALE,
  verbOf,
} from "./chat_bridge.ts";

const EDIT_EVERY = 1500; // ms: the live message is edited at most this often (Discord rate limits)

/** What the bridge needs of the REST client (tests pass a fake). */
export interface RestApi {
  call(
    method: string,
    path: string,
    body?: unknown,
    signal?: AbortSignal,
  ): Promise<Json | undefined>;
  download(url: string, signal?: AbortSignal, limit?: number): Promise<Uint8Array>;
}

/** What the bridge needs of the Gateway (tests pass a fake that feeds events). */
export interface GatewayApi {
  readonly error: string;
  run(signal: AbortSignal): Promise<void>;
}

interface Parts {
  rest?: (token: string) => RestApi;
  gateway?: (
    token: string,
    onEvent: (type: string, data: Json) => Promise<void>,
    intents: number,
  ) => GatewayApi;
  /** Milliseconds, for the edit rate; tests move it. */
  clock?: () => number;
  /** where the token is kept; default: the store of the home the bridge is built over */
  secrets?: Secrets;
}

// What is read of Discord's payloads. Aliases, not interfaces: `Json` payloads cast to them.
type DUser = { id: string; username?: string; global_name?: string | null; bot?: boolean };
type DMessage = {
  id: string;
  type?: number; // 0 a message, 19 a reply; the rest are Discord's own notices
  channel_id: string;
  guild_id?: string;
  content?: string;
  author?: DUser;
  mentions?: DUser[];
  referenced_message?: { author?: DUser } | null; // what it replies to
  attachments?: { url: string; content_type?: string; size?: number }[];
};
type Interaction = {
  id: string;
  token: string;
  type: number;
  channel_id: string;
  guild_id?: string;
  user?: DUser;
  member?: { user?: DUser };
  message?: { id?: string; content?: string };
  data?: {
    custom_id?: string;
    components?: { components?: { value?: string }[] }[];
  };
};

/** The message a running turn is shown in: its text as last sent, and when. */
interface Live {
  id: string;
  text: string;
  at: number;
}

const STOP = [{ type: 1, components: [{ type: 2, style: 2, label: "Stop", custom_id: "stop" }] }];
const NO_MENTION = { parse: [] };
const INTENTS = DIRECT_MESSAGES | GUILD_MESSAGES | MESSAGE_CONTENT;
// View Channel, Send Messages, Read Message History, Create Public Threads, Send Messages in Threads
const PERMISSIONS = (1n << 10n) | (1n << 11n) | (1n << 16n) | (1n << 35n) | (1n << 38n);
// A bot shares no server with its owner, so it cannot be messaged until it joins one.
const REACH =
  " the bot to a server you are in, open its profile there and send it a message: it waits" +
  " under Connections in the web UI until you Allow it (or /discord allow <id>). In a channel" +
  " of that server anyone may mention it: it answers in a thread, reading only; in a channel" +
  " opened with /discord channel add, it writes code for the people you allowed.";
const NO_CONTENT =
  "no Message Content intent: in a thread, only a mention or a reply reaches the bot (turn it" +
  " on under Bot in the Developer Portal, then /discord off and on)";
const WORK_ONLY =
  "luxebots: in this channel I work only with the people the owner allowed; ask me in another channel.";
const ONE_AT_A_TIME = "luxebots: one question at a time: wait for my answer in your other thread";
const BUSY = "luxebots: busy with other questions: ask again in a minute";
const ALL_TODAY = "luxebots: that is all for today here; the owner of this bot can do more";
const GUEST_DAY = 20; // messages a guest may send a day
const GUESTS_DAY = 200; // messages all guests may send a day
const GUEST_TURNS = 3; // guest turns that run at once
const GUEST_IMAGES = 4; // images one guest message carries

/** A server channel as the bot knows it: a thread it opened (`ours`), and the channel it is in (itself when not a thread). */
type Place = { ours: boolean; parent: string };

export class DiscordChat extends ChatBridge<string> {
  private rest: RestApi | null;
  private readonly clock: () => number;

  protected readonly noBot =
    "Discord: no bot yet. Make one in the Discord developer portal (turn on its Message Content" +
    " intent so a thread goes on without a mention; no Interactions Endpoint URL needed), then" +
    " paste its token under Connections in the web UI (or type /discord token <it> there): the" +
    " reply has its invite link. Add" +
    REACH;
  protected readonly hello = null;

  /** The invite link (when known) and the steps: a new token's reply and the status carry them. */
  protected override get reach(): string {
    const link = this.file.link;
    return `${link ? `Invite link: ${link}\nOpen it and add` : "Add"}${REACH}`;
  }

  private readonly makeRest: (token: string) => RestApi;
  private readonly makeGateway: NonNullable<Parts["gateway"]>;
  private token: string;
  private readonly lives = new Map<string, Live>();
  private readonly dms = new Map<string, string>(); // user -> the chat of their DM
  private readonly places = new Map<string, Place>(); // a server channel, as far as the bot knows it
  // ponytail: in memory, so a restart gives the guests a new day; a file if it matters
  private day = 0; // the UTC day the counts below are of
  private readonly spent = new Map<string, number>(); // guest -> messages today
  private spentAll = 0; // messages of all guests today
  private readonly told = new Set<string>(); // guests told today that it is all
  private readonly guests = new Map<string, string>(); // chat of a guest's turn -> its guest
  private me = ""; // the bot's user id, once asked
  private intents = INTENTS; // without Message Content when the portal refused it

  constructor(root: string, hub: Hub, parts: Parts = {}) {
    super(root, hub, "discord", parts.secrets ?? Secrets.in(root), ["discord.token"]);
    this.makeRest = parts.rest ?? ((t) => new Rest(t));
    this.makeGateway = parts.gateway ?? ((t, on, intents) => new Gateway(t, intents, on));
    this.clock = parts.clock ?? (() => performance.now());
    this.token = this.start();
    this.rest = this.token ? this.makeRest(this.token) : null;
  }

  private api(): RestApi {
    if (this.rest === null) throw new Error("no bot");
    return this.rest;
  }

  protected get connected(): boolean {
    return this.rest !== null;
  }

  /** The last failure, and that a thread needs a mention while the Message Content intent is off. */
  override get error(): string {
    const e = super.error;
    if (this.intents & MESSAGE_CONTENT) return e;
    return e ? `${e}; ${NO_CONTENT}` : NO_CONTENT;
  }

  // -- in -------------------------------------------------------------------------------

  /** One Gateway session per token, until the token changes, the bot is off or `signal` aborts. */
  protected async serve(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      const rest = this.rest;
      if (!(rest && this.file.on)) {
        this.intents = INTENTS; // on again: the owner may have turned the intent on meanwhile
        await sleep(2000, signal);
        continue;
      }
      this.clear("gateway");
      const end = new AbortController();
      const abort = () => end.abort();
      signal.addEventListener("abort", abort);
      const gateway = this.makeGateway(
        this.token,
        (type, data) => this.event(type, data),
        this.intents,
      );
      const watch = setInterval(() => {
        if (this.rest !== rest || !this.file.on) end.abort();
        // a drop it is retrying shows in /discord while it lasts, unless a send failed meanwhile
        if (gateway.error) this.note("gateway", gateway.error);
        else this.clear("gateway");
      }, 500);
      try {
        await gateway.run(end.signal);
      } finally {
        clearInterval(watch);
        signal.removeEventListener("abort", abort);
        this.clear("gateway");
      }
      if (signal.aborted) return;
      if (gateway.error.endsWith(" 4014") && this.intents & MESSAGE_CONTENT) {
        this.intents &= ~MESSAGE_CONTENT; // not turned on in the portal: a mention still comes whole
        continue;
      }
      // the run ends for good only on abort or a fatal close: a wrong token, retrying cannot help
      if (gateway.error && !end.signal.aborted) {
        this.fail("gateway", gateway.error);
        while (this.rest === rest) await sleep(2000, signal);
      }
    }
  }

  /**
   * One Gateway event. A message failing is told to its chat, never stops the bot. An
   * interaction is not awaited: the Gateway hands events over one at a time, and Discord wants
   * its answer within 3 s, which a slow message ahead of it would use up.
   */
  async event(type: string, data: Json): Promise<void> {
    if (type === "INTERACTION_CREATE") {
      void this.interact(data);
      return;
    }
    if (type !== "MESSAGE_CREATE") return;
    const d = data as DMessage;
    if (d.author?.bot) return; // its own messages and other bots'
    const to: { at: string; seat?: Seat } | null = d.guild_id
      ? await this.asked(d)
      : { at: String(d.channel_id) };
    if (to === null) return;
    try {
      await this.message(d, to.at, to.seat);
    } catch (e) {
      await this.failed(e, async () => {
        await this.post(to.at, `failed: ${errorText(e)}`);
      });
    }
  }

  /**
   * Where a server's message is answered (`at`) and who asks there (`seat`): in the thread it
   * opens when it mentions the bot or replies to it, or in the thread the bot opened that it
   * was written in; null when it is not for the bot. A channel the owner opened for work takes
   * only allowed users, as members; anywhere else, everyone is a guest. Never throws: what
   * fails is recorded.
   */
  private async asked(m: DMessage): Promise<{ at: string; seat: Seat } | null> {
    if ((m.type ?? 0) !== 0 && m.type !== 19) return null; // a thread opened, a pin: Discord's own
    if (!m.content && !m.attachments?.length) return null; // no Message Content intent: words unseen
    try {
      const me = await this.myId();
      const channel = String(m.channel_id);
      const called =
        (m.mentions ?? []).some((u) => String(u.id) === me) ||
        String(m.referenced_message?.author?.id ?? "") === me;
      const here = await this.place(channel);
      if (!(called || here.ours)) return null;
      const work = this.file.channels.includes(here.parent);
      if (work && !this.allowed(String(m.author?.id ?? ""))) {
        if (called) await this.post(channel, WORK_ONLY);
        return null;
      }
      const at = here.ours ? channel : await this.thread(m, channel, here.parent);
      return { at, seat: work ? "member" : "guest" };
    } catch (e) {
      this.fail("event", errorText(e));
      return null;
    }
  }

  /** The bot's user id, asked once. */
  private async myId(): Promise<string> {
    if (!this.me) this.me = String(((await this.api().call("GET", "/users/@me")) as DUser).id);
    return this.me;
  }

  /** What `channel` is: a thread this bot opened, and the channel it is in (asked of Discord once: a restart forgets; a failed lookup is not kept). */
  private async place(channel: string): Promise<Place> {
    let p = this.places.get(channel);
    if (p === undefined) {
      const c = (await this.api().call("GET", `/channels/${channel}`)) as {
        type?: number;
        owner_id?: string;
        parent_id?: string | null;
      };
      const thread = c.type === 10 || c.type === 11 || c.type === 12;
      p = thread
        ? { ours: String(c.owner_id ?? "") === this.me, parent: String(c.parent_id ?? "") }
        : { ours: false, parent: channel };
      this.places.set(channel, p);
    }
    return p;
  }

  /** The thread a question opens on its message; where it is when Discord opens none there (a thread already). */
  private async thread(m: DMessage, channel: string, parent: string): Promise<string> {
    const name = this.words(m).split("\n")[0].slice(0, 80) || "question";
    try {
      const t = (await this.api().call("POST", `/channels/${channel}/messages/${m.id}/threads`, {
        name,
        auto_archive_duration: 1440,
      })) as { id: string };
      this.places.set(String(t.id), { ours: true, parent });
      return String(t.id);
    } catch (e) {
      if (!isOSError(e)) throw e;
      return channel;
    }
  }

  /** What a message says, without the bot's mention. */
  private words(m: DMessage): string {
    const text = m.content ?? "";
    return m.guild_id
      ? text.replace(/<@!?(\d+)>/g, (t, id) => (id === this.me ? "" : t)).trim()
      : text;
  }

  /** One interaction, answered; a failure is recorded, never thrown. */
  async interact(d: Json): Promise<void> {
    try {
      await this.interaction(d as Interaction);
    } catch (e) {
      this.fail("event", errorText(e));
    }
  }

  /** A message, answered in `channel`: a DM, or a server's thread, where its author has a `seat`. */
  private async message(m: DMessage, channel: string, seat?: Seat): Promise<void> {
    const author = m.author as DUser;
    if (seat === "guest") {
      const said = this.guestLimit(String(author.id), this.prefix + channel);
      if (said !== null) {
        if (said) await this.post(channel, said);
        return;
      }
    }
    await this.receive({
      user: String(author.id),
      who: String(author.global_name || author.username || author.id),
      chat: this.prefix + channel,
      text: this.words(m),
      seat,
      images: async (): Promise<Image[]> => {
        const out: Image[] = [];
        const most = seat === "guest" ? GUEST_IMAGES : Number.POSITIVE_INFINITY;
        for (const a of m.attachments ?? []) {
          if (out.length >= most) break;
          const media_type = asImageType(String(a.content_type ?? "").split(";")[0]);
          if (media_type === null || (a.size ?? 0) > MAX_IMAGE_BYTES) continue;
          const raw = await this.api().download(a.url, undefined, MAX_IMAGE_BYTES);
          out.push({ media_type, data: Buffer.from(raw).toString("base64") });
        }
        return out;
      },
      reply: async (text) => {
        await this.post(channel, text);
      },
    });
  }

  /** True while the chat's turn runs. */
  private running(chat: string): boolean {
    return this.outs.get(chat)?.turn?.done === false;
  }

  /**
   * What a guest's message spends: null when it goes on (a message in a running thread, or a
   * question that may start a turn), else what to say: "" for nothing. A guest has 20 messages a
   * day and all guests 200 (UTC); one thread with a running turn at a time; 3 turns at once.
   */
  private guestLimit(user: string, chat: string): string | null {
    const day = Math.floor(Date.now() / 86_400_000);
    if (day !== this.day) {
      this.day = day;
      this.spent.clear();
      this.spentAll = 0;
      this.told.clear();
    }
    const mine = this.spent.get(user) ?? 0;
    if (mine >= GUEST_DAY || this.spentAll >= GUESTS_DAY) {
      if (this.told.has(user)) return "";
      this.told.add(user);
      return ALL_TODAY;
    }
    this.spent.set(user, mine + 1);
    this.spentAll++;
    if (this.running(chat)) return null;
    let turns = 0;
    for (const [other, who] of [...this.guests]) {
      if (!this.running(other)) {
        this.guests.delete(other);
        continue;
      }
      turns++;
      if (who === user) return ONE_AT_A_TIME;
    }
    if (turns >= GUEST_TURNS) return BUSY;
    this.guests.set(chat, user);
    return null;
  }

  /** The one answer an interaction takes (type: 6 defer, 7 update, 9 modal, 4 message). */
  private answer(d: Interaction, type: number, data?: Json): Promise<Json | undefined> {
    return this.api().call("POST", `/interactions/${d.id}/${d.token}/callback`, { type, data });
  }

  /** Before a restart (or a slip long forgotten): said to the user alone, and the buttons go. */
  private async restart(d: Interaction): Promise<void> {
    await this.answer(d, 4, { content: RESTART, flags: 64 });
    if (d.message?.id) {
      await this.edit(String(d.channel_id), String(d.message.id), d.message.content ?? "", []);
    }
  }

  /**
   * True when the slip `key` is no longer there, after the one answer that says so: `ackType` if
   * the key was answered already (7 also takes the buttons off), the restart notice if it never was.
   */
  private async stale(d: Interaction, key: string, ackType: number): Promise<boolean> {
    const verdict = this.press(key);
    if (verdict === "live") return false;
    if (verdict === "answered") {
      await this.answer(d, ackType, ackType === 7 ? { components: [] } : undefined);
    } else {
      await this.restart(d);
    }
    return true;
  }

  private async interaction(d: Interaction): Promise<void> {
    if (d.guild_id) {
      await this.serverPress(d);
      return;
    }
    const user = String(d.user?.id ?? d.member?.user?.id ?? "");
    if (!this.allowed(user)) {
      await this.answer(d, 4, { content: "not allowed", flags: 64 });
      return;
    }
    const id = d.data?.custom_id ?? "";
    if (!this.owns(user) && (verbOf(id) !== null || (d.type === 5 && id.startsWith("why")))) {
      await this.answer(d, 4, { content: OWNER_ANSWERS, flags: 64 }); // the slip stays
      return;
    }
    if (d.type === 3) await this.button(d, id);
    else if (d.type === 5 && id.startsWith("why")) await this.modal(d, id.slice(3));
    else await this.answer(d, 6); // every interaction gets one answer
  }

  /**
   * A button in a server's thread: Stop, pressed by anyone there (by an allowed user in a
   * channel opened for work); a slip's button, refused: only the owner answers, in the web UI.
   */
  private async serverPress(d: Interaction): Promise<void> {
    const id = d.data?.custom_id ?? "";
    if (id !== "stop") {
      if (verbOf(id) !== null) await this.answer(d, 4, { content: OWNER_ANSWERS, flags: 64 });
      else await this.answer(d, 6);
      return;
    }
    await this.answer(d, 6);
    const channel = String(d.channel_id);
    if (!this.outs.get(this.prefix + channel)?.turn) return; // nothing runs there
    const work = this.file.channels.includes((await this.place(channel)).parent);
    if (!work || this.allowed(String(d.member?.user?.id ?? d.user?.id ?? ""))) {
      this.stop(this.prefix + channel);
    }
  }

  /** A button: Stop, Approve, or Reject (opens the modal that asks why). */
  private async button(d: Interaction, id: string): Promise<void> {
    const key = id.slice(1);
    const verb = verbOf(id);
    if (id === "stop") {
      await this.answer(d, 6);
      this.stop(this.prefix + String(d.channel_id));
    } else if (verb !== null && verb !== "reject") {
      if (await this.stale(d, key, 7)) return;
      await this.answer(d, 7, { components: [] }); // a failed answer leaves the slip to try again
      const slip = this.takeSlip(key);
      if (slip === undefined) return; // another click decided it meanwhile
      this.markAnswered(key);
      await this.decide(slip[0], slip[1], slip[2], verb);
    } else if (verb === "reject") {
      if (await this.stale(d, key, 7)) return;
      const ask = this.slip(key)?.[2];
      await this.answer(d, 9, {
        custom_id: `why${key}`,
        title: `Reject ${this.target(ask)}`,
        components: [
          {
            type: 1,
            components: [
              {
                type: 4,
                custom_id: "why",
                style: 2,
                label: "What should change?",
                required: true,
              },
            ],
          },
        ],
      });
    } else {
      await this.answer(d, 6);
    }
  }

  /** The modal's submit: the reason to reject the slip `key` with. */
  private async modal(d: Interaction, key: string): Promise<void> {
    if (this.press(key) === "answered") {
      // the reason that was typed would be lost without a word: say so, to the user alone
      await this.answer(d, 4, { content: STALE, flags: 64 });
      return;
    }
    if (await this.stale(d, key, 6)) return;
    const reason = d.data?.components?.[0]?.components?.[0]?.value ?? "";
    const refused = this.refused(reason); // a key must not reach the log or the coder's prompt
    if (refused) {
      await this.answer(d, 4, { content: refused, flags: 64 }); // the slip and its buttons stay
      return;
    }
    await this.answer(d, 7, { components: [] }); // a failed answer leaves the slip to try again
    const slip = this.takeSlip(key);
    if (slip === undefined) return; // another submit decided it meanwhile
    this.markAnswered(key);
    await this.decide(slip[0], slip[1], slip[2], "reject", reason);
  }

  // -- out ------------------------------------------------------------------------------

  protected readonly limit = LIMIT;

  private async post(
    channel: string,
    content: string,
    components?: Json[],
  ): Promise<{ id: string }> {
    return (await this.api().call("POST", `/channels/${channel}/messages`, {
      content,
      allowed_mentions: NO_MENTION,
      ...(components ? { components } : {}),
    })) as { id: string };
  }

  private edit(
    channel: string,
    id: string,
    content: string,
    components: Json[],
  ): Promise<Json | undefined> {
    return this.api().call("PATCH", `/channels/${channel}/messages/${id}`, {
      content,
      allowed_mentions: NO_MENTION,
      components,
    });
  }

  private channel(chat: string): string {
    return chat.slice(this.prefix.length);
  }

  /** The text edits the live message into it (no button) and the live message is forgotten. */
  protected async sendText(chat: string, text: string): Promise<void> {
    const live = this.lives.get(chat);
    this.lives.delete(chat);
    if (live !== undefined) {
      try {
        await this.edit(this.channel(chat), live.id, text, []);
        return;
      } catch (e) {
        if (!isOSError(e)) throw e;
        // the live message is gone: a new one
      }
    }
    await this.post(this.channel(chat), text);
  }

  protected async writing(
    chat: string,
    _slipNext: boolean,
    tail: string,
    running: boolean,
  ): Promise<void> {
    const live = this.lives.get(chat);
    const now = this.clock();
    try {
      if (running && tail !== "") {
        if (live === undefined) {
          const m = await this.post(this.channel(chat), tail, STOP);
          this.lives.set(chat, { id: m.id, text: tail, at: now });
        } else if (tail !== live.text && now - live.at >= EDIT_EVERY) {
          await this.edit(this.channel(chat), live.id, tail, STOP);
          live.at = now; // after it went: a failed edit is tried again with the next flush
          live.text = tail;
        }
      } else if (live !== undefined) {
        // nothing left to show (the turn ended, or a slip is next): the message as it stands
        this.lives.delete(chat);
        await this.edit(this.channel(chat), live.id, live.text, []);
      }
    } catch (e) {
      // a preview: the messages themselves come later
      if (!isOSError(e)) throw e;
      this.fail("send", errorText(e));
    }
  }

  protected async sendSlip(
    chat: string,
    parts: string[],
    _key: string,
    choices: Choice[],
  ): Promise<void> {
    const style = { approve: 3, chat: 2, reject: 4, deny: 4 };
    const buttons = [
      {
        type: 1,
        components: choices.map((c) => ({
          type: 2,
          style: style[c.verb],
          label: c.label,
          custom_id: c.id,
        })),
      },
    ];
    const last = parts.pop() as string;
    for (const part of parts) await this.post(this.channel(chat), part);
    await this.post(this.channel(chat), last, buttons);
  }

  /** A DM is opened once, then remembered. */
  protected async reportChat(user: string): Promise<string> {
    let chat = this.dms.get(user);
    if (chat === undefined) {
      const dm = (await this.api().call("POST", "/users/@me/channels", {
        recipient_id: user,
      })) as { id: string };
      chat = this.prefix + String(dm.id);
      this.dms.set(user, chat);
    }
    return chat;
  }

  // -- /discord -------------------------------------------------------------------------

  /** `/discord channel add|remove <channel id>` opens a server channel for work or closes it; the rest is the base's. */
  override async command(arg: string): Promise<string> {
    const w = arg.split(/\s+/).filter(Boolean);
    if (w[0] === "channel" && (w[1] === "add" || w[1] === "remove") && w.length === 3) {
      if (!DIGITS.test(w[2])) return "a channel id is digits: Copy Channel ID in Discord";
      this.file.channel(w[2], w[1] === "add");
      return this.opened();
    }
    const said = await super.command(arg);
    if (said.startsWith("usage:")) return `${said} or /discord channel add|remove <channel id>`;
    return w.length === 0 && this.connected ? `${said}\n${this.opened()}` : said;
  }

  /** The channels open for work, as `/discord` says them. */
  private opened(): string {
    const ids = this.file.channels;
    return ids.length > 0
      ? `work channels (allowed users have code written there): ${ids.join(", ")}`
      : "no work channel yet (/discord channel add <channel id>): in a server, the bot only reads";
  }

  protected parseUser(text: string): string | null {
    return DIGITS.test(text) ? text : null; // a snowflake stays a string
  }

  protected async connect(token: string): Promise<{ name: string; link: string }> {
    const rest = this.makeRest(token);
    const me = (await rest.call("GET", "/users/@me")) as DUser & { username: string };
    this.rest = rest;
    this.dms.clear(); // a DM channel belongs to one bot: the new token opens its own
    this.lives.clear();
    this.places.clear();
    this.me = String(me.id);
    this.intents = INTENTS;
    this.token = token;
    let link = ""; // the token is good: the steps come without the link when this fails
    try {
      const { id: app } = (await rest.call("GET", "/applications/@me")) as { id: string };
      link = `https://discord.com/oauth2/authorize?client_id=${app}&scope=bot&permissions=${PERMISSIONS}`;
    } catch (e) {
      if (!isOSError(e)) throw e;
    }
    return { name: me.username, link };
  }

  protected drop(): void {
    this.rest = null;
    this.dms.clear();
    this.lives.clear();
    this.places.clear();
    this.me = "";
    this.token = "";
  }
}
