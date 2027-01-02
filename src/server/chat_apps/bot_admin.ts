import type { Secrets } from "../../core/secrets.ts";
import type { BotStatus } from "../../core/wire.ts";
import { errorText, isSystemFailure } from "../../std/errors.ts";
import { splitWords } from "../commands/part.ts";
import { APP_ARGS } from "../commands/table.ts";
import type { AccessRequest, Account, BotFile } from "./bot_file.ts";

const ALLOWED_UNMAPPED =
  "luxebots: you're allowed, but an admin still has to map you to a server account before you can talk.";

const WELCOME =
  "luxebots: you're in. Write what you need; what I change waits for the owner of this bot to approve it.";
const WELCOME_OWNER =
  "luxebots: you're the owner of this bot. Write what you need; a feature's gates come here with Approve / Reject.";

export interface WorkChannels {
  readonly valid: RegExp;
  readonly refusal: string;
  readonly unopened: string;
}

export interface BotTokens {
  tokenWords(): number;
  connect(token: string): Promise<{ name: string; link: string }>;
  drop(): void;
  tokenValues(token: string): Record<string, string>;
  clearFailure(): void;
}

export interface BotView {
  workChannels(): WorkChannels | null;
  reach(): string;
  noBot(): string;
  connected(): boolean;
  error(): string;
}

export interface BotPeople<Id extends string | number> {
  company(): boolean;
  parseUser(text: string): Id | null;
  mappedUser(id: Id): Account | null;
  serverUser(name: string): Account | null;
  sendText(chat: string, text: string): Promise<void>;
  fail(kind: "send" | "token", text: string): void;
}

export interface BotAdminPorts<Id extends string | number> {
  readonly tokens: BotTokens;
  readonly view: BotView;
  readonly people: BotPeople<Id>;
}

interface Subcommand {
  readonly argCount: { readonly least: number; readonly most: number };
  readonly isOffered?: () => boolean;
  readonly run: (args: string[]) => string | null | Promise<string | null>;
}

const NO_ARGS: Subcommand["argCount"] = { least: 0, most: 0 };
const ONE_ARG: Subcommand["argCount"] = { least: 1, most: 1 };
const TWO_ARGS: Subcommand["argCount"] = { least: 2, most: 2 };

export class BotAdmin<Id extends string | number> {
  private readonly file: BotFile<Id>;
  private readonly secrets: Secrets;
  private readonly tokenNames: readonly string[];
  private readonly tokens: BotTokens;
  private readonly view: BotView;
  private readonly people: BotPeople<Id>;
  private readonly name: string;
  private readonly label: string;
  private tokensInUse = "";
  private adopting: Promise<void> = Promise.resolve();
  private readonly subcommands: Readonly<Record<string, Subcommand>>;

  constructor(
    identity: { name: string; label: string },
    file: BotFile<Id>,
    secrets: Secrets,
    tokenNames: readonly string[],
    ports: BotAdminPorts<Id>,
  ) {
    this.name = identity.name;
    this.label = identity.label;
    this.file = file;
    this.secrets = secrets;
    this.tokenNames = tokenNames;
    this.tokens = ports.tokens;
    this.view = ports.view;
    this.people = ports.people;
    this.subcommands = { ...this.tokenCommands(), ...this.peopleCommands(), ...this.settings() };
    for (const tokenName of tokenNames) secrets.onChange(tokenName, () => this.adopt());
  }

  private get company(): boolean {
    return this.people.company();
  }

  private stored(): string {
    const tokens: (string | null)[] = this.tokenNames.map((name) => this.secrets.get(name));
    return tokens.every((token) => token !== null) ? tokens.join(" ") : "";
  }

  adoptStoredTokens(): string {
    this.tokensInUse = this.stored();
    return this.tokensInUse;
  }

  private adopt(): void {
    this.adopting = this.adopting.then(() => this.followStoredTokens());
  }

  adopted(): Promise<void> {
    return this.adopting;
  }

  private async followStoredTokens(): Promise<void> {
    const token: string = this.stored();
    if (token === this.tokensInUse) return;
    if (token === "") {
      this.tokens.drop();
      this.tokensInUse = "";
      this.tokens.clearFailure();
      this.file.disconnected();
      return;
    }
    try {
      const bot: { name: string; link: string } = await this.tokens.connect(token);
      this.tokens.clearFailure();
      if (this.tokensInUse === "") this.file.connected(bot.name, bot.link);
      else this.file.reconnected(bot.name, bot.link);
      this.tokensInUse = token;
    } catch (error) {
      this.people.fail("token", `token refused: ${errorText(error)}`);
    }
  }

