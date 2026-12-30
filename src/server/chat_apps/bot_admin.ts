/** The admin side of a chat app's bot: the tokens it follows in the store and what `/<name>` does with them, the users and the owner. */
import type { Secrets } from "../../core/secrets.ts";
import type { BotStatus } from "../../core/wire.ts";
import { errorText, isOSError } from "../../std/compat.ts";
import { words } from "../commands/part.ts";
import { APP_ARGS } from "../commands/table.ts";
import type { Account, BotFile, Request } from "./bot_file.ts";

const ALLOWED_UNMAPPED =
  "luxebots: you're allowed, but an admin still has to map you to a server account before you can talk.";

const WELCOME =
  "luxebots: you're in. Write what you need; what I change waits for the owner of this bot to approve it.";
const WELCOME_OWNER =
  "luxebots: you're the owner of this bot. Write what you need; a feature's gates come here with Approve / Reject.";

/** What an app with server channels says of `channel add|remove <id>`: which ids are one, the refusal, and what a bot with no channel open does there. */
export interface WorkChannels {
  readonly valid: RegExp;
  readonly refusal: string;
  readonly unopened: string;
}

/** The token side of the transport the admin administers (read when asked: a subclass fills these in after the base is built). */
export interface Tokens {
  /** how many words `/<name> token` takes: Slack has two tokens, the rest one */
  tokenWords(): number;
  /** the bot's name and the link to reach it ("" when unknown) for `token`; an OSError says why it was refused */
  connect(token: string): Promise<{ name: string; link: string }>;
  /** the client is forgotten (the tokens are dropped from the store by the admin) */
  drop(): void;
  /** the store's value of each name for what `/<name> token` was given */
  tokenValues(token: string): Record<string, string>;
  /** the failure of the last token is over */
  clearFailure(): void;
}

/** What the admin shows of the bot: its state at a glance and the words it answers with. */
export interface View {
  workChannels(): WorkChannels | null;
  /** the steps to reach the bot, "" when none */
  reach(): string;
  /** what `/<name>` answers when no token is set yet */
  noBot(): string;
  connected(): boolean;
  /** what failed last, as the bridge words it; "" when nothing did */
  error(): string;
}

/** The people the admin lets in and tells. */
export interface People<Id extends string | number> {
  /** a company server maps app users to server users; false: a personal install */
  company(): boolean;
  /** the user id `text` names, or null */
  parseUser(text: string): Id | null;
  /** the company server user `id` is mapped to (and still registered), or null */
  mappedUser(id: Id): Account | null;
  /** the registered server user called `name`, or null (always null on a personal install) */
  serverUser(name: string): Account | null;
  sendText(chat: string, text: string): Promise<void>;
  /** a greeting that did not go out, or a token the store holds that the app refused, shows on the card */
  fail(kind: "send" | "token", text: string): void;
}

/** What the admin is built over: the three sides of the bridge it administers. */
export interface Ports<Id extends string | number> {
  readonly tokens: Tokens;
  readonly view: View;
  readonly people: People<Id>;
}

/** A word `/<name>` takes: how many arguments (`args`: least, most), `on`: whether this app takes it (default yes), `run`: what it does, null when its arguments are none it takes. */
interface Sub {
  readonly args: readonly [number, number];
  readonly on?: () => boolean;
  readonly run: (w: string[]) => string | null | Promise<string | null>;
}

export class BotAdmin<Id extends string | number> {
  private readonly file: BotFile<Id>;
  private readonly secrets: Secrets;
  /** the store's names of this app's tokens, in the order `token` words them */
  private readonly tokenNames: readonly string[];
  private readonly tokens: Tokens;
  private readonly view: View;
  private readonly people: People<Id>;
  private readonly name: string;
  private readonly label: string;
  /** the tokens the client in use was made from, as `stored` words them; "": no client */
  private live = "";
  private adopting: Promise<void> = Promise.resolve();
  /** the words `/<name>` takes, built once */
  private readonly subs: Readonly<Record<string, Sub>>;

  constructor(
    ids: { name: string; label: string },
    file: BotFile<Id>,
    secrets: Secrets,
    tokenNames: readonly string[],
    ports: Ports<Id>,
  ) {
    this.name = ids.name;
    this.label = ids.label;
    this.file = file;
    this.secrets = secrets;
    this.tokenNames = tokenNames;
    this.tokens = ports.tokens;
    this.view = ports.view;
    this.people = ports.people;
    this.subs = this.table();
    for (const n of tokenNames) secrets.on(n, () => this.adopt());
  }

