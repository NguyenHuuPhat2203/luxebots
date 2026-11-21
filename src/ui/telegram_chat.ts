/**
 * Telegram as a chat window, like VS Code's: a private chat with the bot is a lobby chat
 * (`telegram:<chat>`, a topic of it `telegram:<chat>-<topic>`). What its user types is a turn,
 * a steer of the developer at work or a `/` command; the chat's turns, the features it set off
 * and their gate slips (Approve / Reject buttons) come back, a running turn as a draft the
 * user can stop. The inbox digest and the routines' reports go to every allowed user.
 *
 * Personal install only. Updates come by long polling (`getUpdates`): no public URL needed.
 * `<home>/telegram.json` = token, on/off, allowed Telegram user ids, reports on/off. The token
 * is set from the web UI or VS Code (`/telegram token`), never typed in Telegram.
 */
import { randomBytes, randomInt } from "node:crypto";
import { existsSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import path from "node:path";
import { abortable, type Handle, isAbort, sleep } from "../aio.ts";
import { isOSError } from "../compat.ts";
import type { Image } from "../domain.ts";
import { INBOX_CHAT } from "../inbox.ts";
import type { Gate } from "../orchestrator/index.ts";
import { ROUTINES_CHAT } from "../routines.ts";
import { Bot, html, pieces } from "../telegram.ts";
import type { TelegramCommand } from "./commands.ts";
import type { Lines, Project } from "./server.ts";

// biome-ignore lint/suspicious/noExplicitAny: Telegram's updates and the log's messages are JSON, read by key
type Json = Record<string, any>;

export const PREFIX = "telegram:";
// Typed in Telegram these would put a key or the bot's token on Telegram's servers.
export const REFUSED = ["/login", "/code", "/logout", "/telegram"];
export const UPDATES = ["message", "callback_query", "stopped_message_generation"];
const DRAFT_EVERY = 20; // seconds: a draft shows for 30 unless sent again
const HELLO =
  "hrstcrew: write what you need, as in the web UI or VS Code. A feature's gates come here" +
  " with Approve / Reject. /repo [n] picks the project, /stop stops a turn, /help lists the" +
  " other commands.";
const USAGE =
  "usage: /telegram [token <bot token> | allow <user id> | deny <user id> | on | off |" +
  " reports on|off]";

export interface Config {
  token: string;
  name: string; // the bot's username, shown by /telegram
  on: boolean;
  allow: number[];
  reports: boolean; // the inbox digest and the routines' reports go to Telegram too
}

/** What the server lends the bridge: it owns the projects and the commands. */
export interface Hub {
  current: () => Project; // the project the web UI shows: a new turn runs there
  projects: () => Iterable<Project>; // every project built, whose messages to follow
  command: (p: Project, text: string, chat: string) => Promise<void>;
  known: () => string[]; // the repos /repo can switch to
  switch: (ws: string) => void;
  loggedIn: () => Promise<boolean>;
  lines: (chat: string) => Lines; // a chat's `Lines`, gate slips kept apart (`box`)
}

/** What the bridge needs of the Bot API client (tests pass a fake). */
export interface BotApi {
  // biome-ignore lint/suspicious/noExplicitAny: `result` is whatever the method returns
  call(method: string, wait?: number, params?: Record<string, unknown>): Promise<any>;
  download(fileId: string): Promise<Uint8Array>;
}

/** One Telegram chat's outbox, sent once a second. */
export interface Out {
  lines: Lines;
  text: string;
  turn: Handle<void> | null; // its lobby turn, while one runs
  live: boolean; // its developer is writing (a turn a command started too)
  draft: number;
  drafted: string | null;
  drafted_at: number;
  slips: [Project, Json][];
}

/** `telegram:<chat>[-<topic>]` -> (chat id, topic id). */
function where(chat: string): [number, number | null] {
  const rest = chat.slice(PREFIX.length);
  const i = rest.indexOf("-");
  const [cid, topic] = i < 0 ? [rest, ""] : [rest.slice(0, i), rest.slice(i + 1)];
  return [Number(cid), topic ? Number(topic) : null];
}

function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

/** `Path.resolve()`: absolute, links followed when the path exists. */
function resolved(p: string): string {
  try {
    return realpathSync.native(p);
  } catch {
    return path.resolve(p);
  }
}

// ponytail: ASCII digits only (Python's isdigit also takes other scripts); widen if a user types them
const DIGITS = /^[0-9]+$/;

export class TelegramChat implements TelegramCommand {
  readonly config: Config;
  bot: BotApi | null;
  error = ""; // the last thing that failed: a poll (cleared by the next), a send
  readonly outs = new Map<string, Out>();

  private readonly file: string;
  private readonly hub: Hub;
  private readonly make: (token: string) => BotApi;
  private offset = 0;
  private readonly pumps = new Map<Project, AbortController>(); // a project -> its follower
  // ponytail: in memory, a slip from before a restart answers "use /approve"
  private readonly slips = new Map<string, [Project, string, Json]>();
  private readonly rejecting = new Map<string, [Project, Json]>(); // chat -> slip
  private readonly strangers = new Set<unknown>();

  /** `bot` makes the client for a token (tests pass a fake). */
  constructor(root: string, hub: Hub, bot: (token: string) => BotApi = (t) => new Bot(t)) {
    this.file = path.join(root, "telegram.json");
    const saved: Json = existsSync(this.file) ? JSON.parse(readFileSync(this.file, "utf-8")) : {};
    this.config = {
      token: saved.token ?? "",
      name: saved.name ?? "",
      on: saved.on ?? true,
      allow: saved.allow ?? [],
      reports: saved.reports ?? true,
    };
    this.hub = hub;
    this.make = bot;
    this.bot = this.config.token ? bot(this.config.token) : null;
  }

  private save(): void {
    writeFileSync(this.file, JSON.stringify(this.config, null, 1), "utf-8");
  }

  // biome-ignore lint/suspicious/noExplicitAny: `result` is whatever the method returns
  private call(method: string, wait = 30, params: Json = {}): Promise<any> {
    if (this.bot === null) throw new Error("no bot");
    return this.bot.call(method, wait, params);
  }

  // -- in -------------------------------------------------------------------------------

  /** As long as the server runs (until `signal` aborts): updates in, the projects' messages out. */
  async run(signal: AbortSignal): Promise<void> {
    const stopFlushing = new AbortController(); // the flusher ends with `run`, however it ends
    const flushing = this.flushing(stopFlushing.signal);
    flushing.catch(() => {});
    try {
      while (!signal.aborted) {
        this.follow();
        if (!(this.bot && this.config.on)) {
          await sleep(2000, signal);
          continue;
        }
        let updates: Json[];
        try {
          updates = await abortable(
            this.call("getUpdates", 40, {
              offset: this.offset,
              timeout: 10,
              allowed_updates: UPDATES,
            }),
            signal,
          );
          if (this.error.startsWith("poll")) this.error = "";
        } catch (e) {
          if (isAbort(e)) throw e;
          // offline, a bad answer: poll again later
          this.error = `poll: ${errorText(e)}`;
          await sleep(5000, signal);
          continue;
        }
        for (const u of updates) {
          this.offset = u.update_id + 1;
          await this.handle(u);
        }
      }
    } catch (e) {
      if (!isAbort(e)) throw e;
    } finally {
      for (const c of this.pumps.values()) c.abort();
      this.pumps.clear();
      stopFlushing.abort();
      // not awaited: a send in flight has no signal, and shutdown must not wait for Telegram
    }
  }

  /** One update. A failure is told to the chat it came from, never stops the bot. */
  async handle(u: Json): Promise<void> {
    try {
      if (u.message) {
        await this.message(u.message);
      } else if (u.callback_query) {
        await this.callback(u.callback_query);
      } else if (u.stopped_message_generation) {
        const s = u.stopped_message_generation;
        let chat = PREFIX + String(s.chat.id);
        if (s.message_thread_id) chat += `-${s.message_thread_id}`;
        if (this.config.allow.includes(s.chat.id)) this.stop(chat);
      }
    } catch (e) {
      // one bad update must not stop the bot
      try {
        if (u.message) {
          await this.call("sendMessage", 30, {
            chat_id: u.message.chat.id,
            text: `failed: ${errorText(e)}`,
          });
        }
      } catch {
        // the chat cannot be told either
      }
    }
  }

  private async message(m: Json): Promise<void> {
    const user = m.from?.id;
    if (m.chat.type !== "private") return;
    if (!this.config.allow.includes(user)) {
      if (!this.strangers.has(user)) {
        this.strangers.add(user);
        const text =
          `hrstcrew does not know you. Your Telegram id is ${user}: the owner of this` +
          ` server can type \`/telegram allow ${user}\` in its web UI.`;
        await this.call("sendMessage", 30, { chat_id: m.chat.id, text });
      }
      return;
    }
    let chat = PREFIX + String(m.chat.id);
    if (m.is_topic_message && m.message_thread_id) chat += `-${m.message_thread_id}`;
    const text = (m.text || m.caption || "").trim();
    let images: Image[] = [];
    if (m.photo?.length) {
      const raw = await (this.bot as BotApi).download(m.photo[m.photo.length - 1].file_id);
      images = [{ media_type: "image/jpeg", data: Buffer.from(raw).toString("base64") }];
    }
    const p = this.hub.current();
    this.follow();
    const say = (t: string) => p.channel.notify(chat, t);

    if (!text && images.length === 0) {
      await say("hrstcrew reads text and photos only");
      return;
    }
    if (text.startsWith("/")) {
      const r = this.rejecting.get(chat);
      this.rejecting.delete(chat);
      if (r !== undefined) {
        await say(`not rejected: \`/reject ${r[1].feature_id} <what to change>\``);
      }
      const i = text.indexOf(" ");
      const [cmd, arg] = i < 0 ? [text, ""] : [text.slice(0, i), text.slice(i + 1)];
      if (REFUSED.includes(cmd)) {
        await say(`${cmd}: type it in the web UI or VS Code (keys stay off Telegram)`);
      } else if (cmd === "/start") {
        await say(HELLO);
      } else if (cmd === "/repo") {
        await say(this.repo(arg.trim()));
      } else if (cmd === "/stop") {
        await say(this.stop(chat) ? "stopping" : "nothing is running here");
      } else {
        await this.hub.command(p, text, chat);
      }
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

  private stop(chat: string): boolean {
    const turn = this.outs.get(chat)?.turn;
    if (!turn || turn.done) return false;
    turn.abort();
    return true;
  }

  private repo(arg: string): string {
    const repos = this.hub.known();
    const now = resolved(this.hub.current().repo);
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

  private async callback(cb: Json): Promise<void> {
    const data: string = cb.data || "";
    const msg: Json = cb.message || {};
    await this.call("answerCallbackQuery", 30, { callback_query_id: cb.id });
    if (!this.config.allow.includes(cb.from.id)) return;
    const slip = this.slips.get(data.slice(1));
    this.slips.delete(data.slice(1));
    if (msg.chat) {
      // the buttons go: one answer per slip
      try {
        await this.call("editMessageReplyMarkup", 30, {
          chat_id: msg.chat.id,
          message_id: msg.message_id,
          reply_markup: { inline_keyboard: [] },
        });
      } catch (e) {
        if (!isOSError(e)) throw e;
      }
    }
    if (slip === undefined) {
      if (msg.chat) {
        await this.call("sendMessage", 30, {
          chat_id: msg.chat.id,
          text:
            "This slip is from before a restart: /approve <feature> or" +
            " /reject <feature> <what to change>.",
        });
      }
      return;
    }
    const [p, chat, ask] = slip;
    if (data.slice(0, 1) === "a") {
      await this.decide(p, chat, ask, true, "");
      return;
    }
    this.rejecting.set(chat, [p, ask]);
    const [cid, topic] = where(chat);
    const what = `What should change in the ${ask.gate} of feature ${ask.feature_id}?`;
    await this.call("sendMessage", 30, {
      chat_id: cid,
      text: what,
      reply_markup: { force_reply: true },
      ...(topic ? { message_thread_id: topic } : {}),
    });
  }

  private async decide(
    p: Project,
    chat: string,
    ask: Json,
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

  private out(chat: string): Out {
    let out = this.outs.get(chat);
    if (out === undefined) {
      out = {
        lines: this.hub.lines(chat),
        text: "",
        turn: null,
        live: false,
        draft: 0,
        drafted: null,
        drafted_at: 0,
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
          this.take(p, msg);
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

  /** `msg` into the outbox of the Telegram chat it belongs to, if any. */
  private take(p: Project, msg: Json): void {
    const fid: string = msg.feature_id ?? "";
    if (fid === INBOX_CHAT || fid === ROUTINES_CHAT) {
      if (msg.type === "notify" && this.config.reports && this.bot) {
        for (const user of this.config.allow)
          this.out(`${PREFIX}${user}`).text += `\n${msg.text}\n`;
      }
      return;
    }
    const chat = fid.startsWith(PREFIX) ? fid : fid ? p.orch.links.chat(fid) : null;
    if (!chat?.startsWith(PREFIX)) return;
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
      out.slips.push([p, ask]);
    }
  }

  private async flushing(signal: AbortSignal): Promise<void> {
    try {
      while (true) {
        await sleep(1000, signal);
        if (!(this.bot && this.config.on)) continue;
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

  /** Whole messages out; a running turn's last piece as its draft; then gate slips. */
  async flush(chat: string, out: Out): Promise<void> {
    const [cid, topic] = where(chat);
    if (out.turn?.done) {
      // every line of it is out: none to come
      out.turn = null;
      out.live = false;
    }
    const running = out.live || out.turn !== null;
    if (running && !out.draft) out.draft = randomInt(1, 2 ** 31);
    else if (!running) out.draft = 0;
    const parts = pieces(out.text);
    const tail =
      running && parts.length > 0 && out.slips.length === 0 ? (parts.pop() as string) : "";
    for (const part of parts) await this.send(cid, topic, part);
    out.text = tail;
    if (running && out.slips.length === 0) {
      const now = performance.now() / 1000;
      if (tail !== out.drafted || now - out.drafted_at > DRAFT_EVERY) {
        try {
          // a preview: the message itself comes later
          await this.call("sendMessageDraft", 30, {
            chat_id: cid,
            draft_id: out.draft,
            text: html(tail),
            parse_mode: "HTML",
            can_stop: true,
            ...(topic ? { message_thread_id: topic } : {}),
          });
        } catch (e) {
          if (!isOSError(e)) throw e;
        }
        out.drafted = tail;
        out.drafted_at = now;
      }
    } else {
      out.drafted = null;
    }
    for (let s = out.slips.shift(); s !== undefined; s = out.slips.shift()) {
      const [p, ask] = s;
      const key = randomBytes(4).toString("hex");
      this.slips.set(key, [p, chat, ask]);
      const task = ask.task_id ? ` · task ${ask.task_id}` : "";
      const slip = `**Gate \`${ask.gate}\` · ${ask.feature_id}${task}**\n${ask.text}`;
      const buttons = [
        [
          { text: "Approve", callback_data: `a${key}` },
          { text: "Reject", callback_data: `r${key}` },
        ],
      ];
      const slipParts = pieces(slip);
      const all = slipParts.length > 0 ? slipParts : [slip];
      const last = all.pop() as string;
      for (const part of all) await this.send(cid, topic, part);
      await this.send(cid, topic, last, { inline_keyboard: buttons });
    }
  }

  private async send(
    cid: number,
    topic: number | null,
    text: string,
    markup?: Json,
  ): Promise<void> {
    const params: Json = { chat_id: cid, link_preview_options: { is_disabled: true } };
    if (topic) params.message_thread_id = topic;
    if (markup) params.reply_markup = markup;
    try {
      await this.call("sendMessage", 30, { text: html(text), parse_mode: "HTML", ...params });
    } catch (e) {
      if (!isOSError(e) || !errorText(e).includes("parse entities")) throw e;
      await this.call("sendMessage", 30, { text, ...params }); // as typed, unformatted
    }
  }

  // -- /telegram ------------------------------------------------------------------------

  /** `/telegram`, typed in the web UI or VS Code. Never echoes the token. */
  async command(arg: string): Promise<string> {
    const c = this.config;
    const w = arg.split(/\s+/).filter(Boolean);
    if (w.length === 0) {
      if (!this.bot) {
        return "Telegram: no bot yet. Make one with @BotFather, then /telegram token <it>";
      }
      const who = c.allow.join(", ") || "nobody yet (/telegram allow <user id>)";
      const error = this.error ? `; last error: ${this.error}` : "";
      return `Telegram @${c.name}: ${c.on ? "on" : "off"}, for ${who}; reports ${c.reports ? "on" : "off"}${error}`;
    }
    if (w[0] === "token" && w.length === 2) {
      const bot = this.make(w[1]);
      let me: Json;
      try {
        me = await bot.call("getMe");
      } catch (e) {
        if (!isOSError(e)) throw e;
        return `token refused: ${errorText(e)}`;
      }
      c.token = w[1];
      c.name = me.username;
      c.on = true;
      this.bot = bot;
      this.offset = 0;
      this.save();
      return (
        `connected as @${c.name}. Message it from Telegram: it answers with your id,` +
        " then /telegram allow <id>"
      );
    }
    if ((w[0] === "allow" || w[0] === "deny") && w.length === 2 && DIGITS.test(w[1])) {
      const id = Number(w[1]);
      if (w[0] === "allow" && !c.allow.includes(id)) c.allow.push(id);
      else if (w[0] === "deny" && c.allow.includes(id)) c.allow.splice(c.allow.indexOf(id), 1);
      this.save();
      return `Telegram is for ${c.allow.join(", ") || "nobody"}`;
    }
    if ((w[0] === "on" || w[0] === "off") && w.length === 1) {
      c.on = w[0] === "on";
      this.save();
      return `Telegram ${w[0]}`;
    }
    if (w[0] === "reports" && (w[1] === "on" || w[1] === "off") && w.length === 2) {
      c.reports = w[1] === "on";
      this.save();
      return `inbox digest and routine reports in Telegram: ${w[1]}`;
    }
    return USAGE;
  }
}
