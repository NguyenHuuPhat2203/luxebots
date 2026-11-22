/**
 * A messaging app as a chat window, the part that does not depend on the app (Template Method):
 * a private chat with the bot is a lobby chat (`<name>:<chat>`). What an allowed user types is a
 * turn, a steer of the developer at work or a `/` command; the chat's turns, the features it set
 * off and their gate slips come back through an outbox sent once a second. The inbox digest and
 * the routines' reports go to every allowed user.
 *
 * A subclass is one transport (Telegram, Discord): it brings the messages in (`receive`), sends
 * text, shows a running turn, sends a gate slip with its buttons and checks a token. It keeps its
 * own state, such as a poll offset or the message it is editing, keyed by chat if it needs any.
 * `<home>/<name>.json` = token, on/off, allowed user ids, reports on/off.
 */
import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { type Handle, isAbort, sleep } from "../aio.ts";
import { errorText, isOSError, resolveReal } from "../compat.ts";
import type { Image } from "../domain.ts";
import { INBOX_CHAT } from "../inbox.ts";
import type { Gate } from "../orchestrator/index.ts";
import { ROUTINES_CHAT } from "../routines.ts";
import { refusal } from "./commands.ts";
import { Lines, type Msg } from "./lines.ts";
import type { Project } from "./project.ts";

// Typed in a chat these would put a bot's token on the app's servers, or sign the harness out
// (`refusal` in commands.ts holds what no chat takes at all: keys, codes, tokens, webhooks).
export const REFUSED = ["/logout", "/telegram", "/discord"];

// ponytail: ASCII digits only (Python's isdigit also takes other scripts); widen if a user types them
export const DIGITS = /^[0-9]+$/;

export interface Person {
  id: string;
  name: string;
}

/** A stranger's first message, waiting for the owner to Allow or Ignore. */
export interface Request extends Person {
  text: string;
  at: number;
  chat: string;
}

/** What the web UI shows of a bot. Never holds the token. */
export interface Status {
  app: string;
  connected: boolean;
  name: string;
  link: string;
  on: boolean;
  reports: boolean;
  error: string;
  allow: Person[];
  requests: { id: string; name: string; text: string; at: number }[];
}

const MAX_REQUESTS = 20;

export interface Config<Id extends string | number> {
  token: string;
  name: string; // the bot's username, shown by `/<app>`
  link: string; // how to reach the bot: t.me/<name>, or Discord's invite link; "" when unknown
  on: boolean;
  allow: Id[];
  names: Record<string, string>; // user id -> the name last seen
  requests: Request[]; // strangers waiting, 20 at most
  reports: boolean; // the inbox digest and the routines' reports go to the app too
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
  slips: [Project, Ask][];
}

/** What a transport hands `receive` for one message of a user. */
export interface Incoming<Id extends string | number> {
  user: Id;
  who: string; // the sender's name now, as the app shows it
  chat: string; // `<name>:<chat>`, the key of the chat's outbox and log
  text: string; // as typed, or the caption of an image
  images: () => Promise<Image[]>; // fetched only for an allowed user
  reply: (text: string) => Promise<void>; // plain text back to where it came from
}

/** A gate slip, as `Lines` collects it from the channel's `ask` messages. */
export type Ask = {
  feature_id: string;
  gate: Gate;
  task_id?: string;
  text: string;
};

export abstract class ChatBridge<Id extends string | number> {
  readonly config: Config<Id>;
  error = ""; // the last thing that failed: a poll (cleared by the next), a send
  readonly outs = new Map<string, Out>();

  protected readonly hub: Hub;
  protected readonly name: string; // "telegram": the file, the command and the chats' prefix
  protected readonly label: string; // "Telegram": what a user reads
  protected readonly prefix: string; // "telegram:"

  private readonly file: string;
  private readonly pumps = new Map<Project, AbortController>(); // a project -> its follower
  // ponytail: in memory, a slip from before a restart answers "use /approve"
  private readonly slips = new Map<string, [Project, string, Ask]>();
  private readonly rejecting = new Map<string, [Project, Ask]>(); // chat -> slip
  private readonly strangers = new Set<Id>();

