import path from "node:path";
import type { Seat } from "../../chat/seats.ts";
import type { Attachment } from "../../core/domain.ts";
import type { Secrets } from "../../core/secrets.ts";
import type { BotStatus, SlipMessage } from "../../core/wire.ts";
import { isAbort } from "../../std/aio.ts";
import { errorText, splitForMessages } from "../../std/compat.ts";
import { secretRefusal } from "../commands/table.ts";
import { labelOf, type Verb, verbs } from "../lines.ts";
import { type Project, steer } from "../project.ts";
import { decide } from "../slips.ts";
import { BotAdmin, type WorkChannels } from "./bot_admin.ts";
import { type Account, BotFile, type SavedSlip } from "./bot_file.ts";
import { ChatCommands } from "./chat_commands.ts";
import type { Hub } from "./hub.ts";
import { type ChatOutbox, Outbox, type OutboxRouting, type OutboxSending } from "./outbox.ts";
import { SlipBook } from "./slip_book.ts";

/** What a transport hands `receive` for one message of a user. */
interface Incoming<Id extends string | number> {
  user: Id;
  who: string; // the sender's name now, as the app shows it
  chat: string; // `<name>:<chat>`, the key of the chat's outbox and log
  text: string; // as typed, or the caption of an image
  images: () => Promise<Attachment[]>; // fetched only for an allowed user
  reply: (text: string) => Promise<void>; // plain text back to where it came from
  /** Someone in a server channel (see `Seat`): no `/` command runs, and the model hears who speaks. A DM has none: `receive` gives a member's DM its seat. */
  seat?: Seat;
}

/** What a chat is told when it presses a slip that a restart made it forget. */
export const RESTART =
  "This slip is from before a restart: /approve or /reject <what to change> answers what waits now.";

/** What a button or a modal of a slip that is gone is answered with: answered elsewhere, or withdrawn. */
export const STALE_NOTICE =
  "that slip is not waiting any more; /approve or /reject answers what waits now";

/** A button of a slip: the answer it gives, what it says, and the id the app sends back (`<letter><key>`). */
export interface SlipButton {
  verb: Verb;
  label: string;
  id: string;
}

const VERB_LETTERS: Record<Verb, string> = { approve: "a", chat: "c", reject: "r", deny: "d" };

/** The buttons of the slip `ask`, sent as `key`. */
export function slipButtons(ask: SlipMessage, key: string): SlipButton[] {
  return verbs(ask).map((verb) => ({
    verb,
    label: labelOf(verb, ask),
    id: VERB_LETTERS[verb] + key,
  }));
}

/** The answer a button id (`<letter><key>`) gives, or null for an id that is none. */
export function verbOfButton(id: string): Verb | null {
  return (Object.keys(VERB_LETTERS) as Verb[]).find((v) => VERB_LETTERS[v] === id[0]) ?? null;
}

/** What an allowed user who is not the owner is told when they press a slip. */
export const OWNER_ANSWERS = "only the owner of this bot answers this, in the web UI";

/** Sent when a non-allowed user mentions the bot in a working channel. */
export const WORK_ONLY =
  "luxebots: in this channel I work only with the people the owner allowed; ask me in another channel.";

const UNMAPPED =
  "luxebots: your account is not mapped to a server user yet (ask the admin to run /<app> map <id> <user>).";

type Failure = { kind: "poll" | "gateway" | "event" | "send" | "pump" | "token"; text: string };

export abstract class ChatBridge<Id extends string | number> {
  /** Every chat's outbox: for the subclasses, which test it through a probe. */
  protected readonly outbox: Outbox;
  protected readonly hub: Hub;
  protected readonly file: BotFile<Id>;
  private readonly admin: BotAdmin<Id>;
  private readonly commands: ChatCommands;
  /** the store's names of this app's tokens, in the order `token` words them */
  private readonly tokenNames: readonly string[];
  readonly name: string; // "telegram": the file, the command and the chats' prefix
  readonly label: string; // "Telegram": what a user reads
  protected readonly prefix: string; // "telegram:"

