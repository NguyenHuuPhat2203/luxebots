/**
 * One chat in the terminal: the server's messages as text on the `Screen` (`Lines` words them,
 * `style` paints them), the keys as what they do (send, steer, queue, stop, answer a slip), and
 * the commands the terminal has of its own. It only speaks HTTP, through `Client`.
 */
import { randomBytes, randomUUID } from "node:crypto";
import path from "node:path";
import type { Writable } from "node:stream";
import type { ChannelMessage, SlipMessage } from "../../core/wire.ts";
import { errorText } from "../../std/compat.ts";
import { Lines, verbs } from "../lines.ts";
import { ApiError, type Client, type Stream } from "./client.ts";
import { SlipDock } from "./dock.ts";
import { OwnCommands } from "./own.ts";
import { Screen, type Terminal, type TerminalInput } from "./screen.ts";
import { human, type Look, MARK, Md, paint } from "./style.ts";

/** How many lines of an earlier chat are shown again when it is opened. */
const TAIL = 20;

export interface ChatOpts {
  client: Client;
  screen: Screen;
  model?: string;
  effort?: string;
}

export class TuiChat {
  protected readonly client: Client;
  protected readonly screen: Screen;
  private readonly look: Look;
  protected readonly own: OwnCommands;
  protected readonly dock: SlipDock;
  protected chat = "";
  protected lines: Lines;
  private md: Md;
  /** The model's text of a line that is not whole yet. */
  private buf = "";
  /** The last line shown was empty: another one is not shown. */
  private blank = true;
  private busy = false;
  private turnAt = 0;
  private doing = "";
  private ticker: NodeJS.Timeout | undefined;
  /** The lines of the message being composed, but the one in the input. */
  private draft: string[] = [];
  private queued = 0;
  /** The chat's follow-ups wait for a `/next`: its last turn failed or was stopped, or the server restarted. */
  private paused = false;
  private readonly unread = new Set<string>();
  private armed = 0;
  private stream: Stream | null = null;
  private exit: ((code: number) => void) | null = null;
  private write: (text: string) => void;

  constructor(o: ChatOpts) {
    this.client = o.client;
    this.screen = o.screen;
    this.look = o.screen.look;
    this.own = new OwnCommands(
      {
        client: o.client,
        screen: o.screen,
        chat: () => this.chat,
        put: (lines) => {
          this.flush();
          this.put(lines);
        },
        note: (text) => this.note(text),
        fail: (e) => this.fail(e),
        open: (chat) => this.open(chat),
        paste: (text) => this.paste(text),
        quit: () => this.exit?.(0),
      },
      { model: o.model, effort: o.effort },
    );
    this.dock = new SlipDock({
      look: this.look,
      client: o.client,
      showBlock: (text) => {
        this.flush();
        this.write(text);
        this.blank = false;
      },
      note: (text) => this.note(text),
      fail: (e) => this.fail(e),
      sync: () => this.sync(),
      markNow: () => this.markNow(),
      shown: () => this.shown(),
    });
    this.write = (text) => this.screen.print(text);
    this.md = new Md(this.look);
    this.lines = this.fresh(`tui:${randomBytes(4).toString("hex")}`);
    this.screen.onKeys({
      enter: (text) => this.enter(text, "steer"),
      altEnter: (text) => this.enter(text, "follow_up"),
      esc: () => this.esc(),
      paste: (text) => this.paste(text),
      tab: () => void this.own.complete(),
      interrupt: () => this.interrupt(),
      eof: () => this.eof(),
      end: () => this.exit?.(0),
    });
  }

  /** The chat now open: its id. */
  get id(): string {
    return this.chat;
  }

  private fresh(chat: string): Lines {
    this.chat = chat;
    return new Lines([], { chat, box: true, root: this.client.repo });
  }

  // ---- what the screen shows -------------------------------------------------------------

