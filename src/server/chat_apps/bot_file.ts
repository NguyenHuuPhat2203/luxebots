/** One chat bot's file `<root>/<name>.json`: who is allowed, who waits, the owner, and the slips whose buttons survive a restart. */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import type { BotStatus, SlipMessage } from "../../core/wire.ts";
import { unixNow } from "../../std/compat.ts";

/** A server user a chat app's account is mapped to (company server). */
export interface Account {
  name: string;
  admin: boolean;
}

interface Person {
  id: string;
  name: string;
}

/** A stranger's first message, waiting for the owner to Allow or Ignore. */
export interface Request extends Person {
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
  readonly ask: SlipMessage;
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
