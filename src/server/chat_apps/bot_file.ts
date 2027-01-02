import type { BotStatus, SlipMessage } from "../../core/wire.ts";
import { unixNow } from "../../std/dates.ts";
import { readJson, writeJson } from "../../std/files.ts";

export interface Account {
  name: string;
  admin: boolean;
}

interface Person {
  id: string;
  name: string;
}

export interface AccessRequest extends Person {
  text: string;
  at: number;
  chat: string;
}

const MAX_REQUESTS = 20;
const MAX_SAVED_SLIPS = 100;
const MAX_REQUEST_TEXT_CHARS = 200;
const OWNER_ONLY_FILE_MODE = 0o600;

export interface SavedSlip {
  readonly key: string;
  readonly repo: string;
  readonly user: string;
  readonly chat: string;
  readonly ask: SlipMessage;
  readonly posted?: { readonly channel: string; readonly ts: string; readonly text: string };
}

interface BotConfig<Id extends string | number> {
  name: string;
  link: string;
  on: boolean;
  allow: Id[];
  names: Record<string, string>;
  requests: AccessRequest[];
  reports: boolean;
  owner: Id | null;
  channels: string[];
  users: Record<string, string>;
  chats: Record<string, string>;
  bot: string;
  slips: SavedSlip[];
}

type BotSettings<Id extends string | number> = Pick<
  BotConfig<Id>,
  "name" | "link" | "on" | "reports" | "owner" | "bot"
>;

function listOf<Item>(value: unknown): Item[] {
  return Array.isArray(value) ? value : [];
}

function recordOf(value: unknown): Record<string, string> {
  return value && typeof value === "object" ? (value as Record<string, string>) : {};
}

function settingsFrom<Id extends string | number>(saved: Partial<BotConfig<Id>>): BotSettings<Id> {
  return {
    name: saved.name ?? "",
    link: saved.link ?? "",
    on: saved.on ?? true,
    reports: saved.reports ?? true,
    owner: saved.owner ?? null,
    bot: saved.bot ?? "",
  };
}

function configFrom<Id extends string | number>(saved: Partial<BotConfig<Id>>): BotConfig<Id> {
  return {
    ...settingsFrom(saved),
    allow: listOf<Id>(saved.allow),
    names: recordOf(saved.names),
    requests: listOf<AccessRequest>(saved.requests),
    channels: listOf<string>(saved.channels),
    users: recordOf(saved.users),
    chats: recordOf(saved.chats),
    slips: listOf<SavedSlip>(saved.slips),
  };
}

export class BotFile<Id extends string | number> {
  private readonly file: string;
  private readonly changed: () => void;
  private readonly config: BotConfig<Id>;
  private readonly askedThisRun = new Set<Id>();

  constructor(file: string, changed: () => void) {
    this.file = file;
    this.changed = changed;
    this.config = configFrom(readJson<Partial<BotConfig<Id>>>(file, {}));
  }