  /** Text that is done, in whole lines: blank lines never come twice, a fence keeps its own. */
  private put(raw: string[]): void {
    const shown: string[] = [];
    for (const l of raw) {
      if (l.trim() === "" && !this.md.inFence) {
        if (this.blank) continue;
        this.blank = true;
        shown.push("");
      } else {
        this.blank = false;
        shown.push(this.md.line(l));
      }
    }
    if (shown.length > 0) this.write(`${shown.join("\n")}\n`);
  }

  /** The model's text as it comes: only the lines that are whole are shown. */
  private emit(text: string): void {
    this.buf += text;
    const cut = this.buf.lastIndexOf("\n");
    if (cut < 0) return;
    const done = this.buf.slice(0, cut);
    this.buf = this.buf.slice(cut + 1);
    this.put(done.split("\n"));
  }

  /** Show what is left of an unfinished line. */
  protected flush(): void {
    if (this.buf === "") return;
    const rest = this.buf;
    this.buf = "";
    this.put([rest]);
  }

  /** A line of the terminal's own, among the model's. */
  private note(text: string): void {
    this.flush();
    this.write(`${paint(this.look, "dim", text)}\n`);
    this.blank = false;
  }

  protected fail(e: unknown): void {
    this.flush();
    const why = e instanceof ApiError ? e.message : `cannot reach the server: ${errorText(e)}`;
    this.screen.error(`error: ${why}`);
    this.blank = false;
  }

  private statusLine(): string {
    const slip = this.dock.status();
    if (slip !== null) return slip;
    if (this.busy) {
      const s = Math.floor((Date.now() - this.turnAt) / 1000);
      const more = [
        this.queued > 0 ? `${this.queued} queued` : "",
        this.unread.size > 0 ? `${this.unread.size} not read yet` : "",
      ].filter(Boolean);
      return [
        `${this.doing || "working"} ${s}s`,
        ...more,
        "Esc stops",
        "Enter steers",
        "Alt+Enter queues",
      ].join(" · ");
    }
    const waiting =
      this.queued > 0 && this.paused ? `${this.queued} queued, paused · /next sends` : "";
    return [path.basename(this.client.repo), this.own.label, waiting, "/keys"]
      .filter(Boolean)
      .join(" · ");
  }

  private sync(): void {
    this.screen.status(this.statusLine());
  }

  private markNow(): void {
    this.screen.prompt(this.dock.reason ? "reject> " : this.draft.length > 0 ? "… " : MARK);
  }

  // ---- slips -----------------------------------------------------------------------------

  /** A slip was put in front of the human. */
  protected shown(): void {}

  /** Whether the human's own messages are shown when the server says them. */
  protected echoes(): boolean {
    return true;
  }

  // ---- keys ------------------------------------------------------------------------------

  private esc(): void {
    if (!this.dock.escape() && this.busy) void this.stop();
  }

  /** Stop the turn; what the developer had not read comes back to the input. */
  private async stop(): Promise<void> {
    try {
      const back = await this.client.stop(this.chat);
      const texts = [...back.back, ...back.followUps].map((m) => m.text);
      if (texts.length > 0) this.paste(texts.join("\n"));
    } catch (e) {
      this.fail(e);
    }
  }

  private interrupt(): void {
    if (this.screen.line !== "" || this.draft.length > 0) {
      this.draft = [];
      this.screen.setDraft([]);
      this.screen.setLine("");
      this.markNow();
    } else if (this.dock.reason) this.esc();
    else if (Date.now() - this.armed < 2000) this.exit?.(0);
    else {
      this.armed = Date.now();
      this.note("press Ctrl+C again within 2 s to leave");
    }
  }

  /** Ctrl+D on an empty input: leave, unless a message is half written. */
  private eof(): void {
    if (this.draft.length > 0)
      this.note("a message is half written: Ctrl+C clears it, then Ctrl+D leaves");
    else this.exit?.(0);
  }