  /** The last thing that failed: a poll (cleared by the next), a send, an event; one at a time. */
  private failure: Failure | null = null;
  /** The slips sent with buttons, waiting or answered. */
  protected readonly book: SlipBook;
  private readonly rejecting = new Map<string, [Project, SlipMessage]>(); // chat -> slip

  /** `name` is the app's, lower case: `<root>/<name>.json`, `/<name>`, chats `<name>:…`. */
  protected constructor(
    root: string,
    hub: Hub,
    name: string,
    secrets: Secrets,
    tokenNames: readonly string[],
  ) {
    this.hub = hub;
    this.tokenNames = tokenNames;
    this.name = name;
    this.label = name[0].toUpperCase() + name.slice(1);
    this.prefix = `${name}:`;
    this.file = new BotFile(path.join(root, `${name}.json`), () => hub.changed());
    this.book = new SlipBook(this.file, hub, (key) => this.slipGone(key));
    this.outbox = new Outbox(this.routing(), this.sendSide());
    this.commands = new ChatCommands(hub, {
      hello: () => this.hello,
      stop: (chat) => this.stop(chat),
      speak: (p, chat, text) => this.speak(p, chat, text, []),
      dropReason: (chat) => this.dropReason(chat),
    });
    this.admin = new BotAdmin({ name, label: this.label }, this.file, secrets, tokenNames, {
      tokens: {
        tokenWords: () => this.tokenWords,
        connect: (token) => this.connect(token),
        drop: () => this.drop(),
        tokenValues: (token) => this.tokenValues(token),
        clearFailure: () => {
          this.failure = null;
        },
      },
      view: {
        workChannels: () => this.workChannels,
        reach: () => this.reach,
        noBot: () => this.noBot,
        connected: () => this.connected,
        error: () => this.error,
      },
      people: {
        company: () => this.company,
        parseUser: (text) => this.parseUser(text),
        mappedUser: (id) => this.mappedUser(id),
        serverUser: (name) => this.hub.user?.(name) ?? null,
        sendText: (chat, text) => this.sendText(chat, text),
        fail: (kind, text) => this.fail(kind, text),
      },
    });
  }

  /** What the outbox asks of the bridge to route a project's messages: whose they are, and when they may go. */
  private routing(): OutboxRouting {
    return {
      prefix: this.prefix,
      book: this.book,
      projects: () => this.hub.projects(),
      reporting: () => this.file.reports && this.connected,
      reportChat: async () => {
        const owner = this.file.owner;
        return owner === null ? null : await this.reportChat(owner);
      },
      sending: () => this.connected && this.file.on,
      mine: (chat, p) => !this.company || this.chatBelongsTo(chat, p.user),
      decided: (chat, p, channel, key) => {
        const r = this.rejecting.get(chat);
        if (r !== undefined && r[0] === p && r[1].channel === channel && r[1].key === key) {
          this.rejecting.delete(chat);
        }
      },
    };
  }

  /** What the outbox asks of the bridge to put a message out: the transport's hooks. */
  private sendSide(): OutboxSending {
    return {
      fail: (kind, text) => this.fail(kind, text),
      split: (text) => this.split(text),
      sendText: (chat, text) => this.sendText(chat, text),
      writing: (chat, slipNext, tail, running) => this.writing(chat, slipNext, tail, running),
      sendSlip: (chat, parts, key, ask) => this.sendSlip(chat, parts, key, slipButtons(ask, key)),
      slipMeta: (key) => this.slipMeta(key),
    };
  }

  /** What a subclass's constructor makes its client from: the stored tokens, which the bridge then counts as in use. */
  protected start(): string {
    return this.admin.start();
  }

  /** The store's value of each name for what `/<name> token` was given. */
  protected tokenValues(token: string): Record<string, string> {
    return { [this.tokenNames[0]]: token };
  }

  /** Settles once the changes of the store seen so far are followed (tests wait for it). */
  adopted(): Promise<void> {
    return this.admin.adopted();
  }

