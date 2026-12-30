/**
 * The terminal: text that is done goes into the terminal's own scrollback; below it a live area
 * (a status row, the lines of a message being composed, and the input row) is redrawn each time
 * something is printed above it. The input is `node:readline`'s line editor (keys, cursor, wide
 * text) with its output thrown away: it only holds the line and where the cursor is in it, and the
 * screen draws them itself, because it is the only one that knows what else is on the terminal.
 * Its keys come through `Keys`, so the chat decides what each one does. Built on the streams it is
 * given. Without a terminal (`live` off) there is no live area and no input: text is only written.
 */
import readline from "node:readline";
import { PassThrough, type Readable, Writable } from "node:stream";
import { clip, type Look, MARK, paint } from "./style.ts";

/** A stream that is a terminal when it has a width. */
export type Terminal = Writable & { columns?: number; isTTY?: boolean };

/** What the keys are read from: a terminal's input has a raw mode. */
export type TerminalInput = Readable & { isTTY?: boolean; setRawMode?(mode: boolean): unknown };

/** The line editor; its line and cursor are plain fields that are set to change the line (the types say read-only). */
type Editor = readline.Interface & { line: string; cursor: number };

/** What the keys do; the chat sets them. */
export interface Keys {
  /** Enter, with the line that was typed (the input is empty again). */
  enter(text: string): void;
  /** Alt+Enter or Ctrl+Enter, with the line that was typed. */
  altEnter(text: string): void;
  esc(): void;
  /** Bracketed paste: all of it, line ends as `\n`. */
  paste(text: string): void;
  tab(): void;
  /** Ctrl+C. */
  interrupt(): void;
  /** Ctrl+D on an empty line. */
  eof(): void;
  /** The input ended. */
  end(): void;
}

const NOTHING: Keys = {
  enter() {},
  altEnter() {},
  esc() {},
  eof() {},
  paste() {},
  tab() {},
  interrupt() {},
  end() {},
};

export interface ScreenOpts {
  /** A terminal both ways: the live area and the keys. */
  live: boolean;
  /** Escape codes for colour and style. */
  color: boolean;
  /** Where errors go without a live area (default: the output). */
  err?: Writable;
}

/** What `readline` says of a key. */
interface Key {
  name?: string;
  ctrl?: boolean;
  meta?: boolean;
  shift?: boolean;
}

/** Where the line editor writes: nowhere, but it still reads the terminal's width from here. */
class Sink extends Writable {
  private readonly tty: Terminal;

  constructor(tty: Terminal) {
    super();
    this.tty = tty;
  }

  get columns(): number | undefined {
    return this.tty.columns;
  }

  override _write(_chunk: unknown, _enc: string, done: () => void): void {
    done();
  }
}

const NL = "\r\n";
const DRAFT_ROWS = 6;
const HISTORY = 200;

/** Move the cursor up `n` rows (nothing for 0: the code would move one). */
const up = (n: number): string => (n > 0 ? `\x1b[${n}A` : "");

export class Screen {
  readonly look: Look;
  readonly live: boolean;
  private keys: Keys = NOTHING;
  private readonly out: Terminal;
  private readonly err: Writable;
  private readonly rl: Editor | null;
  /** The rows between the scrollback and the input row: the status and the draft. */
  private above = 0;
  private statusText = "";
  private draft: string[] = [];
  private mark = MARK;
  private closed = false;
  /** Sent messages, oldest first; `at` is where Up and Down are in them. */
  private sent: string[] = [];
  private at = 0;
  private stash = "";
  /** The text of a bracketed paste while it comes in. */
  private pasting: string | null = null;
  private returnAt = 0;
  private readonly source: TerminalInput;

  constructor(input: TerminalInput, output: Terminal, opts: ScreenOpts) {
    this.look = { color: opts.color };
    this.live = opts.live;
    this.out = output;
    this.err = opts.err ?? output;
    this.source = input;
    if (!opts.live) {
      this.rl = null;
      return;
    }
    // The editor reads nothing itself: the keys are read here (`keypress` events of the input,
    // the public route) and what the chat does not take is handed to it with `write`.
    const rl: Editor = readline.createInterface({
      input: new PassThrough(),
      output: new Sink(output),
      terminal: true,
      prompt: this.mark,
      escapeCodeTimeout: 40,
    });
    this.rl = rl;
    readline.emitKeypressEvents(input, rl);
    input.on("keypress", this.onKeypress);
    input.on("end", this.onEnd);
    input.setRawMode?.(true);
    input.resume();
    output.on("resize", this.onResize);
    process.once("exit", this.restore);
    this.out.write("\x1b[?2004h"); // bracketed paste: a paste comes as one piece
    this.out.write(this.area() + this.input());
  }

