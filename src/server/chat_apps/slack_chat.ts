/**
 * Slack as a chat window, like Discord's: a DM with the bot is a lobby chat, and a channel thread
 * where the bot is mentioned is a lobby chat of its own; everything comes over Socket Mode.
 */

import type { Seat } from "../../chat/seats.ts";
import { Secrets } from "../../core/secrets.ts";
import {
  MESSAGE_CHARS,
  Socket,
  type SocketApi,
  Web,
  type WebApi,
} from "../../integrations/slack_bot.ts";
import { sleep } from "../../std/aio.ts";
import { errorText, isOSError, type Json, OperatingSystemError } from "../../std/compat.ts";
import { rejectTarget } from "../lines.ts";
import type { SavedSlip } from "./bot_file.ts";
import {
  ChatBridge,
  OWNER_ANSWERS,
  RESTART as RESTARTED,
  type SlipButton,
  STALE_NOTICE,
  verbOfButton,
} from "./chat_bridge.ts";
import type { Hub } from "./hub.ts";
import { type SFile, SlackChannels, type SMessage } from "./slack_channels.ts";
import { SlackOut, text } from "./slack_out.ts";
import { SlackPeople } from "./slack_people.ts";

interface Parts {
  web?: (token: string) => WebApi;
  socket?: (token: string, onEvent: (type: string, payload: Json) => Json | undefined) => SocketApi;
  /** Milliseconds, for the edit rate; tests move it. */
  clock?: () => number;
  /** where the tokens are kept; default: the store of the home the bridge is built over */
  secrets?: Secrets;
}

// What is read of Slack's payloads. Aliases, not interfaces: `Json` payloads cast to them.
type Slash = { channel_id?: string; user_id?: string; text?: string; response_url?: string };
type Interactive = {
  type?: string;
  trigger_id?: string;
  user?: { id?: string };
  channel?: { id?: string };
  container?: { channel_id?: string; message_ts?: string; thread_ts?: string };
  message?: { ts?: string; thread_ts?: string; text?: string };
  actions?: { action_id?: string }[];
  view?: {
    callback_id?: string;
    private_metadata?: string;
    state?: { values?: Record<string, Record<string, { value?: string | null }>> };
  };
};

const CHANNEL_ID = /^[CG][A-Z0-9]+$/;

/** Where a slip's message is and what it says: Approve and Reject edit it to take the buttons off. */
interface Posted {
  channel: string;
  ts: string;
  text: string;
}

