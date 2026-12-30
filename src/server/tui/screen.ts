import readline from "node:readline";
import { PassThrough, type Readable, Writable } from "node:stream";
import { clipToCells, type Look, MARK, paint } from "./style.ts";

export type Terminal = Writable & { columns?: number; isTTY?: boolean };

export type TerminalInput = Readable & { isTTY?: boolean; setRawMode?(mode: boolean): unknown };

type WritableLineEditor = readline.Interface & { line: string; cursor: number };

export interface Keys {
  enter(text: string): void;
  altEnter(text: string): void;
  escape(): void;
  paste(text: string): void;
  tab(): void;
  interrupt(): void;
  endOfFile(): void;
  inputEnded(): void;
}

function ignore(): void {}

const UNBOUND_KEYS: Keys = {
  enter: ignore,
  altEnter: ignore,
  escape: ignore,
  paste: ignore,
  tab: ignore,
  interrupt: ignore,
  endOfFile: ignore,
  inputEnded: ignore,
};

export interface ScreenOptions {
  live: boolean;
  color: boolean;
  errorOutput?: Writable;
}

interface Key {
  name?: string;
  ctrl?: boolean;
  meta?: boolean;
  shift?: boolean;
}

class NullOutput extends Writable {
  private readonly terminal: Terminal;

  constructor(terminal: Terminal) {
    super();
    this.terminal = terminal;
  }

  get columns(): number | undefined {
    return this.terminal.columns;
  }

  override _write(_chunk: unknown, _encoding: string, done: () => void): void {
    done();
  }
}

const CRLF = "\r\n";
const DRAFT_ROWS = 6;
const HISTORY_LIMIT = 200;
const DEFAULT_COLUMNS = 80;
const ESCAPE_TIMEOUT_MS = 40;
const CRLF_PAIR_MS = 80;
const WRAP_PAD = " ";
const PASTE_ON = "\x1b[?2004h";
const PASTE_OFF = "\x1b[?2004l";
const CLEAR_BELOW = "\r\x1b[J";

function cursorUp(rows: number): string {
  return rows > 0 ? `\x1b[${rows}A` : "";
}

export class Screen {
  readonly look: Look;
  readonly live: boolean;
  private keys: Keys = UNBOUND_KEYS;
  private readonly output: Terminal;
  private readonly errorOutput: Writable;
  private readonly editor: WritableLineEditor | null;
  private rowsAboveInput: number = 0;
  private statusText: string = "";
  private draft: string[] = [];
  private mark: string = MARK;
  private closed: boolean = false;
  private sent: string[] = [];
  private historyIndex: number = 0;
  private stash: string = "";
  private pasting: string | null = null;
  private returnAt: number = 0;
  private readonly source: TerminalInput;

  constructor(input: TerminalInput, output: Terminal, options: ScreenOptions) {
    this.look = { color: options.color };
    this.live = options.live;
    this.output = output;
    this.errorOutput = options.errorOutput ?? output;
    this.source = input;
    this.editor = options.live ? this.startLineEditor() : null;
    if (this.editor !== null) this.takeOverTerminal(this.editor);
  }

  private startLineEditor(): WritableLineEditor {
    return readline.createInterface({
      input: new PassThrough(),
      output: new NullOutput(this.output),
      terminal: true,
      prompt: this.mark,
      escapeCodeTimeout: ESCAPE_TIMEOUT_MS,
    }) as WritableLineEditor;
  }

  private takeOverTerminal(editor: WritableLineEditor): void {
    readline.emitKeypressEvents(this.source, editor);
    this.source.on("keypress", this.onKeypress);
    this.source.on("end", this.onEnd);
    this.source.setRawMode?.(true);
    this.source.resume();
    this.output.on("resize", this.onResize);
    process.once("exit", this.restore);
    this.output.write(PASTE_ON);
    this.output.write(this.area() + this.inputRow());
  }

