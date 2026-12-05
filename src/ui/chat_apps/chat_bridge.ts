/**
 * A messaging app as a chat window, the part that does not depend on the app (Template Method):
 * a private chat with the bot is a lobby chat (`<name>:<chat>`). What an allowed user types is a
 * turn, a steer of the developer at work or a `/` command; the chat's turns, the features it set
 * off and their gate slips come back through an outbox sent once a second. One account of each app
 * is the owner's: only its DM runs `/` commands, answers a slip and gets the inbox digest and the
 * routines' reports; any other allowed user's DM is a member's (the lobby asks the owner first).
 *
 * A subclass is one transport (Telegram, Discord, Slack): it brings the messages in (`receive`), sends
 * text, shows a running turn, sends a gate slip with its buttons and checks a token. It keeps its
 * own state, such as a poll offset or the message it is editing, keyed by chat if it needs any.
 * `<home>/<name>.json` = name, on/off, allowed user ids, the owner, reports on/off; the token is
 * in the home's `Secrets` (`telegram.token`, `discord.token`, `slack.app_token` and
 * `slack.bot_token`): the bridge follows it, reconnecting when it changes and stopping when it is
 * dropped, whoever changed it.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import type { Seat } from "../../chat/lobby.ts";
import type { Image } from "../../core/domain.ts";
import type { Secrets } from "../../core/secrets.ts";
import type { BotStatus, ChannelMsg, SlipMsg } from "../../core/wire.ts";
import { INBOX_CHAT } from "../../mail/inbox.ts";
import { ROUTINES_CHAT } from "../../reports/routines.ts";
import { type Handle, isAbort, sleep } from "../../std/aio.ts";
import { errorText, isOSError, pieces, resolveReal, unixNow } from "../../std/compat.ts";
import { APP_ARGS, secretRefusal } from "../commands/table.ts";
import { answerOf, Lines, labelOf, slipText, type Verb, verbs } from "../lines.ts";
import { type Project, steer } from "../project.ts";
import { answer, chatOf, listSlips, outcomeText } from "../slips.ts";

// ponytail: ASCII digits only (Python's isdigit also takes other scripts); widen if a user types them
export const DIGITS = /^[0-9]+$/;

interface Person {
  id: string;
  name: string;
}

/** A stranger's first message, waiting for the owner to Allow or Ignore. */
interface Request extends Person {
  text: string;
  at: number;
  chat: string;
}

const MAX_REQUESTS = 20;

interface Config<Id extends string | number> {
  name: string; // the bot's username, shown by `/<app>`
  link: string; // how to reach the bot: t.me/<name>, or Discord's invite link; "" when unknown
  on: boolean;
  allow: Id[];
  names: Record<string, string>; // user id -> the name last seen
  requests: Request[]; // strangers waiting, 20 at most
  reports: boolean; // the inbox digest and the routines' reports go to the app too
  owner: Id | null; // the one allowed account whose DM is the owner's; null = none
  channels: string[]; // Discord: the server channels opened for work, where an allowed user has code written
}

/** What the server lends the bridge: it owns the projects and the commands. */
export interface Hub {
  current: () => Project; // the project the web UI shows: a new turn runs there
  projects: () => Iterable<Project>; // every project built, whose messages to follow
  command: (p: Project, text: string, chat: string) => Promise<void>;
  known: () => string[]; // the repos /repo can switch to
  switch: (ws: string) => void;
  loggedIn: () => Promise<boolean>;
  changed: () => void; // requests, allow or names changed, or a command changed the config
}

/** One chat's outbox, sent once a second. */
export interface Out {
  lines: Lines;
  text: string;
  turn: Handle<void> | null; // its lobby turn, while one runs
  live: boolean; // its developer is writing (a turn a command started too)
  slips: [Project, SlipMsg][];
}

/** What a transport hands `receive` for one message of a user. */
interface Incoming<Id extends string | number> {
  user: Id;
  who: string; // the sender's name now, as the app shows it
  chat: string; // `<name>:<chat>`, the key of the chat's outbox and log
  text: string; // as typed, or the caption of an image
  images: () => Promise<Image[]>; // fetched only for an allowed user
  reply: (text: string) => Promise<void>; // plain text back to where it came from
  /** Someone in a server channel (see `Seat`): no `/` command runs, and the model hears who speaks. A DM has none: `receive` gives a member's DM its seat. */
  seat?: Seat;
}

