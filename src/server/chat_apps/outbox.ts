/** What a chat app's bridge says to its chats: one outbox for each, filled by a follower of every project's channel and sent once a second. */
import { randomBytes } from "node:crypto";
import type { ChannelMessage, SlipMessage } from "../../core/wire.ts";
import { INBOX_CHAT } from "../../mail/inbox.ts";
import { ROUTINES_CHAT } from "../../reports/routines.ts";
import { type Handle, isAbort, sleep } from "../../std/aio.ts";
import { errorText } from "../../std/compat.ts";
import { Lines, SLIP, slipText } from "../lines.ts";
import type { Project } from "../project.ts";
import { chatOf, listSlips } from "../slips.ts";
import type { SavedSlip } from "./bot_file.ts";
import type { SlipBook } from "./slip_book.ts";

/** One chat's outbox, sent once a second. */
export interface ChatOutbox {
  lines: Lines;
  text: string;
  turn: Handle<void> | null; // its lobby turn, while one runs
  live: boolean; // its developer is writing (a turn a command started too)
  slips: [Project, SlipMessage][];
}

/** How often every chat's outbox is sent. */
const FLUSH_EVERY_MS = 1000;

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

/** What the outbox asks of the bridge to route a project's messages: whose they are, and when they may go. */
export interface OutboxRouting {
  /** `telegram:`, the chats' prefix */
  readonly prefix: string;
  readonly book: SlipBook;
  projects(): Iterable<Project>;
  /** whether the inbox digest and the routines' reports go to the owner's chat now */
  reporting(): boolean;
  /** the owner's chat, which reports go to; null: no owner */
  reportChat(): Promise<string | null>;
  /** whether the bot may send now (connected and on) */
  sending(): boolean;
  /** whether `chat` may hear what project `p` says: on a company server, the DM of the user it belongs to */
  mine(chat: string, p: Project): boolean;
  /** the slip `key` of `channel` is over: a Reject reason waiting for it goes nowhere */
  decided(chat: string, p: Project, channel: string, key: string): void;
}

/** What the outbox asks of the bridge to put a message out: the transport's hooks. */
export interface OutboxSending {
  fail(kind: "pump" | "send", text: string): void;
  split(text: string): string[];
  sendText(chat: string, text: string): Promise<void>;
  writing(chat: string, slipNext: boolean, tail: string, running: boolean): Promise<void>;
  sendSlip(chat: string, parts: string[], key: string, ask: SlipMessage): Promise<void>;
  slipMeta(key: string): SavedSlip["posted"];
}

export class Outbox {
  private readonly route: OutboxRouting;
  private readonly send: OutboxSending;
  private readonly outs = new Map<string, ChatOutbox>();
  private readonly pumps = new Map<Project, AbortController>(); // a project -> its follower

  constructor(route: OutboxRouting, send: OutboxSending) {
    this.route = route;
    this.send = send;
  }

  /** The chat's outbox, if it has one. */
  get(chat: string): ChatOutbox | undefined {
    return this.outs.get(chat);
  }

  /** Every chat's outbox. */
  all(): [string, ChatOutbox][] {
    return [...this.outs];
  }

  /** True while the chat's turn runs. */
  running(chat: string): boolean {
    return this.outs.get(chat)?.turn?.done === false;
  }

  /** Cancel the chat's running turn; false when none runs. */
  stopTurn(chat: string): boolean {
    const turn = this.outs.get(chat)?.turn;
    if (!turn || turn.done) return false;
    turn.abort();
    return true;
  }