  private readonly onKeypress = (text: string | undefined, key: Key | undefined): void =>
    this.onKey(text, key ?? {});
  private readonly onEnd = (): void => {
    if (!this.closed) this.keys.inputEnded();
  };
  private readonly onResize = (): void => this.draw("", this.cursorRows());
  private readonly restore = (): void => {
    this.output.write(PASTE_OFF);
    this.source.setRawMode?.(false);
  };

  private get columns(): number {
    return this.output.columns || DEFAULT_COLUMNS;
  }

  private cursorRows(): number {
    return this.editor?.getCursorPos().rows ?? 0;
  }

  private area(): string {
    const width: number = Math.max(1, this.columns - 1);
    const rows: string[] = [paint(this.look, clipToCells(this.statusText, width), { kind: "dim" })];
    const hidden: number =
      this.draft.length > DRAFT_ROWS ? this.draft.length - (DRAFT_ROWS - 1) : 0;
    if (hidden > 0) {
      const summary: string = clipToCells(`… ${hidden} earlier lines`, width);
      rows.push(paint(this.look, summary, { kind: "dim" }));
    }
    for (const line of this.draft.slice(hidden)) {
      const clipped: string = clipToCells(line, Math.max(1, width - 2));
      rows.push(paint(this.look, `│ ${clipped}`, { kind: "dim" }));
    }
    this.rowsAboveInput = rows.length;
    return rows.map((row: string): string => row + CRLF).join("");
  }

  onKeys(keys: Keys): void {
    this.keys = keys;
  }

  private inputRow(): string {
    const editor: WritableLineEditor | null = this.editor;
    if (editor === null) return "";
    const position: number = editor.cursor;
    editor.cursor = editor.line.length;
    const end = editor.getCursorPos();
    editor.cursor = position;
    const cursor = editor.getCursorPos();
    const fillsLastRow: boolean = end.cols === 0;
    const pad: string = fillsLastRow ? WRAP_PAD : "";
    const mark: string = paint(this.look, this.mark, { kind: "gold" });
    return `${mark}${editor.line}${pad}\x1b[${cursor.cols + 1}G${cursorUp(end.rows - cursor.rows)}`;
  }

  private draw(text: string, cursorRows: number): void {
    const toTop: string = cursorUp(cursorRows + this.rowsAboveInput);
    this.output.write(`${toTop}${CLEAR_BELOW}${text}${this.area()}${this.inputRow()}`);
  }

  private redrawInput(cursorRows: number): void {
    this.output.write(`${cursorUp(cursorRows)}${CLEAR_BELOW}${this.inputRow()}`);
  }

  print(text: string): void {
    const whole: string = text.endsWith("\n") ? text : `${text}\n`;
    if (this.editor === null || this.closed) this.output.write(whole);
    else this.draw(whole.replace(/\r?\n/g, CRLF), this.cursorRows());
  }

  error(text: string): void {
    if (this.editor === null || this.closed) this.errorOutput.write(`${text}\n`);
    else this.print(paint(this.look, text, { kind: "red" }));
  }

  status(text: string): void {
    if (text === this.statusText) return;
    this.statusText = text;
    if (this.editor !== null) this.draw("", this.cursorRows());
  }

  setDraft(lines: string[]): void {
    this.draft = lines;
    if (this.editor !== null) this.draw("", this.cursorRows());
  }

  prompt(mark: string): void {
    this.mark = mark;
    if (this.editor === null) return;
    this.editor.setPrompt(mark);
    this.draw("", this.cursorRows());
  }

  get line(): string {
    return this.editor?.line ?? "";
  }

  get cursor(): number {
    return this.editor?.cursor ?? 0;
  }

  setLine(text: string, cursor: number = text.length): void {
    if (this.editor === null) return;
    const rows: number = this.cursorRows();
    this.editor.line = text;
    this.editor.cursor = cursor;
    this.redrawInput(rows);
  }