/** What a chat is told when it presses a slip that a restart made it forget. */
export const RESTART =
  "This slip is from before a restart: /approve or /reject <what to change> answers what waits now.";

/** What a button or a modal of a slip that is gone is answered with: answered elsewhere, or withdrawn. */
export const STALE =
  "that slip is not waiting any more; /approve or /reject answers what waits now";

/** A button of a slip: the answer it gives, what it says, and the id the app sends back (`<letter><key>`). */
export interface Choice {
  verb: Verb;
  label: string;
  id: string;
}

const LETTERS: Record<Verb, string> = { approve: "a", chat: "c", reject: "r", deny: "d" };

/** The buttons of the slip `ask`, sent as `key`. */
export function choices(ask: SlipMsg, key: string): Choice[] {
  return verbs(ask).map((verb) => ({ verb, label: labelOf(verb, ask), id: LETTERS[verb] + key }));
}

/** The answer a button id (`<letter><key>`) gives, or null for an id that is none. */
export function verbOf(id: string): Verb | null {
  return (Object.keys(LETTERS) as Verb[]).find((v) => LETTERS[v] === id[0]) ?? null;
}

/** What an allowed user who is not the owner is told when they press a slip. */
export const OWNER_ANSWERS = "only the owner of this bot answers this, in the web UI";

/** What a member's DM is told for a command that is not `/start` or `/stop`. */
const OWNER_COMMANDS = "commands are for the owner of this bot";

/** An image larger than this (bytes) is not downloaded or sent to the model. */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;

const WELCOME =
  "luxebots: you're in. Write what you need; what I change waits for the owner of this bot to approve it.";
const WELCOME_OWNER =
  "luxebots: you're the owner of this bot. Write what you need; a feature's gates come here with Approve / Reject.";

