/**
 * Discord as a chat window, like Telegram's: a DM with the bot is a lobby chat
 * (`discord:<channel id>`). What its user types is a turn, a steer of the developer at work or
 * a `/` command; the chat's turns, the features it set off and their gate slips (Approve /
 * Reject buttons) come back, the unfinished tail of a running turn in a live message with a
 * Stop button. The inbox digest and the routines' reports go to every allowed user's DM.
 * What does not depend on Discord is `ChatBridge`'s.
 *
 * Personal install only, DMs only (no guild channel, no slash command registered with Discord).
 * Messages come over the Gateway. `<home>/discord.json` = token, on/off, allowed user ids (as
 * strings: snowflakes pass JS's safe integers), reports on/off. The token is set in the web UI
 * (Connections, or `/discord token` typed in its composer), never typed in Discord and refused on
 * the VS Code path.
 */
import { sleep } from "../aio.ts";
import { errorText, isOSError, type Json, pieces } from "../compat.ts";
import { DIRECT_MESSAGES, Gateway, LIMIT, Rest } from "../discord.ts";
import type { Image } from "../domain.ts";
import { ChatBridge, DIGITS, type Hub, type Out } from "./chat_bridge.ts";

export const PREFIX = "discord:";
const EDIT_EVERY = 1500; // ms: the live message is edited at most this often (Discord rate limits)
const RESTART =
  "This slip is from before a restart: /approve <feature> or /reject <feature> <what to change>.";