  /** What failed last, as `<kind>: <text>`; "" when nothing did. */
  get error(): string {
    return this.failure ? `${this.failure.kind}: ${this.failure.text}` : "";
  }

  /** Record a failure. */
  protected fail(kind: Failure["kind"], text: string): void {
    this.failure = { kind, text };
  }

  /** Record a failure only when no failure of another kind shows (a drop that is retried). */
  protected note(kind: Failure["kind"], text: string): void {
    if (this.failure === null || this.failure.kind === kind) this.fail(kind, text);
  }

  /** Forget the failure when it is of this kind. */
  protected clear(kind: Failure["kind"]): void {
    if (this.failure?.kind === kind) this.failure = null;
  }

  /** A failure of one event, told to its chat by `tell`; never stops the bot. */
  protected async failed(e: unknown, tell: () => Promise<void>): Promise<void> {
    this.fail("event", errorText(e));
    try {
      await tell();
    } catch {
      // the chat cannot be told either
    }
  }

  /** True for an allowed user. */
  protected allowed(id: Id): boolean {
    return this.file.allow.includes(id);
  }

  /** True for the owner's account. */
  protected owns(id: Id): boolean {
    return this.file.owner === id;
  }

  /** True when this bridge runs on a company server (multi-user). */
  protected get company(): boolean {
    return this.hub.user !== undefined;
  }

  /** The company server user `id` is mapped to (and still registered), or null. */
  protected mappedUser(id: Id): Account | null {
    return this.accountOf(String(id));
  }

  private accountOf(appId: string): Account | null {
    if (!this.hub.user) return null;
    const name = this.file.users[appId];
    return name ? this.hub.user(name) : null;
  }

  /** True when `id` may answer `slip` (owner on personal install, or mapped user of that project on company server). */
  protected canAnswerSlip(id: Id, project?: Project): boolean {
    if (!this.company) return this.owns(id);
    const account = this.mappedUser(id);
    if (account === null) return false;
    return project === undefined || project.user === account.name;
  }

  /** True while the chat's turn runs. */
  protected running(chat: string): boolean {
    return this.outbox.running(chat);
  }

  // -- hooks: what a transport brings ---------------------------------------------------

  /** What `/<name>` answers when no token is set yet. */
  protected abstract readonly noBot: string;
  /** `/start`'s answer; null where the app has no such command. */
  protected abstract readonly hello: string | null;
  /** A client for the token is made and the bot can send. */
  protected abstract get connected(): boolean;
  /** The transport's own loop, until `signal` aborts: messages in through `receive`. */
  protected abstract serve(signal: AbortSignal): Promise<void>;
  /**
   * A whole message out. A transport that shows the unfinished tail in a real message (not a
   * draft) lets this take that message over: the text sent edits the live message into it and
   * forgets it, so a finished part or the final reply never shows twice.
   */
  protected abstract sendText(chat: string, text: string): Promise<void>;
  /** `text` cut into messages the app takes: at most `limit` characters each. */
  protected split(text: string): string[] {
    return splitForMessages(text, this.limit);
  }
  /** Characters per message the app takes. */
  protected abstract readonly limit: number;
  /**
   * What a turn that runs shows while it is written: `tail` is its last, unfinished piece;
   * `running` false = it ended. Called on every flush, after the whole messages went (so a
   * `sendText` may have just taken over the live message); `slipNext` = a slip goes next, show
   * nothing. A transport with a live message opens a new one here for the new tail when it
   * needs one, and on a turn's end with nothing left to send closes the live message itself
   * (final content, buttons gone).
   */
  protected abstract writing(
    chat: string,
    slipNext: boolean,
    tail: string,
    running: boolean,
  ): Promise<void>;
  /**
   * A slip out (`parts` is never empty) with one button for each of `choices`: each answers by
   * its `id` (`verbOf` reads the letter back).
   */
  protected abstract sendSlip(
    chat: string,
    parts: string[],
    key: string,
    choices: SlipButton[],
  ): Promise<void>;
  /** Optional transport metadata of a just-sent slip (e.g. Slack's channel/ts) to persist across restarts. */
  protected slipMeta(_key: string): SavedSlip["posted"] {
    return undefined;
  }
  /** The chat that takes `user`'s digests and reports (a DM may need to be opened first). */
  protected abstract reportChat(user: Id): string | Promise<string>;
  /** `/<name> allow|deny <text>`: the user id `text` names, or null. */
  protected abstract parseUser(text: string): Id | null;
  /**
   * `/<name> token`: check `token` and make it the client; the bot's name and the link to reach
   * it ("" when unknown). An OSError says why it was refused, and the client in use stays as it
   * was.
   */
  protected abstract connect(token: string): Promise<{ name: string; link: string }>;
  /** `/<name> disconnect`: forget the client (the tokens are dropped from the store by the caller). */
  protected abstract drop(): void;
  /**
   * How many words `/<name> token` takes: Slack has two tokens, the rest one. `connect` gets them
   * joined by a space, and a word too few is its to refuse in words (it says which is missing).
   */
  protected readonly tokenWords: number = 1;
  /** The server channels the app can open for work (`channel add|remove`); null: it has none. */
  protected readonly workChannels: WorkChannels | null = null;