  /** A paste (or text given back): its lines go to the draft, the last one stays in the input. */
  private paste(text: string): void {
    const line = this.screen.line;
    const at = this.screen.cursor;
    const parts = (line.slice(0, at) + text + line.slice(at)).split("\n");
    const last = parts.pop() ?? "";
    if (parts.length > 0) {
      this.draft.push(...parts);
      this.screen.setDraft(this.draft);
      this.markNow();
    }
    this.screen.setLine(last, last.length - (line.length - at));
  }

  private enter(text: string, kind: "steer" | "follow_up"): void {
    if (this.dock.typed(text, this.draft.length === 0)) return;
    if (kind === "steer" && text.endsWith("\\")) {
      this.draft.push(text.slice(0, -1));
      this.screen.setDraft(this.draft);
      this.markNow();
      return;
    }
    const message = [...this.draft, text].join("\n");
    if (this.draft.length > 0) {
      this.draft = [];
      this.screen.setDraft([]);
      this.markNow();
    } else this.screen.remember(message);
    if (message.trim() !== "") void this.submit(message, kind);
  }

  private async submit(text: string, kind: "steer" | "follow_up"): Promise<void> {
    try {
      if (text.startsWith("/") && (await this.own.run(text))) return;
      await this.client.say(this.chat, text, { id: randomUUID(), kind, ...this.picked() });
    } catch (e) {
      this.fail(e);
      if (!text.startsWith("/")) this.paste(text); // not sent: it is not lost
    } finally {
      this.sync();
    }
  }

  // ---- the server's messages ---------------------------------------------------------------

  protected setBusy(on: boolean): void {
    if (on === this.busy) return;
    this.busy = on;
    if (on) {
      this.turnAt = Date.now();
      this.doing = "";
      this.ticker = setInterval(() => this.sync(), 1000);
      this.ticker.unref();
    } else {
      this.flush();
      this.unread.clear();
      clearInterval(this.ticker);
      this.ticker = undefined;
    }
  }

  /** What the messages mean to this chat: text, a slip, a turn that starts or ends. */
  private step(msg: ChannelMessage): void {
    const own = msg.channel === this.chat;
    if (msg.type === "human") {
      if (!own || !this.echoes()) return;
      this.flush();
      this.put(["", ...human(this.look, msg.text, msg.told === true), ""]);
      if (msg.told && msg.client) this.unread.add(msg.client);
      return;
    }
    if (msg.type === "delivered") {
      this.unread.delete(msg.client);
      return;
    }
    if (msg.type === "queue") {
      if (own) {
        this.queued = msg.cards.length;
        this.paused = msg.paused !== null;
      }
      return;
    }
    if (msg.type === "decision") this.dock.drop(msg.channel, msg.key);
    if (msg.type === "trace" && own && msg.kind === "tool_use" && !msg.parent) {
      this.doing = `${msg.tool ?? "tool"} ${(msg.text.split("\n")[0] ?? "").slice(0, 40)}`.trim();
    }
    const text = this.lines.call(msg);
    const asks = this.lines.takeAsks();
    if (asks.length > 0) for (const a of asks) this.dock.add(a);
    else if (text) this.emit(text);
    if (msg.type === "turn" && own) this.onTurn(msg);
  }

  /** The chat's own turn starts or ends. */
  protected onTurn(msg: TurnMsg): void {
    this.setBusy(msg.running);
  }

  protected handle(msg: ChannelMessage): void {
    try {
      this.step(msg);
    } catch (e) {
      this.screen.error(`internal error: ${errorText(e)}`);
    }
    this.sync();
  }

  /** Read the features that answer to this chat: its gates are its own (a `state` message may have been missed, or come before the chat was opened). */
  protected async watchFeatures(): Promise<void> {
    for (const f of await this.client.features()) if (f.chat === this.chat) this.lines.watch(f.id);
  }

  /** The slips that wait in this chat or in a feature that answers to it (the server's `chatSlips` is the same rule). */
  protected ofChat(asks: SlipMessage[]): SlipMessage[] {
    return asks.filter((a) => a.channel === this.chat || this.lines.fids.has(a.channel));
  }

