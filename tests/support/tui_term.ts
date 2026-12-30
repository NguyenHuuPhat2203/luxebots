import { PassThrough, Writable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";

const KEY_SETTLE_MS: number = 5;
const ESCAPE_DECODE_MS: number = 80;
const CONTROL_SEQUENCE_END: RegExp = /[@-~]/;

export interface CursorPosition {
  row: number;
  col: number;
}

export class VirtualTerminal extends Writable {
  readonly isTTY: boolean = true;
  columns: number;
  readonly height: number;
  raw: string = "";
  private readonly scrolled: string[] = [];
  private readonly grid: string[][];
  private row: number = 0;
  private column: number = 0;
  private isWrapPending: boolean = false;

  constructor(columns: number = 40, height: number = 12) {
    super();
    this.columns = columns;
    this.height = height;
    this.grid = Array.from({ length: height }, () => []);
  }

  override _write(chunk: Buffer, _encoding: string, done: () => void): void {
    this.feed(chunk.toString());
    done();
  }

  private putCharacter(character: string): void {
    if (this.isWrapPending) {
      this.isWrapPending = false;
      this.lineFeed();
      this.column = 0;
    }
    this.grid[this.row][this.column] = character;
    if (this.column === this.columns - 1) this.isWrapPending = true;
    else this.column++;
  }

  private lineFeed(): void {
    if (this.row === this.height - 1) {
      this.scrolled.push(this.textOfRow(this.grid.shift() ?? []));
      this.grid.push([]);
    } else this.row++;
  }

  private textOfRow(cells: string[]): string {
    return Array.from(cells, (cell) => cell ?? " ")
      .join("")
      .trimEnd();
  }

  private feed(text: string): void {
    this.raw += text;
    for (let i = 0; i < text.length; i++) {
      if (text[i] === "\x1b" && text[i + 1] === "[") i = this.readControlSequence(text, i + 2);
      else this.print(text[i]);
    }
  }

  private readControlSequence(text: string, start: number): number {
    let end = start;
    while (end < text.length && !CONTROL_SEQUENCE_END.test(text[end])) end++;
    this.applyControlSequence(text.slice(start, end), text[end]);
    return end;
  }

  private print(character: string): void {
    if (character === "\r") {
      this.column = 0;
      this.isWrapPending = false;
    } else if (character === "\n") this.lineFeed();
    else this.putCharacter(character);
  }

  private applyControlSequence(parameters: string, final: string): void {
    const parameter = Number(parameters.replace(/\D/g, "")) || 0;
    this.isWrapPending = false;
    if (final === "K") this.eraseInLine(parameter);
    else if (final === "J" && parameter === 0) this.eraseBelow();
    else this.moveCursor(final, parameter);
  }

  private moveCursor(final: string, parameter: number): void {
    const distance = Math.max(1, parameter);
    const lastColumn = this.columns - 1;
    if (final === "A") this.row = Math.max(0, this.row - distance);
    else if (final === "B") this.row = Math.min(this.height - 1, this.row + distance);
    else if (final === "C") this.column = Math.min(lastColumn, this.column + distance);
    else if (final === "D") this.column = Math.max(0, this.column - distance);
    else if (final === "G") this.column = Math.min(lastColumn, Math.max(0, parameter - 1));
  }

  private eraseInLine(mode: number): void {
    const cells = this.grid[this.row];
    if (mode === 0) cells.length = Math.min(cells.length, this.column);
    else if (mode === 2) cells.length = 0;
    else cells.fill(" ", 0, this.column + 1);
  }

  private eraseBelow(): void {
    this.eraseInLine(0);
    for (let below = this.row + 1; below < this.height; below++) this.grid[below] = [];
  }

  lines(): string[] {
    const all = [...this.scrolled, ...this.grid.map((cells) => this.textOfRow(cells))];
    while (all.at(-1) === "") all.pop();
    return all;
  }

  get cursor(): CursorPosition {
    return { row: this.row, col: this.column };
  }
}

export function escapes(raw: string): string[] {
  return raw.split("\x1b[").slice(1);
}

export function sgrCodes(raw: string): string[] {
  return escapes(raw).flatMap((sequence) => {
    const match = /^([0-9;]*)m/.exec(sequence);
    return match ? [match[1]] : [];
  });
}

export class Keyboard extends PassThrough {
  readonly isTTY: boolean = true;

  async type(text: string): Promise<void> {
    this.write(text);
    await sleep(KEY_SETTLE_MS);
  }

  async esc(): Promise<void> {
    await this.type("\x1b");
    await sleep(ESCAPE_DECODE_MS);
  }

  async enter(): Promise<void> {
    await this.type("\r");
  }

  async altEnter(): Promise<void> {
    await this.type("\x1b\r");
  }

  async paste(text: string): Promise<void> {
    await this.type(`\x1b[200~${text}\x1b[201~`);
  }
}
