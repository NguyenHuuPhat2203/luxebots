/**
 * One chat in the terminal: the server's messages as text on the `Screen` (`Lines` words them,
 * `style` paints them), the keys as what they do (send, steer, queue, stop, answer a slip), and
 * the commands the terminal has of its own. It only speaks HTTP, through `Client`.
 */
import { randomBytes, randomUUID } from "node:crypto";
import { writeFileSync } from "node:fs";
import path from "node:path";
import type { Writable } from "node:stream";
import { asEffort, EFFORTS } from "../../core/domain.ts";
import type { ChannelMsg, Chat, SlipMsg } from "../../core/wire.ts";
import { errorText } from "../../std/compat.ts";
import { COMMANDS } from "../commands/table.ts";
import { asFormat, FORMATS } from "../export.ts";
import { answerOf, Lines, labelOf, slipText, type Verb, verbs } from "../lines.ts";
import { ApiError, type Client, type Stream } from "./client.ts";
import { Screen, type Terminal, type TerminalInput } from "./screen.ts";
import { frame, human, type Look, MARK, Md, paint } from "./style.ts";

/** The commands only the terminal has; everything else typed with a `/` goes to the server. */
const OWN = ["/quit", "/chats", "/model", "/keys", "/next", "/fork", "/export"];

/** How many lines of an earlier chat are shown again when it is opened. */
const TAIL = 20;

/** The keys, as `/keys` lists them. */
const KEYS: readonly (readonly [string, string])[] = [
  ["Enter", "send; a turn is running: steer it"],
  ["Alt+Enter, Ctrl+Enter", "queue a follow-up for after this turn"],
  ["\\ then Enter", "a new line in the message (a paste too)"],
  ["Esc", "deny the waiting tool call, else stop the turn"],
  ["Ctrl+C", "clear the line; twice on an empty one: leave"],
  ["Ctrl+D", "leave, on an empty line"],
  ["Tab", "complete a / command or an @path"],
  ["Up, Down", "the messages sent before"],
  ["1-9, y, n", "a line of only that answers a waiting slip (Enter)"],
  ["/next", "run the queued follow-ups again, when a turn that failed or was stopped paused them"],
  [
    "/fork [n]",
    "a new chat from your n-th message back, that message in its line to edit and send",
  ],
];