  /** True when this runs on a company server (multi-user). */
  private get company(): boolean {
    return this.people.company();
  }

  // -- the tokens in the store ----------------------------------------------------------

  /** The tokens in the store as `connect` takes them (joined by a space); "" while one is missing. */
  private stored(): string {
    const tokens = this.tokenNames.map((n) => this.secrets.get(n));
    return tokens.every((t) => t !== null) ? tokens.join(" ") : "";
  }

  /** What a transport's constructor makes its client from: the stored tokens, which the admin then counts as in use. */
  start(): string {
    this.live = this.stored();
    return this.live;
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
      this.tokens.drop();
      this.live = "";
      this.tokens.clearFailure();
      this.file.disconnected();
      return;
    }
    try {
      const bot = await this.tokens.connect(token);
      this.tokens.clearFailure();
      this.file.connected(bot.name, bot.link, this.live !== "");
      this.live = token;
    } catch (e) {
      // the client in use stays as it was; the card says why the new token is not used
      this.people.fail("token", `token refused: ${errorText(e)}`);
    }
  }

  // -- /<name> --------------------------------------------------------------------------

  /**
   * `/<name>`, typed in the web UI (the VS Code path refuses `token`). Never echoes the token.
   * Where the app has server channels (`workChannels`), `channel add|remove <id>` opens or closes one.
   */
  async command(arg: string): Promise<string> {
    const [name, ...rest] = words(arg);
    if (name === undefined) {
      const said = this.overview();
      const channels = this.view.workChannels();
      return channels !== null && !this.company && this.view.connected()
        ? `${said}\n${this.opened(channels)}`
        : said;
    }
    const sub = this.subs[name];
    const taken =
      sub !== undefined &&
      (sub.on?.() ?? true) &&
      rest.length >= sub.args[0] &&
      rest.length <= sub.args[1];
    return (taken ? await sub.run(rest) : null) ?? this.usage();
  }

  /** The words `/<name>` takes besides the status. */
  private table(): Readonly<Record<string, Sub>> {
    const toggle = (on: boolean): Sub => ({
      args: [0, 0],
      run: () => {
        this.file.set("on", on);
        return `${this.label} ${on ? "on" : "off"}`;
      },
    });
    const solo = () => !this.company;
    return {
      token: { args: [1, Number.POSITIVE_INFINITY], run: (w) => this.setToken(w.join(" ")) },
      disconnect: { args: [0, 0], run: () => this.disconnect() },
      allow: { args: [1, 1], run: ([id]) => this.person("allow", id) },
      deny: { args: [1, 1], run: ([id]) => this.person("deny", id) },
      ignore: { args: [1, 1], run: ([id]) => this.person("ignore", id) },
      map: { args: [2, 2], on: () => this.company, run: (w) => this.map(w) },
      owner: { args: [1, 1], on: solo, run: ([id]) => this.setOwner(id) },
      on: toggle(true),
      off: toggle(false),
      reports: {
        args: [1, 1],
        on: solo,
        run: ([how]) => {
          if (how !== "on" && how !== "off") return null;
          this.file.set("reports", how === "on");
          return `inbox digest and routine reports in ${this.label}: ${how}`;
        },
      },
      channel: {
        args: [2, 2],
        on: () => !this.company && this.view.workChannels() !== null,
        run: ([how, id]) => {
          const channels = this.view.workChannels();
          if (channels === null || (how !== "add" && how !== "remove")) return null;
          if (!channels.valid.test(id)) return channels.refusal;
          this.file.channel(id, how === "add");
          return this.opened(channels);
        },
      },
    };
  }

  /** What `/<name>` says of a word it does not take: its usage. */
  private usage(): string {
    const said = `usage: /${this.name} ${APP_ARGS}`;
    if (this.company) return `${said} or /${this.name} map <user id> <user|none>`;
    return this.view.workChannels() === null
      ? said
      : `${said} or /${this.name} channel add|remove <channel id>`;
  }

  /** The channels open for work, as `/<name>` says them. */
  private opened(channels: WorkChannels): string {
    const ids = this.file.channels;
    return ids.length > 0
      ? `work channels (allowed users have code written there): ${ids.join(", ")}`
      : `no work channel yet (/${this.name} channel add <channel id>): ${channels.unopened}`;
  }

  /** `/<name>` alone: the bot's state at a glance. */
  private overview(): string {
    const f = this.file;
    if (!this.view.connected()) return this.view.noBot();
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
    const error = this.view.error() ? `; last error: ${this.view.error()}` : "";
    const rows = f.requests.map((r) => `${r.name} (${r.id})`).join(", ");
    const waiting = rows ? `; waiting: ${rows}: /${this.name} allow <id> or ignore <id>` : "";
    const line = `${this.label} @${f.name}: ${f.on ? "on" : "off"}, for ${who}; ${owner}; reports ${f.reports ? "on" : "off"}${waiting}${error}`;
    const reach = this.view.reach();
    return f.allow.length === 0 && reach ? `${line}. To reach it: ${reach}` : line;
  }

  /** `/<name> token <t>`: the bot of the token becomes the client, and the tokens go into the store. */
  private async setToken(token: string): Promise<string | null> {
    if (token.split(" ").length > this.tokens.tokenWords()) return null;
    let bot: { name: string; link: string };
    try {
      bot = await this.tokens.connect(token);
    } catch (e) {
      if (!isOSError(e)) throw e;
      return `token refused: ${errorText(e)}`;
    }
    this.tokens.clearFailure();
    this.live = token;
    this.secrets.setAll(this.tokens.tokenValues(token), { verified: true });
    this.file.connected(bot.name, bot.link);
    const reach = this.view.reach();
    return reach
      ? `connected as @${this.file.name}. ${reach}`
      : `connected as @${this.file.name}. Message it from ${this.label}: it waits under Connections in the web UI until you Allow it (or /${this.name} allow <id>)`;
  }

  /** `/<name> disconnect`. */
  private disconnect(): string {
    this.tokens.drop();
    this.tokens.clearFailure();
    this.live = "";
    for (const n of this.tokenNames) this.secrets.drop(n);
    this.file.disconnected();
    return `${this.label} disconnected; its users stay for the next token`;
  }

  /** `/<name> map <user id> <server user|none>`. */
  private async map([text, user]: string[]): Promise<string | null> {
    const id = this.people.parseUser(text);
    if (id === null || !this.company) return null;
    if (user === "none") {
      this.file.mapUser(id, null);
      return `${this.label}: ${id} is no longer mapped to a server user`;
    }
    const account = this.people.serverUser(user);
    if (account === null) return `no server user ${user}`;
    await this.welcome(
      this.file.mapUser(id, account.name),
      `luxebots: you're linked to ${account.name}. Write what you need; /lux help lists commands.`,
    );
    return `${this.label}: ${id} is mapped to ${account.name}`;
  }

  /** `/<name> owner <user id>|none`. */
  private async setOwner(text: string): Promise<string | null> {
    if (text === "none") {
      this.file.setOwner(null);
      return `${this.label} has no owner now: no chat runs commands, answers slips or gets reports`;
    }
    const id = this.people.parseUser(text);
    if (id === null) return null;
    await this.welcome(this.file.setOwner(id), WELCOME_OWNER);
    return `${this.label}: ${id} is the owner: its DM has the commands, the gate slips and the reports`;
  }

  /** `allow`, `deny` or `ignore` for the user `text` names (null: it names none); an allowed stranger is told so. */
  private async person(verb: "allow" | "deny" | "ignore", text: string): Promise<string | null> {
    const id = this.people.parseUser(text);
    if (id === null) return null;
    const request = this.file.answer(verb, id);
    if (verb === "ignore") {
      return request ? `ignored ${request.name} (${id})` : `no request from ${id}`;
    }
    if (verb === "allow") {
      const mapped = !this.company || this.people.mappedUser(id) !== null;
      await this.welcome(request, mapped ? WELCOME : ALLOWED_UNMAPPED);
    }
    return `${this.label} is for ${this.file.allow.join(", ") || "nobody"}`;
  }

  /** `greeting` to the chat of a stranger who was waiting, when there was one. */
  private async welcome(request: Request | undefined, greeting: string): Promise<void> {
    if (!request) return;
    try {
      await this.people.sendText(request.chat, greeting);
    } catch (e) {
      this.people.fail("send", errorText(e));
    }
  }

  /** What the web UI shows of the bot: never the token. */
  status(): BotStatus {
    const f = this.file;
    return {
      app: this.name,
      label: this.label,
      connected: this.view.connected(),
      name: f.name,
      link: f.link,
      on: f.on,
      reports: f.reports,
      owner: f.owner === null ? "" : String(f.owner),
      error: this.view.error(),
      ...f.rows(),
      ...(this.company ? { users: { ...f.users } } : {}),
    };
  }
}