  async command(arg: string): Promise<string> {
    const [name, ...args] = splitWords(arg);
    if (name === undefined) return this.overviewWithChannels();
    const subcommand: Subcommand | undefined = this.subcommands[name];
    const isTaken: boolean =
      subcommand !== undefined &&
      (subcommand.isOffered?.() ?? true) &&
      args.length >= subcommand.argCount.least &&
      args.length <= subcommand.argCount.most;
    return (isTaken ? await subcommand.run(args) : null) ?? this.usage();
  }

  private overviewWithChannels(): string {
    const overview: string = this.overview();
    const channels: WorkChannels | null = this.view.workChannels();
    return channels !== null && !this.company && this.view.connected()
      ? `${overview}\n${this.workChannelsText(channels)}`
      : overview;
  }

  private tokenCommands(): Record<string, Subcommand> {
    return {
      token: {
        argCount: { least: 1, most: Number.POSITIVE_INFINITY },
        run: (args: string[]): Promise<string | null> => this.setToken(args.join(" ")),
      },
      disconnect: { argCount: NO_ARGS, run: (): string => this.disconnect() },
    };
  }

  private peopleCommands(): Record<string, Subcommand> {
    const personalOnly = (): boolean => !this.company;
    return {
      allow: {
        argCount: ONE_ARG,
        run: ([id]: string[]): Promise<string | null> => this.answerPerson("allow", id),
      },
      deny: {
        argCount: ONE_ARG,
        run: ([id]: string[]): Promise<string | null> => this.answerPerson("deny", id),
      },
      ignore: {
        argCount: ONE_ARG,
        run: ([id]: string[]): Promise<string | null> => this.answerPerson("ignore", id),
      },
      map: {
        argCount: TWO_ARGS,
        isOffered: (): boolean => this.company,
        run: ([text, user]: string[]): Promise<string | null> => this.map(text, user),
      },
      owner: {
        argCount: ONE_ARG,
        isOffered: personalOnly,
        run: ([id]: string[]): Promise<string | null> => this.setOwner(id),
      },
    };
  }

  private settings(): Record<string, Subcommand> {
    const toggle = (on: boolean): Subcommand => ({
      argCount: NO_ARGS,
      run: (): string => {
        this.file.turn("on", { isOn: on });
        return `${this.label} ${on ? "on" : "off"}`;
      },
    });
    return {
      on: toggle(true),
      off: toggle(false),
      reports: {
        argCount: ONE_ARG,
        isOffered: (): boolean => !this.company,
        run: ([how]: string[]): string | null => this.setReports(how),
      },
      channel: {
        argCount: TWO_ARGS,
        isOffered: (): boolean => !this.company && this.view.workChannels() !== null,
        run: ([how, id]: string[]): string | null => this.changeWorkChannel(how, id),
      },
    };
  }

  private setReports(how: string): string | null {
    if (how !== "on" && how !== "off") return null;
    this.file.turn("reports", { isOn: how === "on" });
    return `inbox digest and routine reports in ${this.label}: ${how}`;
  }

  private changeWorkChannel(how: string, id: string): string | null {
    const channels: WorkChannels | null = this.view.workChannels();
    if (channels === null || (how !== "add" && how !== "remove")) return null;
    if (!channels.valid.test(id)) return channels.refusal;
    if (how === "add") this.file.openWorkChannel(id);
    else this.file.closeWorkChannel(id);
    return this.workChannelsText(channels);
  }

  private usage(): string {
    const usage = `usage: /${this.name} ${APP_ARGS}`;
    if (this.company) return `${usage} or /${this.name} map <user id> <user|none>`;
    return this.view.workChannels() === null
      ? usage
      : `${usage} or /${this.name} channel add|remove <channel id>`;
  }

  private workChannelsText(channels: WorkChannels): string {
    const ids: readonly string[] = this.file.channels;
    return ids.length > 0
      ? `work channels (allowed users have code written there): ${ids.join(", ")}`
      : `no work channel yet (/${this.name} channel add <channel id>): ${channels.unopened}`;
  }

  private overview(): string {
    if (!this.view.connected()) return this.view.noBot();
    const { file } = this;
    const allowed: string = file.allow.join(", ") || `nobody yet (/${this.name} allow <user id>)`;
    const error: string = this.view.error() ? `; last error: ${this.view.error()}` : "";
    const names: string = file.requests
      .map((request) => `${request.name} (${request.id})`)
      .join(", ");
    const waiting: string = names
      ? `; waiting: ${names}: /${this.name} allow <id> or ignore <id>`
      : "";
    const line = `${this.label} @${file.name}: ${file.isOn ? "on" : "off"}, for ${allowed}; ${this.holderText()}; reports ${file.reports ? "on" : "off"}${waiting}${error}`;
    const reach: string = this.view.reach();
    return file.allow.length === 0 && reach ? `${line}. To reach it: ${reach}` : line;
  }