  get name(): string {
    return this.config.name;
  }
  get link(): string {
    return this.config.link;
  }
  get isOn(): boolean {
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
  get requests(): readonly AccessRequest[] {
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

  admitOrRequest(user: Id, who: string, text: string, chat: string): "in" | "asked" | "quiet" {
    if (!this.config.allow.includes(user)) return this.keepRequest(user, who, text, chat);
    if (!this.config.names[String(user)] && who) {
      this.config.names[String(user)] = who;
      this.save();
    }
    return "in";
  }

  private keepRequest(user: Id, who: string, text: string, chat: string): "asked" | "quiet" {
    if (this.askedThisRun.has(user)) return "quiet";
    this.askedThisRun.add(user);
    const { requests } = this.config;
    if (requests.some((request) => request.id === String(user))) return "quiet";
    if (requests.length >= MAX_REQUESTS) {
      this.askedThisRun.delete(user);
      return "quiet";
    }
    requests.push({
      id: String(user),
      name: who,
      text: text.trim().slice(0, MAX_REQUEST_TEXT_CHARS) || "(a photo)",
      at: unixNow(),
      chat,
    });
    this.save();
    return "asked";
  }

  answer(verb: "allow" | "deny" | "ignore", id: Id): AccessRequest | undefined {
    const key = String(id);
    const request: AccessRequest | undefined = this.config.requests.find(
      (waiting) => waiting.id === key,
    );
    this.config.requests = this.config.requests.filter((waiting) => waiting.id !== key);
    if (verb === "ignore") this.askedThisRun.add(id);
    else if (verb === "allow") this.allowUser(id, request);
    else this.denyUser(id);
    this.save();
    return request;
  }

  private allowUser(id: Id, request: AccessRequest | undefined): void {
    this.askedThisRun.delete(id);
    if (!this.config.allow.includes(id)) this.config.allow.push(id);
    if (request) this.config.names[String(id)] = request.name;
  }

  private denyUser(id: Id): void {
    const key = String(id);
    const position: number = this.config.allow.indexOf(id);
    if (position >= 0) this.config.allow.splice(position, 1);
    delete this.config.names[key];
    delete this.config.users[key];
    this.unbind(key);
    if (this.config.owner === id) this.config.owner = null;
  }

  setOwner(id: Id | null): AccessRequest | undefined {
    this.config.owner = id;
    if (id === null) {
      this.save();
      return undefined;
    }
    return this.answer("allow", id);
  }

  connected(name: string, link: string): void {
    this.config.on = true;
    this.reconnected(name, link);
  }

  reconnected(name: string, link: string): void {
    this.config.name = name;
    this.config.link = link;
    this.save();
  }

  disconnected(): void {
    this.config.name = "";
    this.config.link = "";
    this.config.requests = [];
    this.config.bot = "";
    this.askedThisRun.clear();
    this.config.on = false;
    this.save();
  }

  relink(link: string): void {
    this.config.link = link;
    this.write();
  }

  turn(field: "on" | "reports", { isOn }: { readonly isOn: boolean }): void {
    this.config[field] = isOn;
    this.save();
  }

  mapUser(id: Id, user: string | null): AccessRequest | undefined {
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

  bind(chat: string, user: Id): void {
    const key = String(user);
    if (this.config.chats[chat] === key) return;
    this.config.chats[chat] = key;
    this.write();
  }

  setBot(id: string): void {
    this.config.bot = id;
    this.write();
  }

  private unbind(key: string): void {
    for (const [chat, id] of Object.entries(this.config.chats)) {
      if (id === key) delete this.config.chats[chat];
    }
  }

  saveSlip(entry: SavedSlip): void {
    const slips: SavedSlip[] = this.config.slips.filter((saved) => saved.key !== entry.key);
    slips.push(entry);
    if (slips.length > MAX_SAVED_SLIPS) slips.splice(0, slips.length - MAX_SAVED_SLIPS);
    this.config.slips = slips;
    this.write();
  }

  slip(key: string): SavedSlip | undefined {
    return this.config.slips.find((saved) => saved.key === key);
  }

  dropSlip(key: string): void {
    const before: number = this.config.slips.length;
    this.config.slips = this.config.slips.filter((saved) => saved.key !== key);
    if (this.config.slips.length !== before) this.write();
  }

  clearSlips(): void {
    if (this.config.slips.length === 0) return;
    this.config.slips = [];
    this.write();
  }

  openWorkChannel(id: string): void {
    this.closeChannelQuietly(id);
    this.config.channels.push(id);
    this.save();
  }

  closeWorkChannel(id: string): void {
    this.closeChannelQuietly(id);
    this.save();
  }

  private closeChannelQuietly(id: string): void {
    this.config.channels = this.config.channels.filter((channel) => channel !== id);
  }

  peopleView(): Pick<BotStatus, "allow" | "requests"> {
    return {
      allow: this.config.allow.map((id) => ({
        id: String(id),
        name: this.config.names[String(id)] ?? "",
      })),
      requests: this.config.requests.map(({ id, name, text, at }) => ({ id, name, text, at })),
    };
  }

  private save(): void {
    this.write();
    this.changed();
  }

  private write(): void {
    writeJson(this.file, this.config, { mode: OWNER_ONLY_FILE_MODE });
  }
}