  /** The stream is up (again): read what it may have missed, the turn that runs, the slips that wait and the queue. */
  private async resync(again: boolean): Promise<void> {
    try {
      // first: a gate that goes up while the rest is read is then a followed feature's, so its live message is kept
      await this.watchFeatures();
      const [rows, asks, queues] = await Promise.all([
        this.client.chats(),
        this.client.slips(),
        this.client.queues(),
      ]);
      this.setBusy(rows.find((c) => c.id === this.chat)?.running ?? false);
      this.queued = queues[this.chat]?.cards.length ?? 0;
      this.paused = (queues[this.chat]?.paused ?? null) !== null;
      const mine = this.ofChat(asks);
      this.dock.keep(mine);
      if (again) this.note("reconnected");
    } catch (e) {
      this.fail(e);
    }
    this.sync();
  }

  // ---- opening and running -----------------------------------------------------------------

  /** Open a chat (null: a new one): the last lines of an earlier one are shown again, and its messages are Up's. */
  async open(chat: string | null): Promise<void> {
    this.setBusy(false);
    this.dock.reset();
    this.draft = [];
    this.queued = 0;
    this.paused = false;
    this.buf = "";
    this.blank = true;
    this.md = new Md(this.look);
    this.lines = this.fresh(chat ?? `tui:${randomBytes(4).toString("hex")}`);
    this.screen.setDraft([]);
    this.markNow();
    if (chat !== null) {
      const log = await this.client.log(chat);
      const shown: string[] = [];
      this.write = (text) => shown.push(...text.split("\n").slice(0, -1));
      try {
        for (const m of log) {
          if (m.type === "human") this.put(["", ...human(this.look, m.text, false), ""]);
          else {
            const text = this.lines.call(m);
            this.lines.takeAsks();
            if (text) this.emit(text);
          }
        }
        this.flush();
      } finally {
        this.write = (text) => this.screen.print(text);
      }
      this.screen.seed(
        log.flatMap((m) => (m.type === "human" && !m.text.includes("\n") ? [m.text] : [])),
      );
      this.note(`${chat}: the last lines`);
      if (shown.length > 0) this.write(`${shown.slice(-TAIL).join("\n")}\n`);
      this.blank = false;
    }
    if (this.stream) await this.resync(false);
    this.sync();
  }

  /** The chat as a person uses it, until they leave: its exit code. */
  async run(resume: boolean): Promise<number> {
    const done = Promise.withResolvers<number>();
    this.exit = done.resolve;
    try {
      let target: string | null = null;
      if (resume) {
        target = (await this.own.earlier())[0]?.id ?? null;
        if (target === null) this.note("no earlier terminal chat in this folder: a new one");
      }
      await this.open(target);
      this.stream = this.client.stream(
        (m) => this.handle(m),
        (again) => void this.resync(again),
        () => this.note("connection lost, retrying"),
      );
      await this.stream.ready; // a message sent now is heard: the stream is up
      this.note(`luxebots · ${this.client.repo} · /keys lists the keys, /quit leaves`);
      this.sync();
      return await done.promise;
    } finally {
      this.stream?.close();
      this.setBusy(false);
      this.screen.close();
    }
  }

  protected picked(): { model?: string; effort?: string } {
    return this.own.picked();
  }
}

/** The `turn` message of the server. */
type TurnMsg = Extract<ChannelMessage, { type: "turn" }>;

/**
 * Print mode (`luxebots chat -p`): one message, the lines of the turn it makes, then the exit
 * code. Nothing of the human's is echoed, and the end of the turn ends it.
 */
export class PrintChat extends TuiChat {
  private turned = false;
  private over: ((code: number) => void) | null = null;

  protected override echoes(): boolean {
    return false;
  }

  /** A slip nobody here can answer ends it. */
  protected override shown(): void {
    this.over?.(1);
  }

  protected override onTurn(msg: TurnMsg): void {
    if (msg.running) this.turned = true;
    super.onTurn(msg);
    if (!msg.running) this.over?.(msg.ended === "done" ? 0 : 1);
  }

