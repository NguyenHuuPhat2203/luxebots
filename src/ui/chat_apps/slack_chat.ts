/**
 * Slack as a chat window, like Discord's: a DM with the bot is a lobby chat (`slack:<channel
 * id>`, a DM's id starts with `D`). What its user types is a turn, a steer of the developer at
 * work or a command; the chat's turns, the features it set off and their gate slips (Approve /
 * Reject buttons) come back, the unfinished tail of a running turn in a live message with a Stop
 * button. The inbox digest and the routines' reports go to the owner's DM only.
 * What does not depend on Slack is `ChatBridge`'s.
 *
 * Personal install only, DMs only (no channel, thread or mention). Everything comes over Socket
 * Mode: messages, the `/lux` slash command and the clicks on buttons. Slack keeps every message
 * that starts with `/` for its own commands, so luxebots' commands go through `/lux <command>`
 * (typed in the DM, `/lux approve f1` is `/approve f1`; `/lux` alone is `/help`).
 * `<home>/slack.json` = both tokens (the app-level `xapp-` one and the bot's `xoxb-` one, one
 * space between), on/off, allowed user ids, reports on/off. The tokens are set in the web UI
 * (Connections, or `/slack token` typed in its composer), never typed in Slack and refused on the
 * VS Code path.
 */

import { asImageType, type Image } from "../../core/domain.ts";
import { Secrets } from "../../core/secrets.ts";
import { LIMIT, Socket, Web } from "../../integrations/slack_bot.ts";
import { sleep } from "../../std/aio.ts";
import { errorText, isOSError, type Json, OSError } from "../../std/compat.ts";
import {
  ChatBridge,
  type Choice,
  type Hub,
  MAX_IMAGE_BYTES,
  OWNER_ANSWERS,
  RESTART as RESTARTED,
  STALE,
  verbOf,
} from "./chat_bridge.ts";

const EDIT_EVERY = 1500; // ms: the live message is edited at most this often (Slack rate limits)

/** What the bridge needs of the Web API client (tests pass a fake). */
export interface WebApi {
  call(method: string, params?: Json, signal?: AbortSignal): Promise<Json>;
  download(url: string, signal?: AbortSignal): Promise<Uint8Array>;
  /** A private answer to a slash command through its `response_url`. */
  respond(url: string, body: Json, signal?: AbortSignal): Promise<void>;
}

/** What the bridge needs of Socket Mode (tests pass a fake that feeds envelopes). */
export interface SocketApi {
  readonly error: string;
  run(signal: AbortSignal): Promise<void>;
}

interface Parts {
  web?: (token: string) => WebApi;
  socket?: (token: string, onEvent: (type: string, payload: Json) => Json | undefined) => SocketApi;
  /** Milliseconds, for the edit rate; tests move it. */
  clock?: () => number;
  /** where the tokens are kept; default: the store of the home the bridge is built over */
  secrets?: Secrets;
}

// What is read of Slack's payloads. Aliases, not interfaces: `Json` payloads cast to them.
type SFile = { mimetype?: string; size?: number; url_private_download?: string };
type SMessage = {
  type?: string;
  channel?: string;
  channel_type?: string;
  user?: string;
  bot_id?: string;
  subtype?: string;
  text?: string;
  files?: SFile[];
};
type Slash = { channel_id?: string; user_id?: string; text?: string; response_url?: string };
type Interactive = {
  type?: string;
  trigger_id?: string;
  user?: { id?: string };
  channel?: { id?: string };
  container?: { channel_id?: string; message_ts?: string };
  message?: { ts?: string; text?: string };
  actions?: { action_id?: string }[];
  view?: {
    callback_id?: string;
    private_metadata?: string;
    state?: { values?: Record<string, Record<string, { value?: string | null }>> };
  };
};

/** The message a running turn is shown in: its text as last sent, and when. */
interface Live {
  ts: string;
  text: string;
  at: number;
}

/** Where a slip's message is and what it says: Approve and Reject edit it to take the buttons off. */
interface Posted {
  channel: string;
  ts: string;
  text: string;
}

