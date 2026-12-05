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
import type { Image, Toolkit } from "../../core/domain.ts";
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
const MAX_SAVED_SLIPS = 100;

/** A gate or change slip persisted across restarts so its buttons keep working. */
export interface SavedSlip {
  readonly key: string;
  readonly repo: string;
  readonly user: string;
  readonly chat: string;
  readonly ask: SlipMsg;
  readonly posted?: { readonly channel: string; readonly ts: string; readonly text: string };
}

interface Config<Id extends string | number> {
  name: string; // the bot's username, shown by `/<app>`
  link: string; // how to reach the bot: t.me/<name>, or Discord's invite link; "" when unknown
  on: boolean;
  allow: Id[];
  names: Record<string, string>; // user id -> the name last seen
  requests: Request[]; // strangers waiting, 20 at most
  reports: boolean; // the inbox digest and the routines' reports go to the app too
  owner: Id | null; // the one allowed account whose DM is the owner's; null = none
  channels: string[]; // server channels opened for work, where an allowed user has code written
  users: Record<string, string>; // company server: app user id -> server username
  chats: Record<string, string>; // company server: a DM's chat id -> the app user id that wrote in it
  bot: string; // the bot the tokens belong to ("" when unknown), kept so a restart with the same tokens keeps the slips
  slips: SavedSlip[]; // gate and change slips whose buttons survive a restart
}

/** What the server lends the bridge: it owns the projects and the commands. */
export interface Hub {
  current: (user?: string) => Project; // the project the web UI shows (per user on a company server)
  projects: () => Iterable<Project>; // every project built, whose messages to follow
  command: (p: Project, text: string, chat: string, opts?: { admin?: boolean }) => Promise<void>;
  known: (user?: string) => string[]; // the repos /repo can switch to
  switch: (ws: string, user?: string) => void;
  loggedIn: () => Promise<boolean>;
  changed: () => void; // requests, allow or names changed, or a command changed the config
  /** Company server: looks up a registered server user; undefined on a personal install. */
  user?: (name: string) => { name: string; admin: boolean } | null;
  /** Company server: the readonly kit agents get when no editor lends tools (`NO_TOOLS`). */
  nothing?: Toolkit;
}

/** What an app with server channels says of `channel add|remove <id>`: which ids are one, the refusal, and what a bot with no channel open does there. */
export interface WorkChannels {
  readonly valid: RegExp;
  readonly refusal: string;
  readonly unopened: string;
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

/** Sent when a non-allowed user mentions the bot in a working channel. */
export const WORK_ONLY =
  "luxebots: in this channel I work only with the people the owner allowed; ask me in another channel.";

/** Images one guest message carries. */
export const GUEST_IMAGES = 4;

const ONE_AT_A_TIME = "luxebots: one question at a time: wait for my answer in your other thread";
const BUSY = "luxebots: busy with other questions: ask again in a minute";
const ALL_TODAY = "luxebots: that is all for today here; the owner of this bot can do more";
const GUEST_DAY = 20; // messages a guest may send a day
const GUESTS_DAY = 200; // messages all guests may send a day
const GUEST_TURNS = 3; // guest turns that run at once

/**
 * Per-guest and workspace-wide rate limits for read-only guest threads in Discord and Slack:
 * 20 messages/day per guest, 200/day total (UTC), one running thread per guest, 3 at once.
 */
export class GuestLimiter {
  // ponytail: in memory, so a restart gives the guests a new day; a file if it matters
  private day = 0;
  private readonly spent = new Map<string, number>();
  private spentAll = 0;
  private readonly told = new Set<string>();
  private readonly active = new Map<string, string>(); // chat -> guest user id
  private readonly now: () => number;

  constructor(now: () => number = () => Date.now()) {
    this.now = now;
  }