  /** `name` is the app's, lower case: `<root>/<name>.json`, `/<name>`, chats `<name>:…`. */
  protected constructor(root: string, hub: Hub, name: string) {
    this.hub = hub;
    this.name = name;
    this.label = name[0].toUpperCase() + name.slice(1);
    this.prefix = `${name}:`;
    this.file = path.join(root, `${name}.json`);
    const saved = (
      existsSync(this.file) ? JSON.parse(readFileSync(this.file, "utf-8")) : {}
    ) as Partial<Config<Id>>;
    this.config = {
      token: saved.token ?? "",
      name: saved.name ?? "",
      on: saved.on ?? true,
      allow: saved.allow ?? [],
      reports: saved.reports ?? true,
      link: saved.link ?? "",
      names: saved.names ?? {},
      requests: saved.requests ?? [],
    };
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
  /** `text` cut into messages the app takes. */
  protected abstract split(text: string): string[];
  /**
   * What a turn that runs shows while it is written: `tail` is its last, unfinished piece;
   * `running` false = it ended. Called on every flush, after the whole messages went (so a
   * `sendText` may have just taken over the live message); `out.slips` not empty = a slip goes
   * next, show nothing. A transport with a live message opens a new one here for the new tail
   * when it needs one, and on a turn's end with nothing left to send closes the live message
   * itself (final content, buttons gone).
   */
  protected abstract writing(chat: string, out: Out, tail: string, running: boolean): Promise<void>;
  /** A slip out (`parts` is never empty) with Approve / Reject buttons answered by `key`. */
  protected abstract sendSlip(chat: string, parts: string[], key: string): Promise<void>;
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
  /** `/<name> disconnect`: forget the client (the config's token is cleared by the caller). */
  protected abstract drop(): void;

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
    if (!(await this.admit(m))) return;
    const chat = m.chat;
    const text = m.text.trim();
    const images = await m.images();
    const p = this.hub.current();
    this.follow();
    const say = (t: string) => p.channel.notify(chat, t);

    if (!text && images.length === 0) {
      await say("luxebots reads text and photos only");
      return;
    }
    const refused = refusal(text);
    if (refused) {
      await say(`luxebots: ${refused}, not ${this.label}: it would keep it on its servers.`);
      return;
    }
    if (text.startsWith("/")) {
      await this.slash(p, chat, text);
      return;
    }
    const r = this.rejecting.get(chat);
    this.rejecting.delete(chat);
    if (r !== undefined) {
      await this.decide(r[0], chat, r[1], false, text);
      return;
    }
    if (!(await this.hub.loggedIn())) {
      await say("not logged in: type /login in the web UI");
      return;
    }
    const told = images.length === 0 && p.lobby.tell(chat, text);
    p.channel.push({
      type: "human",
      feature_id: chat,
      text,
      at: Math.trunc(Date.now() / 1000),
      ...(told ? { told: true } : {}),
    });
    if (!told) this.out(chat).turn = p.lobby.say(text, { chat, images });
  }

  /** True for an allowed user. A stranger is kept as a request (once) and told so; a name is kept. */
  private async admit(m: Incoming<Id>): Promise<boolean> {
    const user = m.user;
    const c = this.config;
    if (!c.allow.includes(user)) {
      if (this.strangers.has(user)) return false;
      this.strangers.add(user);
      if (c.requests.some((r) => r.id === String(user))) return false; // still waiting, from before a restart
      c.requests.push({
        id: String(user),
        name: m.who,
        text: m.text.trim().slice(0, 200) || "(a photo)",
        at: Math.trunc(Date.now() / 1000),
        chat: m.chat,
      });
      if (c.requests.length > MAX_REQUESTS) c.requests.splice(0, c.requests.length - MAX_REQUESTS);
      this.save();
      await m.reply(
        "luxebots: I asked the owner of this bot to let you in. You will get a message here when they do.",
      );
      return false;
    }
    if (!c.names[String(user)] && m.who) {
      c.names[String(user)] = m.who;
      this.save();
    }
    return true;
  }