  /** The stream is up again: a turn that ended while it was down was not seen to end, so it fails. */
  private async dropped(end: (code: number) => void): Promise<void> {
    try {
      const running = (await this.client.chats()).find((c) => c.id === this.chat)?.running;
      if (this.turned && !running) {
        this.screen.error(
          "the connection dropped and the turn ended meanwhile: its end was not seen",
        );
        end(1);
      }
    } catch (e) {
      this.fail(e);
      end(1);
    }
  }

  /**
   * Send `text`, show the lines of the turn it makes, and answer the exit code: 0 when the turn is
   * done, 1 when it failed or was stopped, or a slip waits that nobody here can answer (a tool
   * call's slip also stops the turn that waits for it).
   */
  async once(text: string): Promise<number> {
    const [cmd, ...args] = text.trim().split(/\s+/);
    if (cmd === "/export") return await this.own.saved(args); // a file, not a turn: no stream to wait on
    const end = Promise.withResolvers<number>();
    this.over = end.resolve;
    this.turned = !text.startsWith("/"); // a message makes a turn; a command may, and says so
    const stream = this.client.stream(
      (m) => this.handle(m),
      (again) => {
        if (again) void this.dropped(end.resolve);
      },
    );
    try {
      await stream.ready;
      await this.client.say(this.chat, text, { id: randomUUID(), kind: "steer", ...this.picked() });
      // a command makes no turn. What it says is on the stream by the time the server has answered
      // twice more (a message sent earlier on another connection is read before a later answer)
      await this.client.chats();
      const running = (await this.client.chats()).find((c) => c.id === this.chat)?.running;
      if (!this.turned && !running) end.resolve(0);
      let code = await end.promise;
      this.flush();
      if (this.dock.first && verbs(this.dock.first).includes("deny")) {
        await this.client.stop(this.chat).catch(() => undefined);
        this.screen.error(
          "a tool call waits for a human, and nobody can answer it here: the turn is stopped",
        );
        return 1;
      }
      await this.watchFeatures(); // a feature started while the stream was down is the chat's too
      const waiting = this.ofChat(await this.client.slips());
      for (const a of waiting) this.dock.add(a);
      if (waiting.length > 0 || this.dock.slips.length > 0) {
        this.screen.error(
          "a slip waits for a human: answer it in the web UI or in `luxebots chat`",
        );
        code = 1;
      }
      return code;
    } catch (e) {
      this.fail(e);
      return 1;
    } finally {
      stream.close();
      this.setBusy(false);
    }
  }
}

export interface RunOpts {
  client: Client;
  input: TerminalInput;
  output: Terminal;
  err?: Writable;
  env: NodeJS.ProcessEnv;
  model?: string;
  effort?: string;
  /** `--continue`: the newest terminal chat of this folder */
  resume: boolean;
  /** print mode: this message, one turn, then exit */
  print?: string;
}

/** `luxebots chat` on streams: a terminal chat (print mode when `print` is set), and its exit code. */
export async function runChat(o: RunOpts): Promise<number> {
  const tty = o.output.isTTY === true && o.input.isTTY === true;
  const live = o.print === undefined && tty && o.env.TERM !== "dumb";
  const color = o.output.isTTY === true && !o.env.NO_COLOR;
  const screen = new Screen(o.input, o.output, { live, color, err: o.err });
  const opts = { client: o.client, screen, model: o.model, effort: o.effort };
  try {
    if (o.print !== undefined) return await new PrintChat(opts).once(o.print);
    if (!live) {
      screen.error('luxebots chat: needs a terminal; use -p "text" to send one message');
      return 1;
    }
    return await new TuiChat(opts).run(o.resume);
  } catch (e) {
    screen.error(`error: ${e instanceof ApiError ? e.message : errorText(e)}`);
    return 1;
  } finally {
    screen.close(); // the terminal is as it was, whatever happened
  }
}