  insert(text: string): void {
    if (this.editor === null) return;
    const rows: number = this.cursorRows();
    this.editor.write(text);
    this.redrawInput(rows);
  }

  remember(text: string): void {
    if (text !== "" && this.sent.at(-1) !== text) this.sent.push(text);
    this.sent = this.sent.slice(-HISTORY_LIMIT);
    this.historyIndex = this.sent.length;
  }

  seed(messages: string[]): void {
    this.sent = messages.slice(-HISTORY_LIMIT);
    this.historyIndex = this.sent.length;
  }

  close(): void {
    if (this.editor === null || this.closed) return;
    this.closed = true;
    process.off("exit", this.restore);
    this.output.off("resize", this.onResize);
    this.source.off("keypress", this.onKeypress);
    this.source.off("end", this.onEnd);
    this.source.setRawMode?.(false);
    this.source.pause();
    const toTop: string = cursorUp(this.cursorRows() + this.rowsAboveInput);
    this.output.write(`${toTop}${CLEAR_BELOW}${PASTE_OFF}`);
    this.editor.close();
  }

  private takeLine(): string {
    const text: string = this.line;
    this.setLine("");
    return text;
  }

  private recall(step: -1 | 1): void {
    const target: number = this.historyIndex + step;
    if (target < 0 || target > this.sent.length) return;
    if (this.historyIndex === this.sent.length) this.stash = this.line;
    this.historyIndex = target;
    this.setLine(target === this.sent.length ? this.stash : this.sent[target]);
  }

  private editLine(text: string | undefined, key: Key): void {
    const editor: WritableLineEditor | null = this.editor;
    if (editor === null) return;
    const rows: number = this.cursorRows();
    const before: string = editor.line;
    const wasAtEnd: boolean = editor.cursor === before.length;
    editor.write(text, key);
    const appended: boolean =
      text !== undefined && !key.ctrl && !key.meta && editor.line === before + text && wasAtEnd;
    const end = editor.getCursorPos();
    if (appended && end.cols !== 0 && end.rows === rows) this.output.write(text as string);
    else this.redrawInput(rows);
  }

  private onPasting(text: string | undefined, key: Key): void {
    if (key.name === "paste-end") {
      const pasted: string = (this.pasting ?? "").replace(/\r\n?/g, "\n");
      this.pasting = null;
      this.keys.paste(pasted);
    } else if (text !== undefined) this.pasting += text;
  }

  private onReturn(key: Key): void {
    const now: number = Date.now();
    if (key.name === "enter" && now - this.returnAt < CRLF_PAIR_MS) return;
    if (key.name === "return") this.returnAt = now;
    const text: string = this.takeLine();
    if (key.name === "enter" || key.meta) this.keys.altEnter(text);
    else this.keys.enter(text);
  }

  private onControlKey(key: Key): boolean {
    if (!key.ctrl) return false;
    if (key.name === "c") this.keys.interrupt();
    else if (key.name === "d" && this.line === "") this.keys.endOfFile();
    else if (key.name === "l") this.draw("", this.cursorRows());
    else return false;
    return true;
  }

  private onKey(text: string | undefined, key: Key): void {
    if (this.pasting !== null) this.onPasting(text, key);
    else if (key.name === "paste-start") this.pasting = "";
    else if (key.name === "escape") this.keys.escape();
    else if (key.name === "return" || key.name === "enter") this.onReturn(key);
    else if (!this.onControlKey(key)) this.onOtherKey(text, key);
  }

  private onOtherKey(text: string | undefined, key: Key): void {
    const isPlain: boolean = !key.ctrl && !key.meta && !key.shift;
    if (key.name === "tab") this.keys.tab();
    else if (isPlain && (key.name === "up" || key.name === "down")) {
      this.recall(key.name === "up" ? -1 : 1);
    } else this.editLine(text, key);
  }
}