  /**
   * Steps to reach the bot, when the app needs them (Discord: a bot shares no server with its
   * owner); "" = none. `/<name> token`'s answer and the status line while nobody is allowed
   * carry them, so a change to the base's sentences cannot drop them.
   */
  protected get reach(): string {
    return "";
  }

  // -- in -------------------------------------------------------------------------------

  /** As long as the server runs (until `signal` aborts): messages in, the projects' messages out. */
  async run(signal: AbortSignal): Promise<void> {
    const stopFlushing = new AbortController(); // the flusher ends with `run`, however it ends
    const flushing = this.outbox.flushing(stopFlushing.signal);
    flushing.catch(() => {});
    try {
      await this.serve(signal);
    } catch (e) {
      if (!isAbort(e)) throw e;
    } finally {
      this.outbox.stopPumps();
      stopFlushing.abort();
      // not awaited: a send in flight has no signal, and shutdown must not wait for the app
    }
  }

  /** One message of an allowed user, or the first of a stranger. */
  protected async receive(m: Incoming<Id>): Promise<void> {
    if (!(m.seat === "guest" || (await this.admit(m)))) return;
    let account: Account | null = null;
    if (this.company) {
      account = this.mappedUser(m.user);
      if (account === null) {
        await m.reply(UNMAPPED.replace("<app>", this.name).replace("<id>", String(m.user)));
        return;
      }
      if (m.seat === undefined) this.file.bind(m.chat, m.user); // a DM: the only chat that is proven to be this user's
    }
    // a DM is the owner's or a member's (on a company server, each mapped user owns their own DM's projects);
    // a server thread keeps the seat its transport gave
    const member = !this.company && m.seat === undefined && !this.owns(m.user);
    if (member) this.rejecting.delete(m.chat); // a Reject's reason can only be the owner's
    const seat: Seat | undefined = member ? "member" : m.seat;
    const chat = m.chat;
    const text = m.text.trim();
    const images = await m.images();
    const p = this.hub.current(account?.name);
    this.startPumps();
    const say = (t: string) => p.channels.notify(chat, t);

    if (!text && images.length === 0) {
      await say("luxebots reads text and photos only");
      return;
    }
    const refused = this.refused(text);
    if (refused) {
      await say(refused);
      return;
    }
    // a side question reads and writes nothing, so every seat may ask one, the guest of a server thread too
    if (/^\/btw(\s|$)/.test(text)) {
      p.lobby.aside(chat, text.slice("/btw".length), { seat });
      return;
    }
    if (text.startsWith("/")) {
      if (m.seat) await say("commands go in a DM with the bot, from its owner");
      else await this.commands.run(p, chat, text, member, account);
      return;
    }
    const r = this.dropReason(chat);
    if (r !== undefined) {
      // the calls that wait are denied with these words first, as for any message typed here
      r[0].approvals.denyForText(chat, text);
      await decide(r[0], chat, r[1], "reject", text);
      return;
    }
    // in a server's thread several people speak: the model hears who
    await this.speak(p, chat, m.seat ? `${m.who}: ${text}` : text, images, seat);
  }