/** What the bridge needs of the REST client (tests pass a fake). */
export interface RestApi {
  call(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<Json>;
  download(url: string, signal?: AbortSignal): Promise<Uint8Array>;
}

/** What the bridge needs of the Gateway (tests pass a fake that feeds events). */
export interface GatewayApi {
  error: string;
  run(signal: AbortSignal): Promise<void>;
}

interface Parts {
  rest?: (token: string) => RestApi;
  gateway?: (token: string, onEvent: (type: string, data: Json) => Promise<void>) => GatewayApi;
  /** Milliseconds, for the edit rate; tests move it. */
  clock?: () => number;
}

// What is read of Discord's payloads. Aliases, not interfaces: `Json` payloads cast to them.
type DUser = { id: string; username?: string; global_name?: string | null; bot?: boolean };
type DMessage = {
  channel_id: string;
  guild_id?: string;
  content?: string;
  author?: DUser;
  attachments?: { url: string; content_type?: string }[];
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
// A bot shares no server with its owner, so it cannot be messaged until it joins one.
const REACH =
  " the bot to a server you are in (it needs no permissions), open its profile there and send it" +
  " a message: it waits under Connections in the web UI until you Allow it (or /discord allow <id>).";

export class DiscordChat extends ChatBridge<string> {
  private rest: RestApi | null;
  private readonly clock: () => number;

  protected readonly noBot =
    "Discord: no bot yet. Make one in the Discord developer portal (no privileged intent and no" +
    " Interactions Endpoint URL needed), then paste its token under Connections in the web" +
    " UI (or type /discord token <it> there): the reply has its invite link." +
    " Add" +
    REACH;
  protected readonly hello = null;

  /** The invite link (when known) and the steps: a new token's reply and the status carry them. */
  protected override get reach(): string {
    const link = this.config.link;
    return `${link ? `Invite link: ${link}\nOpen it and add` : "Add"}${REACH}`;
  }

  private readonly makeRest: (token: string) => RestApi;
  private readonly makeGateway: NonNullable<Parts["gateway"]>;
  private token: string;
  private readonly lives = new Map<string, Live>();
  private readonly dms = new Map<string, string>(); // user -> the chat of their DM
  private readonly taken = new Set<string>(); // slip keys already answered

  constructor(root: string, hub: Hub, parts: Parts = {}) {
    super(root, hub, "discord");
    this.makeRest = parts.rest ?? ((t) => new Rest(t));
    this.makeGateway = parts.gateway ?? ((t, on) => new Gateway(t, DIRECT_MESSAGES, on));
    this.clock = parts.clock ?? (() => performance.now());
    this.token = this.config.token;
    this.rest = this.token ? this.makeRest(this.token) : null;
  }

  private api(): RestApi {
    if (this.rest === null) throw new Error("no bot");
    return this.rest;
  }

  protected get connected(): boolean {
    return this.rest !== null;
  }

  // -- in -------------------------------------------------------------------------------

  /** One Gateway session per token, until the token changes, the bot is off or `signal` aborts. */
  protected async serve(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      const rest = this.rest;
      if (!(rest && this.config.on)) {
        await sleep(2000, signal);
        continue;
      }
      if (this.error.startsWith("gateway")) this.error = "";
      const end = new AbortController();
      const abort = () => end.abort();
      signal.addEventListener("abort", abort);
      const gateway = this.makeGateway(this.token, (type, data) => this.event(type, data));
      const watch = setInterval(() => {
        if (this.rest !== rest || !this.config.on) end.abort();
        // a drop it is retrying shows in /discord while it lasts
        const live = gateway.error ? `gateway: ${gateway.error}` : "";
        if (live || this.error.startsWith("gateway")) this.error = live;
      }, 500);
      try {
        await gateway.run(end.signal);
      } finally {
        clearInterval(watch);
        signal.removeEventListener("abort", abort);
        if (this.error.startsWith("gateway")) this.error = "";
      }
      if (signal.aborted) return;
      // the run ends for good only on abort or a fatal close: a wrong token, retrying cannot help
      if (gateway.error && !end.signal.aborted) {
        this.error = `gateway: ${gateway.error}`;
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
    const d = data as DMessage;
    if (type !== "MESSAGE_CREATE" || d.guild_id) return; // DMs only
    try {
      await this.message(d);
    } catch (e) {
      this.error = `event: ${errorText(e)}`;
      if (d.channel_id) {
        try {
          await this.post(String(d.channel_id), `failed: ${errorText(e)}`);
        } catch {
          // the chat cannot be told either
        }
      }
    }
  }

  /** One interaction, answered; a failure is recorded, never thrown. */
  async interact(d: Json): Promise<void> {
    try {
      await this.interaction(d as Interaction);
    } catch (e) {
      this.error = `event: ${errorText(e)}`;
    }
  }

  private async message(m: DMessage): Promise<void> {
    if (m.author?.bot) return; // its own messages and other bots'
    const author = m.author as DUser;
    await this.receive({
      user: String(author.id),
      who: String(author.global_name || author.username || author.id),
      chat: PREFIX + String(m.channel_id),
      text: m.content ?? "",
      images: async (): Promise<Image[]> => {
        const out: Image[] = [];
        for (const a of m.attachments ?? []) {
          if (!String(a.content_type ?? "").startsWith("image/")) continue;
          const raw = await this.api().download(a.url);
          out.push({
            media_type: String(a.content_type).split(";")[0],
            data: Buffer.from(raw).toString("base64"),
          });
        }
        return out;
      },
      reply: async (text) => {
        await this.post(String(m.channel_id), text);
      },
    });
  }

  /** The one answer an interaction takes (type: 6 defer, 7 update, 9 modal, 4 message). */
  private answer(d: Interaction, type: number, data?: Json): Promise<Json> {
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
    if (this.slip(key) !== undefined) return false;
    if (this.taken.has(key)) {
      await this.answer(d, ackType, ackType === 7 ? { components: [] } : undefined);
    } else {
      await this.restart(d);
    }
    return true;
  }

  private async interaction(d: Interaction): Promise<void> {
    if (d.guild_id) {
      await this.answer(d, 6); // DMs only: nothing runs, but Discord is answered
      return;
    }
    const user = String(d.user?.id ?? d.member?.user?.id ?? "");
    if (!this.config.allow.includes(user)) {
      await this.answer(d, 4, { content: "not allowed", flags: 64 });
      return;
    }
    const id = d.data?.custom_id ?? "";
    if (d.type === 3) await this.button(d, id);
    else if (d.type === 5 && id.startsWith("why")) await this.modal(d, id.slice(3));
    else await this.answer(d, 6); // every interaction gets one answer
  }

  /** A button: Stop, Approve, or Reject (opens the modal that asks why). */
  private async button(d: Interaction, id: string): Promise<void> {
    const key = id.slice(1);
    if (id === "stop") {
      await this.answer(d, 6);
      this.stop(PREFIX + String(d.channel_id));
    } else if (id[0] === "a") {
      if (await this.stale(d, key, 7)) return;
      await this.answer(d, 7, { components: [] }); // a failed answer leaves the slip to try again
      const slip = this.takeSlip(key);
      if (slip === undefined) return; // another click decided it meanwhile
      this.taken.add(key);
      await this.decide(slip[0], slip[1], slip[2], true, "");
    } else if (id[0] === "r") {
      if (await this.stale(d, key, 7)) return;
      const gate = this.slip(key)?.[2].gate;
      await this.answer(d, 9, {
        custom_id: `why${key}`,
        title: `Reject the ${gate}`,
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
    this.taken.add(key);
    await this.decide(slip[0], slip[1], slip[2], false, reason);
  }

  // -- out ------------------------------------------------------------------------------

  protected split(text: string): string[] {
    return pieces(text, LIMIT);
  }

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

  private edit(channel: string, id: string, content: string, components: Json[]): Promise<Json> {
    return this.api().call("PATCH", `/channels/${channel}/messages/${id}`, {
      content,
      allowed_mentions: NO_MENTION,
      components,
    });
  }

  private channel(chat: string): string {
    return chat.slice(PREFIX.length);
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

  protected async writing(chat: string, _out: Out, tail: string, running: boolean): Promise<void> {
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
      this.error = `send: ${errorText(e)}`;
    }
  }

  protected async sendSlip(chat: string, parts: string[], key: string): Promise<void> {
    const buttons = [
      {
        type: 1,
        components: [
          { type: 2, style: 3, label: "Approve", custom_id: `a${key}` },
          { type: 2, style: 4, label: "Reject", custom_id: `r${key}` },
        ],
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
      chat = PREFIX + String(dm.id);
      this.dms.set(user, chat);
    }
    return chat;
  }

  // -- /discord -------------------------------------------------------------------------

  protected parseUser(text: string): string | null {
    return DIGITS.test(text) ? text : null; // a snowflake stays a string
  }

  protected async connect(token: string): Promise<{ name: string; link: string }> {
    const rest = this.makeRest(token);
    const me = (await rest.call("GET", "/users/@me")) as { username: string };
    this.rest = rest;
    this.token = token;
    let link = ""; // the token is good: the steps come without the link when this fails
    try {
      const { id: app } = (await rest.call("GET", "/applications/@me")) as { id: string };
      link = `https://discord.com/oauth2/authorize?client_id=${app}&scope=bot&permissions=0`;
    } catch (e) {
      if (!isOSError(e)) throw e;
    }
    return { name: me.username, link };
  }

  protected drop(): void {
    this.rest = null;
    this.token = "";
  }
}