  /** Null when the message may go on; "" to ignore silently; a notice to post otherwise. */
  check(user: string, chat: string, running: (chat: string) => boolean): string | null {
    const day = Math.floor(this.now() / 86_400_000);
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
    if (running(chat)) return null;
    let turns = 0;
    for (const [other, who] of [...this.active]) {
      if (!running(other)) {
        this.active.delete(other);
        continue;
      }
      turns++;
      if (who === user) return ONE_AT_A_TIME;
    }
    if (turns >= GUEST_TURNS) return BUSY;
    this.active.set(chat, user);
    return null;
  }
}

const ALLOWED_UNMAPPED =
  "luxebots: you're allowed, but an admin still has to map you to a server account before you can talk.";

const UNMAPPED =
  "luxebots: your account is not mapped to a server user yet (ask the admin to run /<app> map <id> <user>).";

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
      channels: Array.isArray(saved.channels) ? saved.channels : [],
      users: saved.users && typeof saved.users === "object" ? saved.users : {},
      chats: saved.chats && typeof saved.chats === "object" ? saved.chats : {},
      bot: saved.bot ?? "",
      slips: Array.isArray(saved.slips) ? saved.slips : [],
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
  get users(): Readonly<Record<string, string>> {
    return this.config.users;
  }
  get chats(): Readonly<Record<string, string>> {
    return this.config.chats;
  }
  get bot(): string {
    return this.config.bot;
  }
  get slips(): readonly SavedSlip[] {
    return this.config.slips;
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
      delete c.users[key];
      this.unbind(key);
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
    c.bot = "";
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

  /** Maps `id` to a company server `user` (also allowing `id`), or removes the mapping when `user` is null. */
  mapUser(id: Id, user: string | null): Request | undefined {
    const key = String(id);
    if (user === null) {
      delete this.config.users[key];
      this.unbind(key);
      this.save();
      return undefined;
    }
    this.config.users[key] = user;
    return this.answer("allow", id);
  }

  /** Company server: `chat`, a DM, is `user`'s (they wrote in it); kept so its output still reaches it after a restart. */
  bind(chat: string, user: Id): void {
    const key = String(user);
    if (this.config.chats[chat] === key) return;
    this.config.chats[chat] = key;
    this.write();
  }

  /** The bot the tokens now belong to. */
  setBot(id: string): void {
    this.config.bot = id;
    this.write();
  }

  /** No DM is `key`'s any more. */
  private unbind(key: string): void {
    for (const [chat, id] of Object.entries(this.config.chats)) {
      if (id === key) delete this.config.chats[chat];
    }
  }

  /** Persists a gate/change slip so its buttons still work after a restart (no SSE broadcast). */
  saveSlip(entry: SavedSlip): void {
    const list = this.config.slips.filter((s) => s.key !== entry.key);
    list.push(entry);
    if (list.length > MAX_SAVED_SLIPS) list.splice(0, list.length - MAX_SAVED_SLIPS);
    this.config.slips = list;
    this.write();
  }

  /** Looks up a persisted slip by its button key. */
  slip(key: string): SavedSlip | undefined {
    return this.config.slips.find((s) => s.key === key);
  }

  /** Forgets a persisted slip once it is answered, withdrawn or expired. */
  dropSlip(key: string): void {
    const before = this.config.slips.length;
    this.config.slips = this.config.slips.filter((s) => s.key !== key);
    if (this.config.slips.length !== before) this.write();
  }

  /** Forgets every persisted slip (bot disconnected or switched to another bot). */
  clearSlips(): void {
    if (this.config.slips.length === 0) return;
    this.config.slips = [];
    this.write();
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

  /** True when this bridge runs on a company server (multi-user). */
  protected get company(): boolean {
    return this.hub.user !== undefined;
  }

  /** The company server user `id` is mapped to (and still registered), or null. */
  protected mappedUser(id: Id): { name: string; admin: boolean } | null {
    return this.accountOf(String(id));
  }

  private accountOf(appId: string): { name: string; admin: boolean } | null {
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
    return this.outs.get(chat)?.turn?.done === false;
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
    let account: { name: string; admin: boolean } | null = null;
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
      else await this.slash(p, chat, text, member, account);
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

  /** A `/` command typed in a chat: a member's DM takes only `/start` and `/stop`; otherwise a pending Reject reason is dropped, then the command runs. */
  private async slash(
    p: Project,
    chat: string,
    text: string,
    member: boolean,
    account: { name: string; admin: boolean } | null,
  ): Promise<void> {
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
      await say(this.repo(arg.trim(), account?.name));
    } else if (cmd === "/stop") {
      await say(this.stop(chat) ? "stopping" : "nothing is running here");
    } else if (cmd === "/steer" && arg.trim() !== "") {
      await this.speak(p, chat, arg.trim(), []); // as if typed: the turn it starts is this chat's, so Stop sees it
    } else {
      await this.hub.command(p, text, chat, account ? { admin: account.admin } : undefined);
    }
  }

  /** Cancel the chat's running turn; false when none runs. */
  protected stop(chat: string): boolean {
    const turn = this.outs.get(chat)?.turn;
    if (!turn || turn.done) return false;
    turn.abort();
    return true;
  }

  private repo(arg: string, user?: string): string {
    const repos = this.hub.known(user);
    const cur = this.hub.current(user);
    const now = cur.workspace || resolveReal(cur.repo);
    if (repos.length === 0) return "no projects yet";
    if (!arg) {
      const rows = repos.map((r, i) => `${i + 1}. ${r}${r === now ? " (now)" : ""}`);
      return `projects (\`/repo <n>\` switches):\n${rows.join("\n")}`;
    }
    if (!DIGITS.test(arg) || Number(arg) < 1 || Number(arg) > repos.length) {
      return `usage: /repo <1..${repos.length}>`;
    }
    this.hub.switch(repos[Number(arg) - 1], user);
    return `now in ${repos[Number(arg) - 1]}`;
  }

  /** The key identifying a project on disk (workspace on a company server, real repo path on a personal install). */
  private repoKey(p: Project): string {
    return p.workspace || resolveReal(p.repo);
  }

  /** Rebinds a persisted slip from `<home>/<app>.json` if it is still waiting in its project. */
  private restoreSlip(key: string): "live" | "answered" | "unknown" {
    const saved = this.file.slip(key);
    if (saved === undefined) return "unknown";
    if (this.company && (!saved.user || this.hub.user?.(saved.user) === null)) {
      this.markAnswered(key);
      return "answered";
    }
    let p: Project | undefined;
    for (const candidate of this.hub.projects()) {
      if (candidate.user === saved.user && this.repoKey(candidate) === saved.repo) {
        p = candidate;
        break;
      }
    }
    if (p === undefined) {
      const cur = this.hub.current(saved.user || undefined);
      if (cur.user === saved.user && this.repoKey(cur) === saved.repo) p = cur;
    }
    if (p === undefined) return "unknown";
    const live = listSlips(p).find(
      (a) =>
        a.channel === saved.ask.channel &&
        a.key === saved.ask.key &&
        a.text === saved.ask.text &&
        chatOf(p, a.channel) === saved.chat,
    );
    if (live === undefined) {
      this.markAnswered(key);
      return "answered";
    }
    this.slips.set(key, [p, saved.chat, live]);
    return "live";
  }

  /**
   * The slip a button belongs to, left in place: Discord's Reject reads it to open its modal,
   * and only the modal's submit `takeSlip`s it, so a closed modal leaves the buttons working.
   */
  protected slip(key: string): [Project, string, SlipMsg] | undefined {
    if (!this.slips.has(key)) this.restoreSlip(key);
    return this.slips.get(key);
  }

  /** The slip a button answers (once: it is forgotten), or undefined after a restart. */
  protected takeSlip(key: string): [Project, string, SlipMsg] | undefined {
    if (!this.slips.has(key)) this.restoreSlip(key);
    const slip = this.slips.get(key);
    this.slips.delete(key);
    this.file.dropSlip(key);
    return slip;
  }

  /** The slip `key` is answered or gone (answered elsewhere, withdrawn): remembered (the last 200) so a late press is not taken for a restart's. */
  protected markAnswered(key: string): void {
    this.file.dropSlip(key);
    this.taken.add(key);
    if (this.taken.size > 200) this.taken.delete(this.taken.values().next().value as string);
  }

  /** What a press on the slip `key` finds: it waits (`live`), was answered or gone in this run (`answered`), or was never seen (`unknown`: the app restarted). */
  protected press(key: string): "live" | "answered" | "unknown" {
    if (this.slips.has(key)) return "live";
    if (this.taken.has(key)) return "answered";
    return this.restoreSlip(key);
  }

  /** The slips are forgotten (another bot's): so are the keys of the answered ones. */
  protected forgetAnswered(): void {
    this.taken.clear();
    this.file.clearSlips();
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
      // what waits already: rebind any slip already posted before a restart (no duplicate), and send the rest
      const waiting = listSlips(p);
      const repo = this.repoKey(p);
      const rebound = new Set<SlipMsg>();
      for (const saved of [...this.file.slips]) {
        if (saved.user !== p.user || saved.repo !== repo) continue;
        const match = waiting.find(
          (a) =>
            a.channel === saved.ask.channel &&
            a.key === saved.ask.key &&
            a.text === saved.ask.text &&
            chatOf(p, a.channel) === saved.chat,
        );
        if (match !== undefined) {
          this.slips.set(saved.key, [p, saved.chat, match]);
          rebound.add(match);
        } else {
          this.markAnswered(saved.key);
        }
      }
      for (const ask of waiting) {
        if (!rebound.has(ask)) await this.take(p, ask);
      }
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
    if (this.company && !this.chatBelongsTo(chat, p.user)) return;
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
      const repo = this.repoKey(p);
      for (const saved of [...this.file.slips]) {
        if (saved.user === p.user && saved.repo === repo && same(saved.ask)) {
          this.markAnswered(saved.key);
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

  /** On a company server: true only for a DM whose app user (bound when they wrote in it) is mapped to `serverUser`, who is still registered. */
  private chatBelongsTo(chat: string, serverUser: string): boolean {
    const appId = this.file.chats[chat];
    return appId !== undefined && this.accountOf(appId)?.name === serverUser;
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
      const posted = this.slipMeta(key);
      if (ask.kind !== "tool") {
        this.file.saveSlip({
          key,
          repo: this.repoKey(p),
          user: p.user,
          chat,
          ask,
          ...(posted ? { posted } : {}),
        });
      }
    }
  }

  // -- /<name> --------------------------------------------------------------------------

  /**
   * `/<name>`, typed in the web UI (the VS Code path refuses `token`). Never echoes the token.
   * Where the app has server channels (`workChannels`), `channel add|remove <id>` opens or closes one.
   */
  async command(arg: string): Promise<string> {
    const w = arg.split(/\s+/).filter(Boolean);
    const channels = this.workChannels;
    if (
      channels !== null &&
      !this.company &&
      w[0] === "channel" &&
      (w[1] === "add" || w[1] === "remove") &&
      w.length === 3
    ) {
      if (!channels.valid.test(w[2])) return channels.refusal;
      this.file.channel(w[2], w[1] === "add");
      return this.opened(channels);
    }
    const said = await this.basic(arg);
    if (said.startsWith("usage:")) {
      if (this.company) return `${said} or /${this.name} map <user id> <user|none>`;
      return channels === null ? said : `${said} or /${this.name} channel add|remove <channel id>`;
    }
    return channels !== null && !this.company && w.length === 0 && this.connected
      ? `${said}\n${this.opened(channels)}`
      : said;
  }

  /** The channels open for work, as `/<name>` says them. */
  private opened(channels: WorkChannels): string {
    const ids = this.file.channels;
    return ids.length > 0
      ? `work channels (allowed users have code written there): ${ids.join(", ")}`
      : `no work channel yet (/${this.name} channel add <channel id>): ${channels.unopened}`;
  }

  /** Everything `/<name>` takes that every app takes. */
  private async basic(arg: string): Promise<string> {
    const f = this.file;
    const w = arg.split(/\s+/).filter(Boolean);
    if (w.length === 0) {
      if (!this.connected) return this.noBot;
      const who = f.allow.join(", ") || `nobody yet (/${this.name} allow <user id>)`;
      const mapped = Object.entries(f.users)
        .map(([id, u]) => `${id} -> ${u}`)
        .join(", ");
      const owner = this.company
        ? mapped
          ? `mapped: ${mapped}`
          : `nobody mapped yet (/${this.name} map <user id> <server user>)`
        : f.owner === null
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
    if (w[0] === "map" && w.length === 3 && this.hub.user) {
      const id = this.parseUser(w[1]);
      if (id !== null) {
        if (w[2] === "none") {
          f.mapUser(id, null);
          return `${this.label}: ${id} is no longer mapped to a server user`;
        }
        const account = this.hub.user(w[2]);
        if (account === null) return `no server user ${w[2]}`;
        await this.welcome(
          f.mapUser(id, account.name),
          `luxebots: you're linked to ${account.name}. Write what you need; /lux help lists commands.`,
        );
        return `${this.label}: ${id} is mapped to ${account.name}`;
      }
    }
    if (!this.company && w[0] === "owner" && w.length === 2) {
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
    if (
      !this.company &&
      w[0] === "reports" &&
      (w[1] === "on" || w[1] === "off") &&
      w.length === 2
    ) {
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
    if (verb === "allow") {
      const mapped = !this.company || this.mappedUser(id) !== null;
      await this.welcome(request, mapped ? WELCOME : ALLOWED_UNMAPPED);
    }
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
      ...(this.company ? { users: { ...f.users } } : {}),
    };
  }
}