/** `3h ago`, from unix seconds. */
function ago(at: number): string {
  if (at <= 0) return "no date";
  const s = Math.max(0, Math.round(Date.now() / 1000 - at));
  if (s < 90) return "just now";
  if (s < 5400) return `${Math.round(s / 60)}m ago`;
  if (s < 129600) return `${Math.round(s / 3600)}h ago`;
  return `${Math.round(s / 86400)}d ago`;
}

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
  private model: string | undefined;
  private effort: string | undefined;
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
  /** The slips waiting for the human, the first one is the one the keys answer. */
  protected slips: SlipMsg[] = [];
  private readonly drawn = new Set<SlipMsg>();
  /** A Reject waits for its reason: the slip it is for. */
  private reason: SlipMsg | null = null;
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
    this.model = o.model;
    this.effort = o.effort;
    this.write = (text) => this.screen.print(text);
    this.md = new Md(this.look);
    this.lines = this.fresh(`tui:${randomBytes(4).toString("hex")}`);
    this.screen.onKeys({
      enter: (text) => this.enter(text, "steer"),
      altEnter: (text) => this.enter(text, "follow_up"),
      esc: () => this.esc(),
      paste: (text) => this.paste(text),
      tab: () => void this.complete(),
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
    return new Lines([], chat, true, new Set(), this.client.repo);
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
    if (this.reason) return "reject: say what to change · Enter sends · Esc cancels";
    const ask = this.slips[0];
    if (ask) return `needs you: ${this.title(ask)} · ${this.hint(ask)}`;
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
    const pick = [this.model ?? "auto", this.effort].filter(Boolean).join(" ");
    const waiting =
      this.queued > 0 && this.paused ? `${this.queued} queued, paused · /next sends` : "";
    return [path.basename(this.client.repo), pick, waiting, "/keys"].filter(Boolean).join(" · ");
  }

  private sync(): void {
    this.screen.status(this.statusLine());
  }

  private markNow(): void {
    this.screen.prompt(this.reason ? "reject> " : this.draft.length > 0 ? "… " : MARK);
  }

  // ---- slips -----------------------------------------------------------------------------

  private title(ask: SlipMsg): string {
    return (slipText(ask).split("\n")[0] ?? "").replace(/\*\*|`/g, "");
  }

  private hint(ask: SlipMsg): string {
    const n = verbs(ask).length;
    return ask.kind === "tool"
      ? `1-${n} or y/n, then Enter · Esc denies at once · or type a message to deny it and say why`
      : `1-${n} or y/n, then Enter · or type a reply`;
  }

  /** A slip as a frame: its text, the numbered choices, and the keys. */
  private frameOf(ask: SlipMsg): string[] {
    const md = new Md(this.look);
    const [, ...rest] = slipText(ask).split("\n");
    const choices = verbs(ask)
      .map((v, i) => `${i + 1} ${labelOf(v, ask)}`)
      .join("   ");
    return frame(
      this.look,
      this.title(ask),
      [...rest.map((l) => md.line(l)), "", choices],
      this.hint(ask),
    );
  }

  /** The first slip in line is put in front of the human, once. */
  private show(): void {
    const ask = this.slips[0];
    if (ask === undefined || this.drawn.has(ask)) return;
    this.drawn.add(ask);
    this.flush();
    this.write(`${this.frameOf(ask).join("\n")}\n`);
    this.blank = false;
    this.shown();
  }

  /** A slip was put in front of the human. */
  protected shown(): void {}

  /** Whether the human's own messages are shown when the server says them. */
  protected echoes(): boolean {
    return true;
  }

  protected add(ask: SlipMsg): void {
    if (this.slips.some((s) => s.channel === ask.channel && s.key === ask.key)) return;
    this.slips.push(ask);
    this.show();
  }

  /** The slip `key` of `channel` is answered or gone. */
  private drop(channel: string, key: string): void {
    const was = this.slips[0];
    this.slips = this.slips.filter((s) => !(s.channel === channel && s.key === key));
    if (this.reason && this.reason.channel === channel && this.reason.key === key) {
      this.reason = null;
      this.markNow();
    }
    if (this.slips[0] !== was) this.show();
  }

  private async answer(ask: SlipMsg, verb: Verb, reason = ""): Promise<void> {
    try {
      const done = await this.client.answer(ask.channel, ask.key, {
        ...answerOf(verb),
        reason,
      });
      this.drop(ask.channel, ask.key);
      if (done.note) this.note(done.note);
    } catch (e) {
      if (e instanceof ApiError && e.status === 409) this.drop(ask.channel, ask.key);
      this.fail(e);
    }
    this.sync();
  }

  /** What a line that is a digit, `y` or `n` and nothing else answers `ask` with; undefined for any other line. */
  private verbOf(ask: SlipMsg, line: string): Verb | undefined {
    const word = line.trim().toLowerCase();
    const all = verbs(ask);
    if (/^[1-9]$/.test(word)) return all[Number(word) - 1];
    return word === "y" ? all[0] : word === "n" ? all.at(-1) : undefined;
  }

  private choose(ask: SlipMsg, verb: Verb): void {
    if (verb === "reject") {
      this.reason = ask;
      this.markNow();
      this.sync();
    } else void this.answer(ask, verb);
  }

  // ---- keys ------------------------------------------------------------------------------

  private esc(): void {
    if (this.reason) {
      this.reason = null;
      this.markNow();
      this.sync();
      return;
    }
    const ask = this.slips[0];
    if (ask?.kind === "tool") void this.answer(ask, "deny");
    else if (this.busy) void this.stop();
  }

  /** Stop the turn; what the developer had not read comes back to the input. */
  private async stop(): Promise<void> {
    try {
      const back = await this.client.stop(this.chat);
      const texts = [...back.back, ...back.follow_ups].map((m) => m.text);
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
    } else if (this.reason) this.esc();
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
    if (this.reason) {
      const ask = this.reason;
      this.reason = null;
      this.markNow();
      void this.answer(ask, "reject", text.trim());
      return;
    }
    const ask = this.slips[0];
    const verb = ask && this.draft.length === 0 ? this.verbOf(ask, text) : undefined;
    if (ask && verb) {
      this.choose(ask, verb);
      return;
    }
    if (ask && this.draft.length === 0 && /^[1-9]$/.test(text.trim())) {
      this.note(`there is no choice ${text.trim()}: 1-${verbs(ask).length}, or y/n`); // the slip waits
      return;
    }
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
      if (text.startsWith("/") && (await this.own(text))) return;
      await this.client.say(this.chat, text, { id: randomUUID(), kind, ...this.picked() });
    } catch (e) {
      this.fail(e);
      if (!text.startsWith("/")) this.paste(text); // not sent: it is not lost
    } finally {
      this.sync();
    }
  }

  // ---- the terminal's own commands ---------------------------------------------------------

  /** `/quit`, `/chats`, `/model`, `/keys`, `/next`, `/fork`: done here (true), or none of them (false). */
  private async own(text: string): Promise<boolean> {
    const [cmd, ...args] = text.trim().split(/\s+/);
    if (cmd === "/quit") this.exit?.(0);
    else if (cmd === "/keys") {
      this.flush();
      this.put(["", ...KEYS.map(([k, what]) => `  ${k.padEnd(22)}${what}`), ""]);
    } else if (cmd === "/chats") await this.chats(args[0]);
    else if (cmd === "/model") this.pick(args[0], args[1]);
    else if (cmd === "/next") await this.client.next(this.chat);
    else if (cmd === "/fork") await this.fork(args[0]);
    else if (cmd === "/export") await this.saved(args);
    else return false;
    return true;
  }

  /** `/fork [n]`: a new chat from your n-th message back (the last, by default), opened here with that message in the line. */
  private async fork(arg: string | undefined): Promise<void> {
    const back = arg === undefined ? 1 : Number(arg);
    if (!Number.isInteger(back) || back < 1) {
      this.screen.error("error: /fork [n]: n counts your messages back, from 1");
      return;
    }
    const sent = (await this.client.log(this.chat)).filter((m) => m.type === "human");
    const row = sent.at(-back)?.id;
    if (row === undefined) {
      this.screen.error(`error: there is no message ${back} back in this chat`);
      return;
    }
    const forked = await this.client.fork(this.chat, row);
    await this.open(forked.channel);
    this.paste(forked.text);
  }

  /**
   * `/export [md|html] [--raw]`: the server makes the file, and it is saved in the folder the
   * chat works in (the web UI downloads it instead). The exit code of print mode: 0 saved, 1 not.
   */
  protected async saved(args: string[]): Promise<number> {
    let format = "md";
    let raw = false;
    for (const arg of args) {
      if (arg === "--raw") raw = true;
      else if (asFormat(arg) !== null) format = arg;
      else {
        this.screen.error(`error: usage: /export [${FORMATS.join("|")}] [--raw]`);
        return 1;
      }
    }
    try {
      const file = await this.client.export(this.chat, format, raw);
      const where = path.join(this.client.repo, file.name);
      writeFileSync(where, file.body, "utf-8");
      this.note(
        `saved ${where}${raw ? " (not redacted: keep it to yourself)" : " (redacted: read it before you share it)"}`,
      );
      return 0;
    } catch (e) {
      this.fail(e);
      return 1;
    }
  }

  private pick(name: string | undefined, effort: string | undefined): void {
    if (effort !== undefined && asEffort(effort) === null) {
      this.screen.error(`error: effort is one of ${EFFORTS.join(", ")}`);
      return;
    }
    if (name !== undefined) this.model = name === "auto" ? undefined : name;
    if (effort !== undefined) this.effort = effort;
    this.note(`model ${this.model ?? "auto"}${this.effort ? `, effort ${this.effort}` : ""}`);
  }

  /** This folder's terminal chats that have a message in them, the newest first. */
  private async earlier(): Promise<Chat[]> {
    return (await this.client.chats()).filter((c) => c.source === "tui" && c.title !== "");
  }

  /** `/chats` lists this folder's terminal chats; `/chats <n>` opens one. */
  private async chats(arg: string | undefined): Promise<void> {
    const rows = (await this.earlier()).slice(0, 15);
    if (arg !== undefined) {
      const row = rows[Number(arg) - 1];
      if (row === undefined) this.screen.error(`error: no chat ${arg}: /chats lists them`);
      else await this.open(row.id);
      return;
    }
    this.put([
      "",
      ...(rows.length === 0 ? ["  no terminal chat in this folder yet"] : []),
      ...rows.map(
        (c, i) =>
          `${c.id === this.chat ? "*" : " "} ${String(i + 1).padStart(2)}  ${c.title}  · ${ago(c.updated)}${c.running ? " · running" : ""}`,
      ),
      "",
    ]);
  }

  /** Tab: a `/` command, or the path after an `@`. */
  private async complete(): Promise<void> {
    const line = this.screen.line;
    const at = this.screen.cursor;
    const before = line.slice(0, at);
    const after = line.slice(at);
    try {
      const mention = /@(\S*)$/.exec(before);
      if (mention !== null) {
        const files = await this.client.files(mention[1]);
        if (this.screen.line !== line) return; // typed meanwhile
        const head = before.slice(0, before.length - mention[0].length);
        if (files.length === 1) this.fill(`${head}@${files[0]} `, after);
        else if (files.length > 1) this.note(files.slice(0, 15).join("  "));
        return;
      }
      if (!/^\/\S*$/.test(before)) return;
      const names = [...new Set([...OWN, ...COMMANDS.map((r) => r[0])])].filter((n) =>
        n.startsWith(before),
      );
      if (names.length === 1) return this.fill(`${names[0]} `, after);
      let common = names[0] ?? "";
      for (const n of names) while (!n.startsWith(common)) common = common.slice(0, -1);
      if (common.length > before.length) this.fill(common, after);
      else if (names.length > 1) this.note(names.join("  "));
    } catch (e) {
      this.fail(e);
    }
  }

  private fill(head: string, after: string): void {
    this.screen.setLine(head + after, head.length);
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
  private step(msg: ChannelMsg): void {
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
    if (msg.type === "decision") this.drop(msg.channel, msg.key);
    if (msg.type === "trace" && own && msg.kind === "tool_use" && !msg.parent) {
      this.doing = `${msg.tool ?? "tool"} ${(msg.text.split("\n")[0] ?? "").slice(0, 40)}`.trim();
    }
    const text = this.lines.call(msg);
    const asks = this.lines.takeAsks();
    if (asks.length > 0) for (const a of asks) this.add(a);
    else if (text) this.emit(text);
    if (msg.type === "turn" && own) this.onTurn(msg);
  }

  /** The chat's own turn starts or ends. */
  protected onTurn(msg: TurnMsg): void {
    this.setBusy(msg.running);
  }

  protected handle(msg: ChannelMsg): void {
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
  protected ofChat(asks: SlipMsg[]): SlipMsg[] {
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
      const waiting = (s: SlipMsg) => mine.some((a) => a.channel === s.channel && a.key === s.key);
      const first = this.slips[0];
      this.slips = this.slips.filter(waiting);
      if (this.slips[0] !== first) this.show();
      for (const a of mine) this.add(a);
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
    this.slips = [];
    this.drawn.clear();
    this.reason = null;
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
        target = (await this.earlier())[0]?.id ?? null;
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
    return {
      ...(this.model === undefined ? {} : { model: this.model }),
      ...(this.effort === undefined ? {} : { effort: this.effort }),
    };
  }
}

/** The `turn` message of the server. */
type TurnMsg = Extract<ChannelMsg, { type: "turn" }>;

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
    if (cmd === "/export") return await this.saved(args); // a file, not a turn: no stream to wait on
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
      if (this.slips[0]?.kind === "tool") {
        await this.client.stop(this.chat).catch(() => undefined);
        this.screen.error(
          "a tool call waits for a human, and nobody can answer it here: the turn is stopped",
        );
        return 1;
      }
      await this.watchFeatures(); // a feature started while the stream was down is the chat's too
      const waiting = this.ofChat(await this.client.slips());
      for (const a of waiting) this.add(a);
      if (waiting.length > 0 || this.slips.length > 0) {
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