  /** The chat's outbox, made when it has none. */
  out(chat: string, root?: string): ChatOutbox {
    let out = this.outs.get(chat);
    if (out === undefined) {
      out = {
        lines: new Lines(new Set(), { chat, box: true }),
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
  startPumps(): void {
    for (const p of this.route.projects()) {
      if (!this.pumps.has(p)) {
        const c = new AbortController();
        this.pumps.set(p, c);
        this.pump(p, c.signal).catch((e) => {
          this.send.fail("pump", errorText(e));
        });
      }
    }
  }

  /** The followers stop. */
  stopPumps(): void {
    for (const c of this.pumps.values()) c.abort();
    this.pumps.clear();
  }

  private async pump(p: Project, signal: AbortSignal): Promise<void> {
    const q = p.channels.subscribe();
    try {
      // what waits already: rebind any slip already posted before a restart (no duplicate), and send the rest
      const waiting = listSlips(p);
      const rebound = this.route.book.rebind(p, waiting);
      for (const ask of waiting) {
        if (!rebound.has(ask)) await this.take(p, ask);
      }
      while (true) {
        const msg = await q.get(signal);
        try {
          await this.take(p, msg);
        } catch (e) {
          // one odd message must not stop the rest
          this.send.fail("pump", errorText(e));
        }
      }
    } catch (e) {
      if (!isAbort(e)) throw e;
    } finally {
      p.channels.unsubscribe(q);
    }
  }

  /** `msg` into the outbox of the chat it belongs to, if any. */
  private take(p: Project, msg: ChannelMessage): Promise<void> | void {
    const fid = msg.channel ?? "";
    if (fid === INBOX_CHAT || fid === ROUTINES_CHAT) {
      if (msg.type === "notify" && this.route.reporting()) return this.report(`\n${msg.text}\n`);
      return;
    }
    const chat = chatOf(p, fid);
    if (!chat.startsWith(this.route.prefix)) return;
    if (!this.route.mine(chat, p)) return;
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
      out.slips = out.slips.filter(([, a]) => !(a.channel === fid && a.key === msg.key));
      this.route.book.decided(p, fid, msg.key);
      this.route.decided(chat, p, fid, msg.key);
    }
    for (const ask of out.lines.takeAsks()) {
      // a slip put up again replaces the one still waiting to go out
      out.slips = out.slips.filter(([, a]) => a.channel !== ask.channel || a.key !== ask.key);
      out.slips.push([p, ask]);
    }
  }

  private async report(text: string): Promise<void> {
    const chat = await this.route.reportChat();
    if (chat !== null) this.out(chat).text += text;
  }

  /** Looks for new projects and sends every outbox once a second, until `signal` aborts. */
  async flushing(signal: AbortSignal): Promise<void> {
    try {
      while (true) {
        this.startPumps(); // every project built since the last tick, connected or not
        await sleep(FLUSH_EVERY_MS, signal);
        if (!this.route.sending()) continue;
        for (const [chat, out] of this.all()) {
          if (signal.aborted) return;
          try {
            await this.flush(chat, out);
          } catch (e) {
            // ponytail: dropped, not retried
            this.send.fail("send", errorText(e));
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
  async flush(chat: string, out: ChatOutbox): Promise<void> {
    if (out.turn?.done) {
      // every line of it is out: none to come
      out.turn = null;
      out.live = false;
    }
    const running = out.live || out.turn !== null;
    const taken = out.text;
    const parts = this.send.split(plainLinks(taken));
    const tail =
      running && parts.length > 0 && out.slips.length === 0 ? (parts.pop() as string) : "";
    for (const part of parts) await this.send.sendText(chat, part);
    out.text = tail + out.text.slice(taken.length);
    await this.send.writing(chat, out.slips.length > 0, tail, running);
    for (let s = out.slips.shift(); s !== undefined; s = out.slips.shift()) {
      const [p, ask] = s;
      const key = randomBytes(4).toString("hex");
      this.route.book.hold(key, p, chat, ask);
      const slip = slipText(ask);
      const cut = this.send.split(slip);
      await this.send.sendSlip(chat, cut.length > 0 ? cut : [slip], key, ask);
      if (SLIP[ask.kind].kept) this.route.book.save(key, this.send.slipMeta(key));
    }
  }
}