  private holderText(): string {
    if (this.company) {
      const mapped: string = Object.entries(this.file.users)
        .map(([id, user]) => `${id} -> ${user}`)
        .join(", ");
      return mapped
        ? `mapped: ${mapped}`
        : `nobody mapped yet (/${this.name} map <user id> <server user>)`;
    }
    return this.file.owner === null
      ? `no owner (/${this.name} owner <user id> gives that account the commands, the gate slips and the reports)`
      : `owner ${this.file.owner}`;
  }

  private async setToken(token: string): Promise<string | null> {
    if (token.split(" ").length > this.tokens.tokenWords()) return null;
    let bot: { name: string; link: string };
    try {
      bot = await this.tokens.connect(token);
    } catch (error) {
      if (!isSystemFailure(error)) throw error;
      return `token refused: ${errorText(error)}`;
    }
    this.tokens.clearFailure();
    const values: Record<string, string> = this.tokens.tokenValues(token);
    this.tokensInUse = this.tokenNames.map((name) => values[name]).join(" ");
    this.secrets.setAll(values, { verified: true });
    this.file.connected(bot.name, bot.link);
    const reach: string = this.view.reach();
    return reach
      ? `connected as @${this.file.name}. ${reach}`
      : `connected as @${this.file.name}. Message it from ${this.label}: it waits under Connections in the web UI until you Allow it (or /${this.name} allow <id>)`;
  }

  private disconnect(): string {
    this.tokens.drop();
    this.tokens.clearFailure();
    this.tokensInUse = "";
    for (const tokenName of this.tokenNames) this.secrets.drop(tokenName);
    this.file.disconnected();
    return `${this.label} disconnected; its users stay for the next token`;
  }

  private async map(text: string, user: string): Promise<string | null> {
    const id: Id | null = this.people.parseUser(text);
    if (id === null || !this.company) return null;
    if (user === "none") {
      this.file.mapUser(id, null);
      return `${this.label}: ${id} is no longer mapped to a server user`;
    }
    const account: Account | null = this.people.serverUser(user);
    if (account === null) return `no server user ${user}`;
    await this.welcome(
      this.file.mapUser(id, account.name),
      `luxebots: you're linked to ${account.name}. Write what you need; /lux help lists commands.`,
    );
    return `${this.label}: ${id} is mapped to ${account.name}`;
  }

  private async setOwner(text: string): Promise<string | null> {
    if (text === "none") {
      this.file.setOwner(null);
      return `${this.label} has no owner now: no chat runs commands, answers slips or gets reports`;
    }
    const id: Id | null = this.people.parseUser(text);
    if (id === null) return null;
    await this.welcome(this.file.setOwner(id), WELCOME_OWNER);
    return `${this.label}: ${id} is the owner: its DM has the commands, the gate slips and the reports`;
  }

  private async answerPerson(
    verb: "allow" | "deny" | "ignore",
    text: string,
  ): Promise<string | null> {
    const id: Id | null = this.people.parseUser(text);
    if (id === null) return null;
    const request: AccessRequest | undefined = this.file.answer(verb, id);
    if (verb === "ignore") {
      return request ? `ignored ${request.name} (${id})` : `no request from ${id}`;
    }
    if (verb === "allow") {
      const isMapped: boolean = !this.company || this.people.mappedUser(id) !== null;
      await this.welcome(request, isMapped ? WELCOME : ALLOWED_UNMAPPED);
    }
    return `${this.label} is for ${this.file.allow.join(", ") || "nobody"}`;
  }

  private async welcome(request: AccessRequest | undefined, greeting: string): Promise<void> {
    if (!request) return;
    try {
      await this.people.sendText(request.chat, greeting);
    } catch (error) {
      this.people.fail("send", errorText(error));
    }
  }

  status(): BotStatus {
    const { file } = this;
    return {
      app: this.name,
      label: this.label,
      connected: this.view.connected(),
      name: file.name,
      link: file.link,
      on: file.isOn,
      reports: file.reports,
      owner: file.owner === null ? "" : String(file.owner),
      error: this.view.error(),
      ...file.peopleView(),
      ...(this.company ? { users: { ...file.users } } : {}),
    };
  }
}