// A fenced or inline code span (left alone), or a markdown link `[label](url "title")`; the url may hold one level of parentheses.
const CODE_OR_LINK =
  /(```[\s\S]*?(?:```|$)|~~~[\s\S]*?(?:~~~|$)|`[^`\n]*`)|\[([^[\]]*)\]\(\s*((?:[^\s()]|\([^\s()]*\))+)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g;

/**
 * `text` with each markdown link `[label](url)` whose label is not the URL itself written `label
 * (url)`: Discord and Slack render a masked link as its label alone, which can hide where it goes.
 * Code is left alone; a link still being streamed (no closing `)`) is left until it is whole;
 * text already rewritten comes out as it went in.
 */
export function plainLinks(text: string): string {
  let out = text;
  for (let before = ""; before !== out; ) {
    before = out;
    out = before.replace(CODE_OR_LINK, (all, code?: string, label?: string, url?: string) => {
      if (code !== undefined) return code;
      const l = (label as string).trim();
      return l === url ? all : l ? `${l} (${url})` : (url as string);
    });
  }
  return out;
}

/**
 * One bot's file, `<root>/<name>.json`: its name, on/off, the users allowed, the
 * strangers waiting and what each is called. Every change is written and reported to `changed`.
 */
export class BotFile<Id extends string | number> {
  private readonly file: string;
  private readonly changed: () => void;
  private readonly config: Config<Id>;
  private readonly strangers = new Set<Id>(); // asked this run: silent after the first message

  constructor(file: string, changed: () => void) {
    this.file = file;
    this.changed = changed;
    const saved = (existsSync(file) ? JSON.parse(readFileSync(file, "utf-8")) : {}) as Partial<
      Config<Id>
    >;
    this.config = {
      name: saved.name ?? "",
      on: saved.on ?? true,
      allow: saved.allow ?? [],
      reports: saved.reports ?? true,
      owner: saved.owner ?? null,
      link: saved.link ?? "",
      names: saved.names ?? {},
      requests: saved.requests ?? [],
      channels: saved.channels ?? [],
    };
  }

  get name(): string {
    return this.config.name;
  }
  get link(): string {
    return this.config.link;
  }
  get on(): boolean {
    return this.config.on;
  }
  get reports(): boolean {
    return this.config.reports;
  }
  get owner(): Id | null {
    return this.config.owner;
  }
  get allow(): readonly Id[] {
    return this.config.allow;
  }
  get requests(): readonly Request[] {
    return this.config.requests;
  }
  get channels(): readonly string[] {
    return this.config.channels;
  }

  /**
   * A message of `user`: "in" for an allowed one (a name is kept), "asked" for a stranger's
   * first, now kept as a request, "quiet" for any later one.
   */
  knock(user: Id, who: string, text: string, chat: string): "in" | "asked" | "quiet" {
    const c = this.config;
    if (!c.allow.includes(user)) {
      if (this.strangers.has(user)) return "quiet";
      this.strangers.add(user);
      if (c.requests.some((r) => r.id === String(user))) return "quiet"; // still waiting, from before a restart
      c.requests.push({
        id: String(user),
        name: who,
        text: text.trim().slice(0, 200) || "(a photo)",
        at: unixNow(),
        chat,
      });
      if (c.requests.length > MAX_REQUESTS) c.requests.splice(0, c.requests.length - MAX_REQUESTS);
      this.save();
      return "asked";
    }
    if (!c.names[String(user)] && who) {
      c.names[String(user)] = who;
      this.save();
    }
    return "in";
  }

  /** `allow`, `deny` or `ignore` for `id`: its request, if it had one, which is now gone. */
  answer(verb: "allow" | "deny" | "ignore", id: Id): Request | undefined {
    const c = this.config;
    const key = String(id);
    const request = c.requests.find((r) => r.id === key);
    c.requests = c.requests.filter((r) => r.id !== key);
    if (verb === "ignore") {
      this.strangers.add(id); // a request from before a restart: silent for the rest of this run too
      this.save();
      return request;
    }
    if (verb === "allow") this.strangers.delete(id); // removed later, they ask again
    if (verb === "allow" && !c.allow.includes(id)) c.allow.push(id);
    else if (verb === "deny" && c.allow.includes(id)) c.allow.splice(c.allow.indexOf(id), 1);
    if (verb === "deny") {
      delete c.names[key];
      if (c.owner === id) c.owner = null;
    } else if (request) c.names[key] = request.name;
    this.save();
    return request;
  }

  /** `id` is the owner (it is allowed too, and its waiting request is answered as `allow` does), or null: no owner. */
  setOwner(id: Id | null): Request | undefined {
    if (id === null) {
      this.config.owner = null;
      this.save();
      return undefined;
    }
    this.config.owner = id;
    return this.answer("allow", id);
  }

  /** A token the app accepted: the bot is on (`keepOn`: a new token of a bot that was already there leaves it as it was). */
  connected(name: string, link: string, keepOn = false): void {
    const c = this.config;
    c.name = name;
    c.link = link;
    if (!keepOn) c.on = true;
    this.save();
  }

  /** No bot any more; its users stay for the next token. */
  disconnected(): void {
    const c = this.config;
    c.name = "";
    c.link = "";
    c.requests = []; // a card with no bot cannot show them, a new bot cannot greet them
    this.strangers.clear();
    c.on = false;
    this.save();
  }

  /** The link to a bot saved from before links were kept; its owner is not told (it is built). */
  relink(link: string): void {
    this.config.link = link;
    this.write();
  }

  set(field: "on" | "reports", v: boolean): void {
    this.config[field] = v;
    this.save();
  }

  /** The server channel `id` is opened for work (`on`) or no longer. */
  channel(id: string, on: boolean): void {
    const c = this.config;
    c.channels = c.channels.filter((x) => x !== id);
    if (on) c.channels.push(id);
    this.save();
  }

  /** The users and the waiting requests, as the web UI shows them. */
  rows(): Pick<BotStatus, "allow" | "requests"> {
    const c = this.config;
    return {
      allow: c.allow.map((id) => ({ id: String(id), name: c.names[String(id)] ?? "" })),
      requests: c.requests.map(({ id, name, text, at }) => ({ id, name, text, at })),
    };
  }

  private save(): void {
    this.write();
    this.changed();
  }

  private write(): void {
    writeFileSync(this.file, JSON.stringify(this.config, null, 1), {
      encoding: "utf-8",
      mode: 0o600,
    });
  }
}

type Failure = { kind: "poll" | "gateway" | "event" | "send" | "pump" | "token"; text: string };

export abstract class ChatBridge<Id extends string | number> {
  /** Every chat's outbox: for the subclasses, which test it through a probe. */
  protected readonly outs = new Map<string, Out>();

  protected readonly hub: Hub;
  protected readonly file: BotFile<Id>;
  private readonly secrets: Secrets;
  /** the store's names of this app's tokens, in the order `token` words them */
  private readonly tokenNames: readonly string[];
  /** the tokens the client in use was made from, as `stored` words them; "": no client */
  private live = "";
  private adopting: Promise<void> = Promise.resolve();
  readonly name: string; // "telegram": the file, the command and the chats' prefix
  readonly label: string; // "Telegram": what a user reads
  protected readonly prefix: string; // "telegram:"

  /** The last thing that failed: a poll (cleared by the next), a send, an event; one at a time. */
  private failure: Failure | null = null;
  private readonly pumps = new Map<Project, AbortController>(); // a project -> its follower
  // ponytail: in memory, a slip from before a restart answers "use /approve"
  private readonly slips = new Map<string, [Project, string, SlipMsg]>();
  private readonly rejecting = new Map<string, [Project, SlipMsg]>(); // chat -> slip
  protected readonly taken = new Set<string>(); // slip keys answered or gone: the last 200 (tests count them)

  /** `name` is the app's, lower case: `<root>/<name>.json`, `/<name>`, chats `<name>:…`. */
  protected constructor(
    root: string,
    hub: Hub,
    name: string,
    secrets: Secrets,
    tokenNames: readonly string[],
  ) {
    this.hub = hub;
    this.secrets = secrets;
    this.tokenNames = tokenNames;
    this.name = name;
    this.label = name[0].toUpperCase() + name.slice(1);
    this.prefix = `${name}:`;
    this.file = new BotFile(path.join(root, `${name}.json`), () => hub.changed());
    for (const n of tokenNames) secrets.on(n, () => this.adopt());
  }

  /** The tokens in the store as `connect` takes them (joined by a space); "" while one is missing. */
  protected stored(): string {
    const tokens = this.tokenNames.map((n) => this.secrets.get(n));
    return tokens.every((t) => t !== null) ? tokens.join(" ") : "";
  }

  /** What a subclass's constructor makes its client from: the stored tokens, which the bridge then counts as in use. */
  protected start(): string {
    this.live = this.stored();
    return this.live;
  }

  /** The store's value of each name for what `/<name> token` was given. */
  protected tokenValues(token: string): Record<string, string> {
    return { [this.tokenNames[0]]: token };
  }

  /** A token changed in the store: one at a time, a client is made from the new tokens or dropped with them. */
  private adopt(): void {
    this.adopting = this.adopting.then(() => this.follow());
  }

  /** Settles once the changes of the store seen so far are followed (tests wait for it). */
  adopted(): Promise<void> {
    return this.adopting;
  }

  private async follow(): Promise<void> {
    const token = this.stored();
    if (token === this.live) return; // what `/<name> token` or `disconnect` itself wrote
    if (token === "") {
      this.drop();
      this.live = "";
      this.failure = null;
      this.file.disconnected();
      return;
    }
    try {
      const bot = await this.connect(token);
      this.failure = null;
      this.file.connected(bot.name, bot.link, this.live !== "");
      this.live = token;
    } catch (e) {
      // the client in use stays as it was; the card says why the new token is not used
      this.fail("token", `token refused: ${errorText(e)}`);
    }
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
    return pieces(text, this.limit);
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
    choices: Choice[],
  ): Promise<void>;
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
    const flushing = this.flushing(stopFlushing.signal);
    flushing.catch(() => {});
    try {
      await this.serve(signal);
    } catch (e) {
      if (!isAbort(e)) throw e;
    } finally {
      for (const c of this.pumps.values()) c.abort();
      this.pumps.clear();
      stopFlushing.abort();
      // not awaited: a send in flight has no signal, and shutdown must not wait for the app
    }
  }

  /** One message of an allowed user, or the first of a stranger. */
  protected async receive(m: Incoming<Id>): Promise<void> {
    if (!(m.seat === "guest" || (await this.admit(m)))) return;
    // a DM is the owner's or a member's; a server thread keeps the seat its transport gave
    const member = m.seat === undefined && !this.owns(m.user);
    if (member) this.rejecting.delete(m.chat); // a Reject's reason can only be the owner's
    const seat: Seat | undefined = member ? "member" : m.seat;
    const chat = m.chat;
    const text = m.text.trim();
    const images = await m.images();
    const p = this.hub.current();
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
      else await this.slash(p, chat, text, member);
      return;
    }
    const r = this.rejecting.get(chat);
    this.rejecting.delete(chat);
    if (r !== undefined) {
      // the calls that wait are denied with these words first, as for any message typed here
      await this.denyCalls(r[0], chat, text);
      await this.decide(r[0], chat, r[1], "reject", text);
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
    images: Image[],
    seat?: Seat,
  ): Promise<void> {
    if (!(await this.hub.loggedIn())) {
      await p.channels.notify(chat, "not logged in: type /login in the web UI");
      return;
    }
    const sent = steer(p, chat, text, { images, seat });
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

  /** A `/` command typed in a chat: a member's DM takes only `/start` and `/stop`; otherwise a pending Reject reason is dropped, then the command runs. */
  private async slash(p: Project, chat: string, text: string, member: boolean): Promise<void> {
    const say = (t: string) => p.channels.notify(chat, t);
    const i = text.indexOf(" ");
    const [cmd, arg] = i < 0 ? [text, ""] : [text.slice(0, i), text.slice(i + 1)];
    if (member && cmd !== "/stop" && !(cmd === "/start" && this.hello !== null)) {
      await say(OWNER_COMMANDS);
      return;
    }
    const r = this.rejecting.get(chat);
    this.rejecting.delete(chat);
    if (r !== undefined) {
      const how = r[1].kind === "gate" ? ` ${r[1].channel}` : "";
      await say(`not rejected: \`/reject${how} <what to change>\``);
    }
    if (cmd === "/start" && this.hello !== null) {
      await say(this.hello);
    } else if (cmd === "/repo") {
      await say(this.repo(arg.trim()));
    } else if (cmd === "/stop") {
      await say(this.stop(chat) ? "stopping" : "nothing is running here");
    } else if (cmd === "/steer" && arg.trim() !== "") {
      await this.speak(p, chat, arg.trim(), []); // as if typed: the turn it starts is this chat's, so Stop sees it
    } else {
      await this.hub.command(p, text, chat);
    }
  }

  /** Cancel the chat's running turn; false when none runs. */
  protected stop(chat: string): boolean {
    const turn = this.outs.get(chat)?.turn;
    if (!turn || turn.done) return false;
    turn.abort();
    return true;
  }

  private repo(arg: string): string {
    const repos = this.hub.known();
    const now = resolveReal(this.hub.current().repo);
    if (!arg) {
      const rows = repos.map((r, i) => `${i + 1}. ${r}${r === now ? " (now)" : ""}`);
      return `projects (\`/repo <n>\` switches):\n${rows.join("\n")}`;
    }
    if (!DIGITS.test(arg) || Number(arg) < 1 || Number(arg) > repos.length) {
      return `usage: /repo <1..${repos.length}>`;
    }
    this.hub.switch(repos[Number(arg) - 1]);
    return `now in ${repos[Number(arg) - 1]}`;
  }

  /**
   * The slip a button belongs to, left in place: Discord's Reject reads it to open its modal,
   * and only the modal's submit `takeSlip`s it, so a closed modal leaves the buttons working.
   */
  protected slip(key: string): [Project, string, SlipMsg] | undefined {
    return this.slips.get(key);
  }

  /** The slip a button answers (once: it is forgotten), or undefined after a restart. */
  protected takeSlip(key: string): [Project, string, SlipMsg] | undefined {
    const slip = this.slips.get(key);
    this.slips.delete(key);
    return slip;
  }

  /** The slip `key` is answered or gone (answered elsewhere, withdrawn): remembered (the last 200) so a late press is not taken for a restart's. */
  protected markAnswered(key: string): void {
    this.taken.add(key);
    if (this.taken.size > 200) this.taken.delete(this.taken.values().next().value as string);
  }

  /** What a press on the slip `key` finds: it waits (`live`), was answered or gone in this run (`answered`), or was never seen (`unknown`: the app restarted). */
  protected press(key: string): "live" | "answered" | "unknown" {
    if (this.slips.has(key)) return "live";
    return this.taken.has(key) ? "answered" : "unknown";
  }

  /** The slips are forgotten (another bot's): so are the keys of the answered ones. */
  protected forgetAnswered(): void {
    this.taken.clear();
  }

  /** The chat's next plain message is the reason to reject `ask` with (see `receive`). */
  protected expectReason(chat: string, p: Project, ask: SlipMsg): void {
    this.rejecting.set(chat, [p, ask]);
  }

  /** The words a human typed instead of answering: the tool calls of `chat` that wait are denied with them. */
  private async denyCalls(p: Project, chat: string, text: string): Promise<void> {
    const reason = `the human sent a message instead: ${text}`;
    for (let key = p.lobby.asking(chat).tool; key !== null; key = p.lobby.asking(chat).tool) {
      if (!("note" in (await answer(p, chat, key, { approved: false, reason, chat })))) return;
    }
  }

  /** Answer the slip with `verb` through the funnel (`reason`: what to change), and tell the chat what came of it. */
  protected async decide(
    p: Project,
    chat: string,
    ask: SlipMsg,
    verb: Verb,
    reason = "",
  ): Promise<void> {
    const done = await answer(p, ask.channel, ask.key, {
      ...answerOf(verb),
      reason,
      chat,
    });
    await p.channels.notify(chat, outcomeText(ask, done));
  }

  /** The part of a slip a Reject sends back: "the plan", "the change". */
  protected target(ask: SlipMsg | undefined): string {
    return `the ${ask?.kind === "gate" ? ask.gate : "change"}`;
  }

  /** What a Reject asks the human: what should change, in the gate or in the change. */
  protected what(ask: SlipMsg): string {
    return ask.kind === "gate" ? `${this.target(ask)} of feature ${ask.channel}` : this.target(ask);
  }

  // -- out ------------------------------------------------------------------------------

  /** The chat's outbox, made when it has none. */
  protected out(chat: string, root?: string): Out {
    let out = this.outs.get(chat);
    if (out === undefined) {
      out = {
        lines: new Lines(new Set(), chat, true),
        text: "",
        turn: null,
        live: false,
        slips: [],
      };
      this.outs.set(chat, out);
    }
    if (root !== undefined) out.lines.inRepo(root); // the project in view now (`/repo` switches it)
    return out;
  }

  /** A follower for every project built since the last look. */
  protected startPumps(): void {
    for (const p of this.hub.projects()) {
      if (!this.pumps.has(p)) {
        const c = new AbortController();
        this.pumps.set(p, c);
        this.pump(p, c.signal).catch((e) => {
          this.fail("pump", errorText(e));
        });
      }
    }
  }

  private async pump(p: Project, signal: AbortSignal): Promise<void> {
    const q = p.channels.subscribe();
    try {
      // what waits already: nothing pushes a slip that was there before the bridge subscribed
      for (const ask of listSlips(p)) await this.take(p, ask);
      while (true) {
        const msg = await q.get(signal);
        try {
          await this.take(p, msg);
        } catch (e) {
          // one odd message must not stop the rest
          this.fail("pump", errorText(e));
        }
      }
    } catch (e) {
      if (!isAbort(e)) throw e;
    } finally {
      p.channels.unsubscribe(q);
    }
  }

  /** `msg` into the outbox of the chat it belongs to, if any. */
  private take(p: Project, msg: ChannelMsg): Promise<void> | void {
    const fid = msg.channel ?? "";
    if (fid === INBOX_CHAT || fid === ROUTINES_CHAT) {
      if (msg.type === "notify" && this.file.reports && this.connected) {
        return this.report(`\n${msg.text}\n`);
      }
      return;
    }
    const chat = chatOf(p, fid);
    if (!chat.startsWith(this.prefix)) return;
    const out = this.out(chat, p.repo);
    const own = msg.type === "trace" && (msg.parent ?? null) === null ? msg.kind : null;
    if (fid !== chat) {
      out.lines.watch(fid);
    } else if (own === "delta") {
      out.live = true;
    } else if (own === "result" || msg.type === "notify") {
      out.live = false;
    }
    const asks = out.lines.asks.length;
    const line = out.lines.call(msg);
    if (line && out.lines.asks.length === asks) out.text += line; // a slip goes out on its own
    if (msg.type === "decision") {
      // answered elsewhere, or withdrawn (a new turn): the buttons of a slip already sent must not answer
      // what the lobby may put up again under the same key, and a Reject reason waiting for it goes nowhere
      const same = (a: SlipMsg) => a.channel === fid && a.key === msg.key;
      out.slips = out.slips.filter(([, a]) => !same(a));
      for (const [key, [q, , a]] of [...this.slips]) {
        if (q === p && same(a)) {
          this.slips.delete(key);
          this.markAnswered(key);
        }
      }
      const r = this.rejecting.get(chat);
      if (r !== undefined && r[0] === p && same(r[1])) this.rejecting.delete(chat);
    }
    for (const ask of out.lines.takeAsks()) {
      // a slip put up again replaces the one still waiting to go out
      out.slips = out.slips.filter(([, a]) => a.channel !== ask.channel || a.key !== ask.key);
      out.slips.push([p, ask]);
    }
  }

  private async report(text: string): Promise<void> {
    const owner = this.file.owner;
    if (owner !== null) this.out(await this.reportChat(owner)).text += text;
  }

  private async flushing(signal: AbortSignal): Promise<void> {
    try {
      while (true) {
        this.startPumps(); // every project built since the last tick, connected or not
        await sleep(1000, signal);
        if (!(this.connected && this.file.on)) continue;
        for (const [chat, out] of [...this.outs]) {
          if (signal.aborted) return;
          try {
            await this.flush(chat, out);
          } catch (e) {
            // ponytail: dropped, not retried
            this.fail("send", errorText(e));
            out.text = "";
            out.slips = [];
          }
        }
      }
    } catch (e) {
      if (!isAbort(e)) throw e;
    }
  }

  /**
   * Whole messages out; a running turn's last piece shown by `writing`; then gate slips. Text
   * that streams in while the whole messages go out waits after that last piece.
   */
  protected async flush(chat: string, out: Out): Promise<void> {
    if (out.turn?.done) {
      // every line of it is out: none to come
      out.turn = null;
      out.live = false;
    }
    const running = out.live || out.turn !== null;
    const taken = out.text;
    const parts = this.split(plainLinks(taken));
    const tail =
      running && parts.length > 0 && out.slips.length === 0 ? (parts.pop() as string) : "";
    for (const part of parts) await this.sendText(chat, part);
    out.text = tail + out.text.slice(taken.length);
    await this.writing(chat, out.slips.length > 0, tail, running);
    for (let s = out.slips.shift(); s !== undefined; s = out.slips.shift()) {
      const [p, ask] = s;
      const key = randomBytes(4).toString("hex");
      this.slips.set(key, [p, chat, ask]);
      const slip = slipText(ask);
      const cut = this.split(slip);
      await this.sendSlip(chat, cut.length > 0 ? cut : [slip], key, choices(ask, key));
    }
  }

  // -- /<name> --------------------------------------------------------------------------

  /** `/<name>`, typed in the web UI (the VS Code path refuses `token`). Never echoes the token. */
  async command(arg: string): Promise<string> {
    const f = this.file;
    const w = arg.split(/\s+/).filter(Boolean);
    if (w.length === 0) {
      if (!this.connected) return this.noBot;
      const who = f.allow.join(", ") || `nobody yet (/${this.name} allow <user id>)`;
      const owner =
        f.owner === null
          ? `no owner (/${this.name} owner <user id> gives that account the commands, the gate slips and the reports)`
          : `owner ${f.owner}`;
      const error = this.error ? `; last error: ${this.error}` : "";
      const rows = f.requests.map((r) => `${r.name} (${r.id})`).join(", ");
      const waiting = rows ? `; waiting: ${rows}: /${this.name} allow <id> or ignore <id>` : "";
      const line = `${this.label} @${f.name}: ${f.on ? "on" : "off"}, for ${who}; ${owner}; reports ${f.reports ? "on" : "off"}${waiting}${error}`;
      return f.allow.length === 0 && this.reach ? `${line}. To reach it: ${this.reach}` : line;
    }
    if (w[0] === "token" && w.length >= 2 && w.length <= 1 + this.tokenWords) {
      const token = w.slice(1).join(" ");
      let bot: { name: string; link: string };
      try {
        bot = await this.connect(token);
      } catch (e) {
        if (!isOSError(e)) throw e;
        return `token refused: ${errorText(e)}`;
      }
      this.failure = null;
      this.live = token;
      this.secrets.setAll(this.tokenValues(token), { verified: true });
      f.connected(bot.name, bot.link);
      return this.reach
        ? `connected as @${f.name}. ${this.reach}`
        : `connected as @${f.name}. Message it from ${this.label}: it waits under Connections in the web UI until you Allow it (or /${this.name} allow <id>)`;
    }
    if (w[0] === "disconnect" && w.length === 1) {
      this.drop();
      this.failure = null;
      this.live = "";
      for (const n of this.tokenNames) this.secrets.drop(n);
      f.disconnected();
      return `${this.label} disconnected; its users stay for the next token`;
    }
    if ((w[0] === "allow" || w[0] === "deny" || w[0] === "ignore") && w.length === 2) {
      const id = this.parseUser(w[1]);
      if (id !== null) return this.person(w[0], id);
    }
    if (w[0] === "owner" && w.length === 2) {
      if (w[1] === "none") {
        f.setOwner(null);
        return `${this.label} has no owner now: no chat runs commands, answers slips or gets reports`;
      }
      const id = this.parseUser(w[1]);
      if (id !== null) {
        await this.welcome(f.setOwner(id), WELCOME_OWNER);
        return `${this.label}: ${id} is the owner: its DM has the commands, the gate slips and the reports`;
      }
    }
    if ((w[0] === "on" || w[0] === "off") && w.length === 1) {
      f.set("on", w[0] === "on");
      return `${this.label} ${w[0]}`;
    }
    if (w[0] === "reports" && (w[1] === "on" || w[1] === "off") && w.length === 2) {
      f.set("reports", w[1] === "on");
      return `inbox digest and routine reports in ${this.label}: ${w[1]}`;
    }
    return `usage: /${this.name} ${APP_ARGS}`;
  }

  /** `allow`, `deny` or `ignore` for one user id; an allowed stranger is told so. */
  private async person(verb: "allow" | "deny" | "ignore", id: Id): Promise<string> {
    const request = this.file.answer(verb, id);
    if (verb === "ignore") {
      return request ? `ignored ${request.name} (${id})` : `no request from ${id}`;
    }
    if (verb === "allow") await this.welcome(request, WELCOME);
    return `${this.label} is for ${this.file.allow.join(", ") || "nobody"}`;
  }

  /** `greeting` to the chat of a stranger who was waiting, when there was one. */
  private async welcome(request: Request | undefined, greeting: string): Promise<void> {
    if (!request) return;
    try {
      await this.sendText(request.chat, greeting);
    } catch (e) {
      this.fail("send", errorText(e));
    }
  }

  /** What the web UI shows of the bot: never the token. */
  status(): BotStatus {
    const f = this.file;
    return {
      app: this.name,
      label: this.label,
      connected: this.connected,
      name: f.name,
      link: f.link,
      on: f.on,
      reports: f.reports,
      owner: f.owner === null ? "" : String(f.owner),
      error: this.error,
      ...f.rows(),
    };
  }
}