  private readonly onKeypress = (s: string | undefined, key: Key | undefined): void =>
    this.onKey(s, key ?? {});
  private readonly onEnd = (): void => {
    if (!this.closed) this.keys.end();
  };
  private readonly onResize = (): void => this.draw("", this.rows());
  /** The process ends with the screen open: raw mode and bracketed paste do not outlive it. */
  private readonly restore = (): void => {
    this.out.write("\x1b[?2004l");
    this.source.setRawMode?.(false);
  };

  private get columns(): number {
    return this.out.columns || 80;
  }

  /** How many rows below the input's first row the cursor is (a typed line can wrap). */
  private rows(): number {
    return this.rl?.getCursorPos().rows ?? 0;
  }

  /** The status row and the draft rows, each ended; remembers how many rows they are. */
  private area(): string {
    const width = Math.max(1, this.columns - 1);
    const rows = [paint(this.look, "dim", clip(this.statusText, width))];
    const draft = this.draft;
    const hidden = draft.length > DRAFT_ROWS ? draft.length - (DRAFT_ROWS - 1) : 0;
    if (hidden > 0) rows.push(paint(this.look, "dim", clip(`… ${hidden} earlier lines`, width)));
    for (const l of draft.slice(hidden)) {
      rows.push(paint(this.look, "dim", `│ ${clip(l, Math.max(1, width - 2))}`));
    }
    this.above = rows.length;
    return rows.map((r) => r + NL).join("");
  }

  /** What the keys do from now on: the chat's own, once it is built (the screen is made before it). */
  onKeys(keys: Keys): void {
    this.keys = keys;
  }

  /** The input row: the mark and the line, and the cursor back where it is in them. */
  private input(): string {
    const rl = this.rl;
    if (rl === null) return "";
    const at = rl.cursor;
    rl.cursor = rl.line.length;
    const end = rl.getCursorPos();
    rl.cursor = at;
    const cur = rl.getCursorPos();
    // a line that fills its last row exactly needs one more cell, or the terminal waits to wrap
    const fill = end.cols === 0 ? " " : "";
    return `${paint(this.look, "gold", this.mark)}${rl.line}${fill}\x1b[${cur.cols + 1}G${up(end.rows - cur.rows)}`;
  }

  /**
   * Wipe the live area from its first row (`rows` is how far down the cursor is in the input),
   * write `text` (whole lines) there, and draw the area under it again.
   */
  private draw(text: string, rows: number): void {
    this.out.write(`${up(rows + this.above)}\r\x1b[J${text}${this.area()}${this.input()}`);
  }

  /** Draw the input row again; `rows` is how far down the cursor was in it. */
  private redrawInput(rows: number): void {
    this.out.write(`${up(rows)}\r\x1b[J${this.input()}`);
  }

  /** Whole lines of finished text. */
  print(text: string): void {
    const t = text.endsWith("\n") ? text : `${text}\n`;
    if (this.rl === null || this.closed) this.out.write(t);
    else this.draw(t.replace(/\r?\n/g, NL), this.rows());
  }

  /** An error: in the scrollback in red, or on the error stream without a live area. */
  error(text: string): void {
    if (this.rl === null || this.closed) this.err.write(`${text}\n`);
    else this.print(paint(this.look, "red", text));
  }

  /** The row above the input. */
  status(text: string): void {
    if (text === this.statusText) return;
    this.statusText = text;
    if (this.rl !== null) this.draw("", this.rows());
  }

  /** The lines of the message being composed (all but the one in the input). */
  setDraft(lines: string[]): void {
    this.draft = lines;
    if (this.rl !== null) this.draw("", this.rows());
  }

  /** The prompt mark, plain text; it is painted gold. */
  prompt(mark: string): void {
    this.mark = mark;
    if (this.rl === null) return;
    this.rl.setPrompt(mark);
    this.draw("", this.rows());
  }