// Slack keeps a message that starts with `/` for itself: the commands of the notice go through /lux
const RESTART = RESTARTED.replace("/approve", "/lux approve").replace("/reject", "/lux reject");
const STALE_HERE = STALE.replace("/approve", "/lux approve").replace("/reject", "/lux reject");
const NOT_A_DM = "use /lux in a direct message with the bot";
const text = (t: string) => ({ type: "plain_text", text: t });
const STOP = [
  { type: "actions", elements: [{ type: "button", text: text("Stop"), action_id: "stop" }] },
];

/** The tokens in a `token` word list, whatever the order: the app-level and the bot's. */
function pair(words: string): { app: string; bot: string } | null {
  const w = words.split(/\s+/);
  const app = w.find((x) => x.startsWith("xapp-"));
  const bot = w.find((x) => x.startsWith("xoxb-"));
  return app && bot ? { app, bot } : null;
}

/** What a person typed, as Slack escaped it: `&lt;`, `<https://x|label>`, `<@U1>`, `<!here>`. */
function typed(t: string): string {
  return t
    .replace(/<([^<>|]+)(?:\|([^<>]*))?>/g, (_, target: string, label?: string) =>
      target[0] === "#" && label ? `#${label}` : target[0] === "!" ? `@${target.slice(1)}` : target,
    )
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

export class SlackChat extends ChatBridge<string> {
  private web: WebApi | null;
  private readonly clock: () => number;
  protected override readonly tokenWords = 2;

  protected override tokenValues(token: string): Record<string, string> {
    const tokens = pair(token);
    return tokens ? { "slack.app_token": tokens.app, "slack.bot_token": tokens.bot } : {};
  }

  protected readonly noBot =
    "Slack: no bot yet. Make a Slack app from docs/slack-app-manifest.json (api.slack.com/apps," +
    " Create New App, From a manifest), install it to your workspace and make an app-level token" +
    " with the connections:write scope. Then paste both tokens (xapp-… and xoxb-…) under" +
    " Connections in the web UI (or type /slack token <xapp-…> <xoxb-…> there): the reply has the" +
    " link to the bot.";
  protected readonly hello = null;

  /** The link to the bot (when known) and the steps: a new token's reply and the status carry them. */
  protected override get reach(): string {
    const link = this.file.link;
    return (
      `${link ? `Open ${link}, or find the bot under Apps in Slack, and` : "Find the bot under Apps in Slack and"}` +
      " send it a message in its Messages tab: it waits under Connections in the web UI until you" +
      " Allow it (or /slack allow <member id>, from More in your Slack profile). Commands go through" +
      " /lux (/lux help)."
    );
  }

  private readonly makeWeb: (token: string) => WebApi;
  private readonly makeSocket: NonNullable<Parts["socket"]>;
  private token: string;
  private botId = ""; // the bot the tokens belong to (`auth.test`): its slips outlive a reconnect
  private readonly lives = new Map<string, Live>();
  private readonly dms = new Map<string, string>(); // user -> the chat of their DM
  private readonly names = new Map<string, string>(); // user -> the name Slack gave
  protected readonly posted = new Map<string, Posted>(); // slip key -> its message, until it is decided
  /** The work an envelope started (the ack goes out first, Slack waits 3 s): tests wait for it. */
  protected readonly pending = new Set<Promise<void>>();
  private tail: Promise<void> = Promise.resolve(); // messages and commands run one at a time, in order

  constructor(root: string, hub: Hub, parts: Parts = {}) {
    super(root, hub, "slack", parts.secrets ?? Secrets.in(root), [
      "slack.app_token",
      "slack.bot_token",
    ]);
    this.makeWeb = parts.web ?? ((t) => new Web(t));
    this.makeSocket = parts.socket ?? ((t, on) => new Socket(t, on));
    this.clock = parts.clock ?? (() => performance.now());
    this.token = this.start();
    const tokens = pair(this.token);
    this.web = tokens ? this.makeWeb(tokens.bot) : null;
  }

  private api(): WebApi {
    if (this.web === null) throw new Error("no bot");
    return this.web;
  }

  protected get connected(): boolean {
    return this.web !== null;
  }

  // -- in -------------------------------------------------------------------------------

  /** One Socket Mode session per token pair, until the token changes, the bot is off or `signal` aborts. */
  protected async serve(signal: AbortSignal): Promise<void> {
    while (!signal.aborted) {
      const web = this.web;
      const tokens = pair(this.token);
      if (!(web && tokens && this.file.on)) {
        await sleep(2000, signal);
        continue;
      }
      this.clear("gateway");
      const end = new AbortController();
      const abort = () => end.abort();
      signal.addEventListener("abort", abort);
      const socket = this.makeSocket(tokens.app, (type, payload) => this.event(type, payload));
      const watch = setInterval(() => {
        if (this.web !== web || !this.file.on) end.abort();
        // a drop it is retrying shows in /slack while it lasts, unless a send failed meanwhile
        if (socket.error) this.note("gateway", socket.error);
        else this.clear("gateway");
      }, 500);
      try {
        await socket.run(end.signal);
      } finally {
        clearInterval(watch);
        signal.removeEventListener("abort", abort);
        this.clear("gateway");
      }
      if (signal.aborted) return;
      // the run ends for good only on abort or a refused token, which retrying cannot help
      if (socket.error && !end.signal.aborted) {
        this.fail("gateway", socket.error);
        while (this.web === web) await sleep(2000, signal);
      }
    }
  }

  /** As the base's, and the slip's message is forgotten too. */
  protected override markAnswered(key: string): void {
    this.posted.delete(key);
    super.markAnswered(key);
  }

  /**
   * One envelope of Socket Mode, answered at once: the return value rides in the ack (a slash
   * command's private reply, a modal's field errors). The work starts here and is not waited
   * for, since Slack wants the ack within 3 s: messages and commands queue in order, a click
   * runs now (its `trigger_id` is good for 3 s too).
   */
  event(type: string, payload: Json): Json | undefined {
    try {
      if (type === "events_api") {
        this.ordered(() => this.message((payload.event ?? {}) as SMessage));
      } else if (type === "slash_commands") {
        return this.lux(payload as Slash);
      } else if (type === "interactive") {
        return this.interactive(payload as Interactive);
      }
    } catch (e) {
      this.fail("event", errorText(e)); // shows in /slack; Slack still gets its ack
    }
    return undefined;
  }

  private ordered(work: () => Promise<void>): void {
    const run = this.tail.then(work);
    this.tail = run.catch(() => {});
    this.track(run);
  }

  private now(work: () => Promise<void>): void {
    this.track(work());
  }

  /** A click's failure is recorded, never thrown. */
  private track(run: Promise<void>): void {
    const done = run.catch((e) => this.fail("event", errorText(e)));
    this.pending.add(done);
    done.then(() => this.pending.delete(done));
  }

  /** A message of a DM, for an allowed user or a stranger; a bot's, a channel's and an edit are not for us. */
  private async message(m: SMessage): Promise<void> {
    if (m.type !== "message" || m.channel_type !== "im" || m.bot_id || !m.user || !m.channel)
      return;
    if (m.subtype && m.subtype !== "file_share") return;
    this.dms.set(m.user, this.prefix + m.channel); // a message in a DM is that user's DM with the bot
    await this.hear(m.user, m.channel, m.text ?? "", m.files ?? []);
  }

  /**
   * `/lux <command>`: the command as typed in the user's DM with the bot. Slack sends it from any
   * channel and any DM, even one between two people the bot is not in: outside a DM the ack says
   * so; a DM that is not the bot's is answered through `response_url` once it is known not to be
   * (the user's DM with the bot is the one `reportChat` knows). Nothing runs in either case.
   */
  private lux(s: Slash): Json | undefined {
    const channel = s.channel_id ?? "";
    const user = s.user_id;
    if (!channel.startsWith("D") || !user) return { response_type: "ephemeral", text: NOT_A_DM };
    const said = (s.text ?? "").trim().replace(/^\/+/, ""); // `hear` unescapes it, once
    this.ordered(async () => {
      try {
        if ((await this.reportChat(user)) !== this.prefix + channel) {
          await this.api().respond(s.response_url ?? "", {
            response_type: "ephemeral",
            text: NOT_A_DM,
          });
          return;
        }
      } catch (e) {
        this.fail("event", errorText(e)); // the command is not run on a DM that cannot be checked
        return;
      }
      await this.hear(user, channel, said ? `/${said}` : "/help", []);
    });
    return undefined;
  }

  private async hear(user: string, channel: string, said: string, files: SFile[]): Promise<void> {
    try {
      await this.receive({
        user,
        who: await this.nameOf(user),
        chat: this.prefix + channel,
        text: typed(said),
        images: async (): Promise<Image[]> => {
          const out: Image[] = [];
          for (const f of files) {
            const media_type = asImageType(f.mimetype);
            if (media_type === null || !f.url_private_download) continue;
            if ((f.size ?? 0) > MAX_IMAGE_BYTES)
              throw new OSError("an image of 5 MB at most, please");
            const raw = await this.api().download(f.url_private_download);
            if (raw.byteLength > MAX_IMAGE_BYTES)
              throw new OSError("an image of 5 MB at most, please");
            out.push({ media_type, data: Buffer.from(raw).toString("base64") });
          }
          return out;
        },
        reply: async (t) => {
          await this.post(channel, t);
        },
      });
    } catch (e) {
      await this.failed(e, async () => {
        await this.post(channel, `failed: ${errorText(e)}`);
      });
    }
  }

  /** The name Slack gives `user` (`users.info`, scope users:read): kept once found; the id when it cannot be. */
  private async nameOf(user: string): Promise<string> {
    const known = this.names.get(user);
    if (known !== undefined) return known;
    try {
      const u = ((await this.api().call("users.info", { user })) as { user?: Json }).user ?? {};
      const profile = (u.profile ?? {}) as { display_name?: string };
      const name = String(u.real_name || profile.display_name || user);
      this.names.set(user, name);
      return name;
    } catch (e) {
      if (!isOSError(e)) throw e;
      return user;
    }
  }

  /** The one place a click or a submit is read: a user who may not press gets a private "not allowed". */
  private interactive(p: Interactive): Json | undefined {
    const user = p.user?.id ?? "";
    if (p.type === "view_submission") return this.submitted(p, user);
    if (p.type === "block_actions") this.now(() => this.click(p, user));
    return undefined; // view_closed and what we never made
  }

  private ephemeral(channel: string, user: string, said: string): Promise<Json> {
    return this.api().call("chat.postEphemeral", { channel, user, text: said });
  }

  /** The text of the message `p` came from, with the buttons off. */
  private unbutton(p: Interactive, channel: string): Promise<unknown> {
    const ts = p.message?.ts ?? p.container?.message_ts;
    const said = p.message?.text;
    return ts && said ? this.edit(channel, ts, said, []) : Promise.resolve();
  }

  /**
   * True when the slip `key` is no longer there, after what says so: nothing but the buttons
   * going if the key was answered already, a private restart notice too if it never was.
   */
  private async stale(
    p: Interactive,
    channel: string,
    user: string,
    key: string,
  ): Promise<boolean> {
    const verdict = this.press(key);
    if (verdict === "live") return false;
    if (verdict === "unknown") await this.ephemeral(channel, user, RESTART);
    await this.unbutton(p, channel);
    return true;
  }

  /** A button: Stop, Approve, or Reject (opens the modal that asks why). */
  private async click(p: Interactive, user: string): Promise<void> {
    const channel = p.channel?.id ?? p.container?.channel_id ?? "";
    if (!this.allowed(user)) {
      await this.ephemeral(channel, user, "not allowed");
      return;
    }
    const id = p.actions?.[0]?.action_id ?? "";
    const key = id.slice(1);
    const verb = key ? verbOf(id) : null;
    if (verb !== null && !this.owns(user)) {
      await this.ephemeral(channel, user, OWNER_ANSWERS); // the slip stays
      return;
    }
    if (id === "stop") {
      this.stop(this.prefix + channel);
    } else if (verb !== null && verb !== "reject") {
      if (await this.stale(p, channel, user, key)) return;
      await this.unslip(key); // a failed edit leaves the slip to try again
      const slip = this.takeSlip(key);
      if (slip === undefined) return; // another click decided it meanwhile
      this.markAnswered(key);
      await this.decide(slip[0], slip[1], slip[2], verb);
    } else if (verb === "reject") {
      if (await this.stale(p, channel, user, key)) return;
      const ask = this.slip(key)?.[2];
      await this.api().call("views.open", {
        trigger_id: p.trigger_id,
        view: {
          type: "modal",
          callback_id: `why${key}`,
          private_metadata: channel,
          title: text(`Reject ${this.target(ask)}`.slice(0, 24)),
          submit: text("Reject"),
          close: text("Cancel"),
          blocks: [
            {
              type: "input",
              block_id: "why",
              label: text("What should change?"),
              element: { type: "plain_text_input", action_id: "why", multiline: true },
            },
          ],
        },
      });
    }
  }

  /** The slip's message without its buttons, as it was sent. */
  private async unslip(key: string): Promise<void> {
    const at = this.posted.get(key);
    if (at !== undefined) await this.edit(at.channel, at.ts, at.text, []);
  }

  /**
   * The modal's submit: Slack waits for the answer, so what can be said at once is (a secret in
   * the reason: the field's error, the modal stays and nothing is decided); the rest is done
   * after the ack.
   */
  private submitted(p: Interactive, user: string): Json | undefined {
    const id = p.view?.callback_id ?? "";
    if (!id.startsWith("why")) return undefined;
    const key = id.slice(3);
    const channel = p.view?.private_metadata ?? "";
    if (!(this.allowed(user) && this.owns(user))) {
      const said = this.allowed(user) ? OWNER_ANSWERS : "not allowed";
      this.now(async () => void (await this.ephemeral(channel, user, said)));
      return undefined;
    }
    const verdict = this.press(key);
    if (verdict !== "live") {
      // answered or withdrawn meanwhile: the field says so and keeps what was typed, not a silent close
      if (verdict === "answered") return { response_action: "errors", errors: { why: STALE_HERE } };
      this.now(async () => void (await this.ephemeral(channel, user, RESTART)));
      return undefined;
    }
    const reason = p.view?.state?.values?.why?.why?.value ?? "";
    const refused = this.refused(reason); // a key must not reach the log or the coder's prompt
    if (refused) return { response_action: "errors", errors: { why: refused } };
    this.now(async () => {
      await this.unslip(key); // a failed edit leaves the slip to try again
      const slip = this.takeSlip(key);
      if (slip === undefined) return; // another submit decided it meanwhile
      this.markAnswered(key);
      await this.decide(slip[0], slip[1], slip[2], "reject", reason);
    });
    return undefined;
  }

  // -- out ------------------------------------------------------------------------------

  protected readonly limit = LIMIT;

  /** `said` as a markdown block (and as the notification text), with `more` blocks after it. */
  private blocks(said: string, more: Json[] = []): { text: string; blocks: Json[] } {
    return { text: said, blocks: [{ type: "markdown", text: said }, ...more] };
  }

  private async post(channel: string, said: string, more?: Json[]): Promise<{ ts: string }> {
    return (await this.api().call("chat.postMessage", {
      channel,
      ...this.blocks(said, more),
      unfurl_links: false,
      unfurl_media: false,
    })) as { ts: string };
  }

  private edit(channel: string, ts: string, said: string, more: Json[]): Promise<Json> {
    return this.api().call("chat.update", { channel, ts, ...this.blocks(said, more) });
  }

  private channel(chat: string): string {
    return chat.slice(this.prefix.length);
  }

  /** The text edits the live message into it (no button) and the live message is forgotten. */
  protected async sendText(chat: string, said: string): Promise<void> {
    const live = this.lives.get(chat);
    this.lives.delete(chat);
    if (live !== undefined) {
      try {
        await this.edit(this.channel(chat), live.ts, said, []);
        return;
      } catch (e) {
        if (!isOSError(e)) throw e;
        // the live message is gone: a new one
      }
    }
    await this.post(this.channel(chat), said);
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
          this.lives.set(chat, { ts: m.ts, text: tail, at: now });
        } else if (tail !== live.text && now - live.at >= EDIT_EVERY) {
          await this.edit(this.channel(chat), live.ts, tail, STOP);
          live.at = now; // after it went: a failed edit is tried again with the next flush
          live.text = tail;
        }
      } else if (live !== undefined) {
        // nothing left to show (the turn ended, or a slip is next): the message as it stands
        this.lives.delete(chat);
        await this.edit(this.channel(chat), live.ts, live.text, []);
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
    key: string,
    choices: Choice[],
  ): Promise<void> {
    const style = { approve: "primary", chat: undefined, reject: "danger", deny: "danger" };
    const buttons = [
      {
        type: "actions",
        elements: choices.map((c) => ({
          type: "button",
          ...(style[c.verb] ? { style: style[c.verb] } : {}),
          text: text(c.label),
          action_id: c.id,
        })),
      },
    ];
    const channel = this.channel(chat);
    const last = parts.pop() as string;
    for (const part of parts) await this.post(channel, part);
    const m = await this.post(channel, last, buttons);
    this.posted.set(key, { channel, ts: m.ts, text: last });
  }

  /** A DM is opened once, then remembered. */
  protected async reportChat(user: string): Promise<string> {
    let chat = this.dms.get(user);
    if (chat === undefined) {
      const dm = (await this.api().call("conversations.open", { users: user })) as {
        channel: { id: string };
      };
      chat = this.prefix + dm.channel.id;
      this.dms.set(user, chat);
    }
    return chat;
  }

  // -- /slack ---------------------------------------------------------------------------

  protected parseUser(said: string): string | null {
    return /^[UW][A-Z0-9]+$/.test(said) ? said : null; // a member id
  }

  protected async connect(token: string): Promise<{ name: string; link: string }> {
    const tokens = pair(token);
    if (tokens === null) {
      const need = [
        !token.split(/\s+/).some((x) => x.startsWith("xapp-")) && "the app-level token (xapp-…)",
        !token.split(/\s+/).some((x) => x.startsWith("xoxb-")) && "the bot token (xoxb-…)",
      ].filter(Boolean);
      throw new OSError(`missing ${need.join(" and ")}: both tokens are needed`);
    }
    const web = this.makeWeb(tokens.bot);
    let me: { user: string; bot_id?: string; team_id?: string };
    try {
      me = (await web.call("auth.test")) as typeof me;
    } catch (e) {
      throw new OSError(`bot token: ${errorText(e)}`);
    }
    try {
      await this.makeWeb(tokens.app).call("apps.connections.open"); // Socket Mode is on and the token may open it
    } catch (e) {
      throw new OSError(`app-level token: ${errorText(e)}`);
    }
    this.web = web;
    this.dms.clear(); // a DM channel belongs to one bot: the new token opens its own
    if (!me.bot_id || me.bot_id !== this.botId) {
      // another bot: the slips of the old one cannot be answered here (the same bot, whether
      // its tokens were pasted again or the app-level one rotated, keeps its open slips)
      this.posted.clear();
      this.forgetAnswered();
    }
    this.botId = me.bot_id ?? "";
    this.lives.clear();
    this.names.clear();
    this.token = token;
    let link = ""; // the tokens are good: the steps come without the link when this fails
    try {
      const bot = (await web.call("bots.info", { bot: me.bot_id ?? "" })) as {
        bot?: { app_id?: string };
      };
      if (bot.bot?.app_id) {
        link = `https://slack.com/app_redirect?app=${bot.bot.app_id}&team=${me.team_id}`;
      }
    } catch (e) {
      if (!isOSError(e)) throw e;
    }
    return { name: me.user, link };
  }

  protected drop(): void {
    this.web = null;
    this.dms.clear();
    this.posted.clear();
    this.forgetAnswered();
    this.lives.clear();
    this.names.clear();
    this.token = "";
    this.botId = "";
  }
}