  /** A `/` command typed in a chat: a pending Reject reason is dropped, then the command runs. */
  private async slash(p: Project, chat: string, text: string): Promise<void> {
    const say = (t: string) => p.channel.notify(chat, t);
    const r = this.rejecting.get(chat);
    this.rejecting.delete(chat);
    if (r !== undefined) {
      await say(`not rejected: \`/reject ${r[1].feature_id} <what to change>\``);
    }
    const i = text.indexOf(" ");
    const [cmd, arg] = i < 0 ? [text, ""] : [text.slice(0, i), text.slice(i + 1)];
    if (REFUSED.includes(cmd)) {
      await say(`${cmd}: type it in the web UI (keys stay off ${this.label})`);
    } else if (cmd === "/start" && this.hello !== null) {
      await say(this.hello);
    } else if (cmd === "/repo") {
      await say(this.repo(arg.trim()));
    } else if (cmd === "/stop") {
      await say(this.stop(chat) ? "stopping" : "nothing is running here");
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
  protected slip(key: string): [Project, string, Ask] | undefined {
    return this.slips.get(key);
  }

  /** The slip a button answers (once: it is forgotten), or undefined after a restart. */
  protected takeSlip(key: string): [Project, string, Ask] | undefined {
    const slip = this.slips.get(key);
    this.slips.delete(key);
    return slip;
  }

  /** The chat's next plain message is the reason to reject `ask` with (see `receive`). */
  protected expectReason(chat: string, p: Project, ask: Ask): void {
    this.rejecting.set(chat, [p, ask]);
  }

  /** Approve or reject the slip's gate, and tell the chat what came of it. */
  protected async decide(
    p: Project,
    chat: string,
    ask: Ask,
    approved: boolean,
    reason: string,
  ): Promise<void> {
    const fid: string = ask.feature_id;
    const note = await p.orch.decide(fid, approved, {
      reason,
      at: [ask.gate as Gate, ask.task_id ?? null],
      chat,
    });
    await p.channel.notify(chat, `feature ${fid} ${note || "is not waiting at that gate"}`);
  }

  // -- out ------------------------------------------------------------------------------

  protected out(chat: string): Out {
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
    return out;
  }

  /** A follower for every project built since the last look. */
  follow(): void {
    for (const p of this.hub.projects()) {
      if (!this.pumps.has(p)) {
        const c = new AbortController();
        this.pumps.set(p, c);
        this.pump(p, c.signal).catch(() => {});
      }
    }
  }

  private async pump(p: Project, signal: AbortSignal): Promise<void> {
    const q = p.channel.subscribe();
    try {
      while (true) {
        const msg = await q.get(signal);
        try {
          await this.take(p, msg);
        } catch (e) {
          // one odd message must not stop the rest
          this.error = `follow: ${errorText(e)}`;
        }
      }
    } catch (e) {
      if (!isAbort(e)) throw e;
    } finally {
      p.channel.unsubscribe(q);
    }
  }

  /** `msg` into the outbox of the chat it belongs to, if any. */
  private take(p: Project, msg: Msg): Promise<void> | void {
    const fid = msg.feature_id ?? "";
    if (fid === INBOX_CHAT || fid === ROUTINES_CHAT) {
      if (msg.type === "notify" && this.config.reports && this.connected) {
        return this.report(`\n${msg.text}\n`);
      }
      return;
    }
    const chat = fid.startsWith(this.prefix) ? fid : fid ? p.orch.links.chat(fid) : null;
    if (!chat?.startsWith(this.prefix)) return;
    const out = this.out(chat);
    const own = (msg.parent ?? null) === null ? msg.kind : null;
    if (fid !== chat) {
      out.lines.fids.add(fid);
    } else if (own === "delta") {
      out.live = true;
    } else if (own === "result" || msg.type === "notify") {
      out.live = false;
    }
    const asks = out.lines.asks.length;
    const line = out.lines.call(msg);
    if (line && out.lines.asks.length === asks) out.text += line; // a slip goes out on its own
    for (let ask = out.lines.asks.shift(); ask !== undefined; ask = out.lines.asks.shift()) {
      out.slips.push([p, ask as Ask]);
    }
  }

  private async report(text: string): Promise<void> {
    for (const user of this.config.allow) this.out(await this.reportChat(user)).text += text;
  }

  private async flushing(signal: AbortSignal): Promise<void> {
    try {
      while (true) {
        this.follow(); // every project built since the last tick, connected or not
        await sleep(1000, signal);
        if (!(this.connected && this.config.on)) continue;
        for (const [chat, out] of [...this.outs]) {
          if (signal.aborted) return;
          try {
            await this.flush(chat, out);
          } catch (e) {
            // ponytail: dropped, not retried
            this.error = `send: ${errorText(e)}`;
            out.text = "";
            out.slips = [];
          }
        }
      }
    } catch (e) {
      if (!isAbort(e)) throw e;
    }
  }

  /** Whole messages out; a running turn's last piece shown by `writing`; then gate slips. */
  async flush(chat: string, out: Out): Promise<void> {
    if (out.turn?.done) {
      // every line of it is out: none to come
      out.turn = null;
      out.live = false;
    }
    const running = out.live || out.turn !== null;
    const parts = this.split(out.text);
    const tail =
      running && parts.length > 0 && out.slips.length === 0 ? (parts.pop() as string) : "";
    for (const part of parts) await this.sendText(chat, part);
    out.text = tail;
    await this.writing(chat, out, tail, running);
    for (let s = out.slips.shift(); s !== undefined; s = out.slips.shift()) {
      const [p, ask] = s;
      const key = randomBytes(4).toString("hex");
      this.slips.set(key, [p, chat, ask]);
      const task = ask.task_id ? ` · task ${ask.task_id}` : "";
      const slip = `**Gate \`${ask.gate}\` · ${ask.feature_id}${task}**\n${ask.text}`;
      const cut = this.split(slip);
      await this.sendSlip(chat, cut.length > 0 ? cut : [slip], key);
    }
  }

  // -- /<name> --------------------------------------------------------------------------

  /** `/<name>`, typed in the web UI (the VS Code path refuses `token`). Never echoes the token. */
  async command(arg: string): Promise<string> {
    const c = this.config;
    const w = arg.split(/\s+/).filter(Boolean);
    if (w.length === 0) {
      if (!this.connected) return this.noBot;
      const who = c.allow.join(", ") || `nobody yet (/${this.name} allow <user id>)`;
      const error = this.error ? `; last error: ${this.error}` : "";
      const rows = c.requests.map((r) => `${r.name} (${r.id})`).join(", ");
      const waiting = rows ? `; waiting: ${rows}: /${this.name} allow <id> or ignore <id>` : "";
      const line = `${this.label} @${c.name}: ${c.on ? "on" : "off"}, for ${who}; reports ${c.reports ? "on" : "off"}${waiting}${error}`;
      return c.allow.length === 0 && this.reach ? `${line}. To reach it: ${this.reach}` : line;
    }
    if (w[0] === "token" && w.length === 2) {
      let bot: { name: string; link: string };
      try {
        bot = await this.connect(w[1]);
      } catch (e) {
        if (!isOSError(e)) throw e;
        return `token refused: ${errorText(e)}`;
      }
      c.token = w[1];
      c.name = bot.name;
      c.link = bot.link;
      c.on = true;
      this.error = "";
      this.save();
      return this.reach
        ? `connected as @${c.name}. ${this.reach}`
        : `connected as @${c.name}. Message it from ${this.label}: it waits under Connections in the web UI until you Allow it (or /${this.name} allow <id>)`;
    }
    if (w[0] === "disconnect" && w.length === 1) {
      this.drop();
      c.token = "";
      c.name = "";
      c.link = "";
      c.requests = []; // a card with no bot cannot show them, a new bot cannot greet them
      this.strangers.clear();
      c.on = false;
      this.error = "";
      this.save();
      return `${this.label} disconnected; its users stay for the next token`;
    }
    if ((w[0] === "allow" || w[0] === "deny" || w[0] === "ignore") && w.length === 2) {
      const id = this.parseUser(w[1]);
      if (id !== null) return this.person(w[0], id);
    }
    if ((w[0] === "on" || w[0] === "off") && w.length === 1) {
      c.on = w[0] === "on";
      this.save();
      return `${this.label} ${w[0]}`;
    }
    if (w[0] === "reports" && (w[1] === "on" || w[1] === "off") && w.length === 2) {
      c.reports = w[1] === "on";
      this.save();
      return `inbox digest and routine reports in ${this.label}: ${w[1]}`;
    }
    return (
      `usage: /${this.name} [token <bot token> | allow <user id> | deny <user id> |` +
      " ignore <user id> | disconnect | on | off | reports on|off]"
    );
  }

  /** `allow`, `deny` or `ignore` for one user id. */
  private async person(verb: string, id: Id): Promise<string> {
    const c = this.config;
    const key = String(id);
    const request = c.requests.find((r) => r.id === key);
    c.requests = c.requests.filter((r) => r.id !== key);
    if (verb === "ignore") {
      this.strangers.add(id); // a request from before a restart: silent for the rest of this run too
      this.save();
      return request ? `ignored ${request.name} (${key})` : `no request from ${key}`;
    }
    if (verb === "allow") this.strangers.delete(id); // removed later, they ask again
    if (verb === "allow" && !c.allow.includes(id)) c.allow.push(id);
    else if (verb === "deny" && c.allow.includes(id)) c.allow.splice(c.allow.indexOf(id), 1);
    if (verb === "deny") delete c.names[key];
    else if (request) c.names[key] = request.name;
    this.save();
    if (verb === "allow" && request) {
      try {
        await this.sendText(
          request.chat,
          "luxebots: you're in. Write what you need; a feature's gates come here with Approve / Reject.",
        );
      } catch (e) {
        this.error = `send: ${errorText(e)}`;
      }
    }
    return `${this.label} is for ${c.allow.join(", ") || "nobody"}`;
  }

  /** Written to `<home>/<name>.json`; whoever watches the lists is told. */
  private save(): void {
    writeFileSync(this.file, JSON.stringify(this.config, null, 1), "utf-8");
    this.hub.changed();
  }

  /** What the web UI shows of the bot: never the token. */
  status(): Status {
    const c = this.config;
    return {
      app: this.name,
      connected: this.connected,
      name: c.name,
      link: c.link,
      on: c.on,
      reports: c.reports,
      error: this.error,
      allow: c.allow.map((id) => ({ id: String(id), name: c.names[String(id)] ?? "" })),
      requests: c.requests.map(({ id, name, text, at }) => ({ id, name, text, at })),
    };
  }
}