  get line(): string {
    return this.rl?.line ?? "";
  }

  get cursor(): number {
    return this.rl?.cursor ?? 0;
  }

  /** Replace the typed line (the cursor at `cursor`, default the end). */
  setLine(text: string, cursor = text.length): void {
    if (this.rl === null) return;
    const rows = this.rows();
    this.rl.line = text;
    this.rl.cursor = cursor;
    this.redrawInput(rows);
  }

  /** Type `text` at the cursor. */
  insert(text: string): void {
    if (this.rl === null) return;
    const rows = this.rows();
    this.rl.write(text);
    this.redrawInput(rows);
  }

  /** A message that was sent, for Up. */
  remember(text: string): void {
    if (text !== "" && this.sent.at(-1) !== text) this.sent.push(text);
    this.sent = this.sent.slice(-HISTORY);
    this.at = this.sent.length;
  }

  /** Messages of an earlier time, oldest first, for Up. */
  seed(messages: string[]): void {
    this.sent = messages.slice(-HISTORY);
    this.at = this.sent.length;
  }

  /** Leave the live area: the rows of it are wiped, and the terminal is as it was. */
  close(): void {
    if (this.rl === null || this.closed) return;
    this.closed = true;
    process.off("exit", this.restore);
    this.out.off("resize", this.onResize);
    this.source.off("keypress", this.onKeypress);
    this.source.off("end", this.onEnd);
    this.source.setRawMode?.(false);
    this.source.pause();
    this.out.write(`${up(this.rows() + this.above)}\r\x1b[J\x1b[?2004l`);
    this.rl.close();
  }

  /** The typed line, taken: the input is empty and the rows it filled are drawn again. */
  private take(): string {
    const text = this.line;
    this.setLine("");
    return text;
  }

  /** Up and Down: the messages sent before; what was being typed comes back at the bottom. */
  private recall(step: -1 | 1): void {
    const to = this.at + step;
    if (to < 0 || to > this.sent.length) return;
    if (this.at === this.sent.length) this.stash = this.line;
    this.at = to;
    this.setLine(to === this.sent.length ? this.stash : this.sent[to]);
  }

  /** A key the line editor handles (a letter, the cursor keys, delete): then the input is drawn again. */
  private edit(s: string | undefined, key: Key): void {
    const rl = this.rl;
    if (rl === null) return;
    const rows = this.rows();
    const was = rl.line;
    const atEnd = rl.cursor === was.length;
    rl.write(s, key);
    // one more letter at the end of a line that stays on its row: only that letter is written
    const typed = s !== undefined && !key.ctrl && !key.meta && rl.line === was + s && atEnd;
    const end = rl.getCursorPos();
    if (typed && end.cols !== 0 && end.rows === rows) this.out.write(s);
    else this.redrawInput(rows);
  }

  private onKey(s: string | undefined, key: Key): void {
    if (this.pasting !== null) {
      if (key.name === "paste-end") {
        const text = this.pasting.replace(/\r\n?/g, "\n");
        this.pasting = null;
        this.keys.paste(text);
      } else if (s !== undefined) this.pasting += s;
      return;
    }
    const plain = !key.ctrl && !key.meta && !key.shift;
    if (key.name === "paste-start") this.pasting = "";
    else if (key.name === "escape") this.keys.esc();
    else if (key.name === "return" || key.name === "enter") {
      const now = Date.now();
      // `\r\n` from one Enter: the `\n` is not another key
      if (key.name === "enter" && now - this.returnAt < 80) return;
      if (key.name === "return") this.returnAt = now;
      const text = this.take();
      if (key.name === "enter" || key.meta) this.keys.altEnter(text);
      else this.keys.enter(text);
    } else if (key.ctrl && key.name === "c") this.keys.interrupt();
    else if (key.ctrl && key.name === "d" && this.line === "") this.keys.eof();
    else if (key.ctrl && key.name === "l") this.draw("", this.rows());
    else if (key.name === "tab") this.keys.tab();
    else if (plain && (key.name === "up" || key.name === "down")) {
      this.recall(key.name === "up" ? -1 : 1);
    } else this.edit(s, key);
  }
}