// Slack keeps a message that starts with `/` for itself: the commands of the notice go through /lux
const RESTART = RESTARTED.replace("/approve", "/lux approve").replace("/reject", "/lux reject");
const STALE_HERE = STALE_NOTICE.replace("/approve", "/lux approve").replace(
  "/reject",
  "/lux reject",
);
const NOT_A_DM = "use /lux in a direct message with the bot";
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
  private readonly channels: SlackChannels;
  private readonly sender: SlackOut;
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
    const base =
      `${link ? `Open ${link}, or find the bot under Apps in Slack, and` : "Find the bot under Apps in Slack and"}` +
      " send it a message in its Messages tab: it waits under Connections in the web UI until you" +
      " Allow it (or /slack allow <member id>, from More in your Slack profile). Commands go through" +
      " /lux (/lux help).";
    return this.company
      ? `${base} Map each Slack member to a server user with /slack map <member id> <user>.`
      : `${base} In a channel, anyone may @mention it (read-only thread); in a channel opened with /slack channel add <channel id>, allowed users have code written.`;
  }

  private readonly makeWeb: (token: string) => WebApi;
  private readonly makeSocket: NonNullable<Parts["socket"]>;
  private token: string;
  private readonly people: SlackPeople;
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
    this.people = new SlackPeople(this.prefix, () => this.api());
    this.channels = new SlackChannels({
      prefix: this.prefix,
      api: () => this.api(),
      clock: () => this.clock(),
      company: () => this.company,
      allowed: (user) => this.allowed(user),
      workChannels: () => this.file.channels,
      post: (chat, said) => this.sender.post(chat, said),
      running: (chat) => this.running(chat),
      fail: (kind, said) => this.fail(kind, said),
    });
    this.sender = new SlackOut({
      prefix: this.prefix,
      api: () => this.api(),
      clock: () => this.clock(),
      team: () => this.channels.team(),
      fail: (kind, said) => this.fail(kind, said),
    });
    this.channels.botId = this.file.bot; // the same tokens pasted after a restart keep the slips of the bot
    for (const s of this.file.slips) {
      if (s.posted) this.posted.set(s.key, { ...s.posted });
    }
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

  /** The slip's message is forgotten with it. */
  protected override slipGone(key: string): void {
    this.posted.delete(key);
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

  /** A DM message, or a channel mention/thread message; what is not for the bot is left. */
  private async message(m: SMessage): Promise<void> {
    const to = await this.channels.route(m);
    if (to === null) return;
    if (to.dm) this.people.inDm(m.user as string, to.chat);
    await this.hear(m.user as string, to.chat, to.text, m.files ?? [], to.seat);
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
      await this.hear(user, this.prefix + channel, said ? `/${said}` : "/help", []);
    });
    return undefined;
  }

  private async hear(
    user: string,
    chat: string,
    said: string,
    files: SFile[],
    seat?: Seat,
  ): Promise<void> {
    this.sender.spoke(chat, user);
    try {
      await this.receive({
        user,
        who: await this.people.name(user),
        chat,
        text: typed(said),
        seat,
        images: () => this.people.images(files, seat === "guest"),
        reply: async (t) => {
          await this.sender.post(chat, t);
        },
      });
    } catch (e) {
      await this.failed(e, async () => {
        await this.sender.post(chat, `failed: ${errorText(e)}`);
      });
    }
  }

  /** The one place a click or a submit is read: a user who may not press gets a private "not allowed". */
  private interactive(p: Interactive): Json | undefined {
    const user = p.user?.id ?? "";
    if (p.type === "view_submission") return this.submitted(p, user);
    if (p.type === "block_actions") this.now(() => this.click(p, user));
    return undefined; // view_closed and what we never made
  }

  /** The text of the message `p` came from, with the buttons off. */
  private unbutton(p: Interactive, channel: string): Promise<unknown> {
    const ts = p.message?.ts ?? p.container?.message_ts;
    const said = p.message?.text;
    return ts && said ? this.sender.edit(channel, ts, said, []) : Promise.resolve();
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
    const verdict = this.book.press(key);
    if (verdict === "live") return false;
    if (verdict === "unknown") await this.sender.ephemeral(channel, user, RESTART);
    await this.unbutton(p, channel);
    return true;
  }

  /** A button: Stop, Approve, or Reject (opens the modal that asks why). */
  private async click(p: Interactive, user: string): Promise<void> {
    const channel = p.channel?.id ?? p.container?.channel_id ?? "";
    const threadTs = p.message?.thread_ts ?? p.container?.thread_ts;
    const isChannel = channel !== "" && !channel.startsWith("D");
    const chat =
      isChannel && threadTs ? `${this.prefix}${channel}:${threadTs}` : this.prefix + channel;
    const id = p.actions?.[0]?.action_id ?? "";
    const key = id.slice(1);
    const verb = key ? verbOfButton(id) : null;
    if (isChannel) {
      if (id === "stop") {
        if (!this.running(chat)) return;
        const work = this.file.channels.includes(channel);
        if (!work || this.allowed(user)) this.stop(chat);
        return;
      }
      if (verb !== null) await this.sender.ephemeral(channel, user, OWNER_ANSWERS, threadTs);
      return;
    }
    if (!this.allowed(user) || (this.company && this.mappedUser(user) === null)) {
      await this.sender.ephemeral(channel, user, "not allowed");
      return;
    }
    if (id === "stop") {
      this.stop(chat);
      return;
    }
    if (verb === null) return;
    if (!this.canAnswerSlip(user)) {
      await this.sender.ephemeral(channel, user, OWNER_ANSWERS); // the slip stays
      return;
    }
    if (await this.stale(p, channel, user, key)) return;
    if (this.foreign(user, key)) {
      await this.sender.ephemeral(channel, user, OWNER_ANSWERS);
      return;
    }
    if (verb !== "reject") {
      await this.unslip(key); // a failed edit leaves the slip to try again
      await this.settle(key, verb); // false: another click decided it meanwhile
    } else {
      const ask = this.book.peek(key)?.[2];
      await this.api().call("views.open", {
        trigger_id: p.trigger_id,
        view: {
          type: "modal",
          callback_id: `why${key}`,
          private_metadata: channel,
          title: text(`Reject ${rejectTarget(ask)}`.slice(0, 24)),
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
    if (at !== undefined) await this.sender.edit(at.channel, at.ts, at.text, []);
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
    if (!(this.allowed(user) && this.canAnswerSlip(user))) {
      const said = this.allowed(user) ? OWNER_ANSWERS : "not allowed";
      this.now(async () => void (await this.sender.ephemeral(channel, user, said)));
      return undefined;
    }
    const verdict = this.book.press(key);
    if (verdict !== "live") {
      // answered or withdrawn meanwhile: the field says so and keeps what was typed, not a silent close
      if (verdict === "answered") return { response_action: "errors", errors: { why: STALE_HERE } };
      this.now(async () => void (await this.sender.ephemeral(channel, user, RESTART)));
      return undefined;
    }
    if (this.foreign(user, key)) {
      this.now(async () => void (await this.sender.ephemeral(channel, user, OWNER_ANSWERS)));
      return undefined;
    }
    const reason = p.view?.state?.values?.why?.why?.value ?? "";
    const refused = this.refused(reason); // a key must not reach the log or the coder's prompt
    if (refused) return { response_action: "errors", errors: { why: refused } };
    this.now(async () => {
      await this.unslip(key); // a failed edit leaves the slip to try again
      await this.settle(key, "reject", reason); // false: another submit decided it meanwhile
    });
    return undefined;
  }

  // -- out ------------------------------------------------------------------------------

  protected readonly limit = MESSAGE_CHARS;

  /** The text finalizes the live message (closing the stream or editing without the Stop button). */
  protected sendText(chat: string, raw: string): Promise<void> {
    return this.sender.finish(chat, raw);
  }

  protected writing(
    chat: string,
    _slipNext: boolean,
    raw: string,
    running: boolean,
  ): Promise<void> {
    return this.sender.show(chat, raw, running);
  }

  protected async sendSlip(
    chat: string,
    parts: string[],
    key: string,
    choices: SlipButton[],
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
    const { channel } = this.sender.targetOf(chat);
    const last = parts.pop() as string;
    for (const part of parts) await this.sender.post(chat, part);
    const m = await this.sender.post(chat, last, buttons);
    this.posted.set(key, { channel, ts: m.ts, text: last });
  }

  protected override slipMeta(key: string): SavedSlip["posted"] {
    return this.posted.get(key);
  }

  /** A DM is opened once, then remembered. */
  protected reportChat(user: string): Promise<string> {
    return this.people.dm(user);
  }

  // -- /slack ---------------------------------------------------------------------------

  /** `/slack channel add|remove <channel id>` (the base's `command`) opens a channel for work or closes it. */
  protected override readonly workChannels = {
    valid: CHANNEL_ID,
    refusal: "a Slack channel id starts with C or G (from View channel details)",
    unopened: "in a channel, the bot only reads",
  };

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
      throw new OperatingSystemError(`missing ${need.join(" and ")}: both tokens are needed`);
    }
    const web = this.makeWeb(tokens.bot);
    let me: { user: string; user_id?: string; bot_id?: string; team_id?: string };
    try {
      me = (await web.call("auth.test")) as typeof me;
    } catch (e) {
      throw new OperatingSystemError(`bot token: ${errorText(e)}`);
    }
    try {
      await this.makeWeb(tokens.app).call("apps.connections.open"); // Socket Mode is on and the token may open it
    } catch (e) {
      throw new OperatingSystemError(`app-level token: ${errorText(e)}`);
    }
    this.web = web;
    if (!me.bot_id || me.bot_id !== this.channels.botId) {
      // another bot: the slips of the old one cannot be answered here (the same bot, whether
      // its tokens were pasted again or the app-level one rotated, keeps its open slips)
      this.posted.clear();
      this.book.forget();
    }
    this.channels.adopt(me);
    this.file.setBot(this.channels.botId);
    this.sender.reset();
    this.people.clear(); // a DM channel belongs to one bot: the new token opens its own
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
    this.posted.clear();
    this.book.forget();
    this.sender.reset();
    this.people.clear();
    this.channels.clear();
    this.token = "";
  }
}