  /** Words for the chat's developer: told to the one at work, else a turn of its own that Stop can reach. */
  private async speak(
    p: Project,
    chat: string,
    text: string,
    images: Attachment[],
    seat?: Seat,
  ): Promise<void> {
    if (!(await this.hub.loggedIn())) {
      await p.channels.notify(chat, "not logged in: type /login in the web UI");
      return;
    }
    const kit = this.hub.nothing;
    const sent = steer(p, chat, text, { images, seat, ...(kit ? { kit } : {}) });
    if (!sent.told) this.out(chat, p.repo).turn = sent.turn;
  }

  /** What to tell a user whose `text` holds a secret (see `secretRefusal`), or null when it holds none. */
  protected refused(text: string): string | null {
    const why = secretRefusal(text, "app");
    return why && `luxebots: ${why}, not ${this.label}: it would keep it on its servers.`;
  }

  /** True for an allowed user; a stranger is kept as a request (once) and told so. */
  private async admit(m: Incoming<Id>): Promise<boolean> {
    const seen = this.file.knock(m.user, m.who, m.text, m.chat);
    if (seen === "asked") {
      await m.reply(
        "luxebots: I asked the owner of this bot to let you in. You will get a message here when they do.",
      );
    }
    return seen === "in";
  }

  /** Cancel the chat's running turn; false when none runs. */
  protected stop(chat: string): boolean {
    return this.outbox.stopTurn(chat);
  }

  /** The Reject reason the chat was waiting for, now dropped: its slip. */
  private dropReason(chat: string): [Project, SlipMessage] | undefined {
    const r = this.rejecting.get(chat);
    this.rejecting.delete(chat);
    return r;
  }

  /** The chat's next plain message is the reason to reject `ask` with (see `receive`). */
  protected expectReason(chat: string, p: Project, ask: SlipMessage): void {
    this.rejecting.set(chat, [p, ask]);
  }

  /** Answers the slip `key` with `verb`, once, and tells the chat what came of it; false: another answer decided it meanwhile. */
  protected async settle(key: string, verb: Verb, reason = ""): Promise<boolean> {
    const held = this.book.take(key);
    if (held === undefined) return false;
    await decide(...held, verb, reason);
    return true;
  }

  /** True when `user` may not answer the slip `key`: it is another user's project's (company server). */
  protected foreign(user: Id, key: string): boolean {
    const held = this.book.peek(key);
    return held !== undefined && !this.canAnswerSlip(user, held[0]);
  }

  /** What a transport drops when the slip `key` stops waiting (answered, withdrawn, forgotten); nothing by default. */
  protected slipGone(_key: string): void {}

  // -- out ------------------------------------------------------------------------------

  /** The chat's outbox, made when it has none. */
  protected out(chat: string, root?: string): ChatOutbox {
    return this.outbox.out(chat, root);
  }

  /** A follower for every project built since the last look. */
  protected startPumps(): void {
    this.outbox.startPumps();
  }

  /** Whole messages out, a running turn's last piece, then the slips: see `Outbox.flush`. */
  protected flush(chat: string, out: ChatOutbox): Promise<void> {
    return this.outbox.flush(chat, out);
  }

  /** On a company server: true only for a DM whose app user (bound when they wrote in it) is mapped to `serverUser`, who is still registered. */
  private chatBelongsTo(chat: string, serverUser: string): boolean {
    const appId = this.file.chats[chat];
    return appId !== undefined && this.accountOf(appId)?.name === serverUser;
  }

  // -- /<name> --------------------------------------------------------------------------

  /** `/<name>`, typed in the web UI: see `BotAdmin.command`. */
  command(arg: string): Promise<string> {
    return this.admin.command(arg);
  }

  /** What the web UI shows of the bot: never the token. */
  status(): BotStatus {
    return this.admin.status();
  }
}
