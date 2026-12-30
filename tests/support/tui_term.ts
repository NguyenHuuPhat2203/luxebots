/** A terminal for the terminal chat's tests: a tiny VT screen to write to, and a keyboard to type on. */
import { PassThrough, Writable } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";

/**
 * The part of a VT100 `readline` and the screen use: printable text with the autowrap of a real
 * terminal (a char in the last column waits for the next one), CR, LF with scrolling, and the CSI
 * moves and erases (`A B C D G K J`); colours (`m`) and modes (`h l`) are read and ignored.
 */
export class VirtualTerminal extends Writable {
  readonly isTTY = true;
  columns: number;
  readonly height: number;
  /** every byte written, as it came */
  raw = "";
  private scrolled: string[] = [];
  private grid: string[][];
  private r = 0;
  private c = 0;
  private pending = false;

  constructor(columns = 40, height = 12) {
    super();
    this.columns = columns;
    this.height = height;
    this.grid = Array.from({ length: height }, () => []);
  }

  override _write(chunk: Buffer, _enc: string, done: () => void): void {
    this.feed(chunk.toString());
    done();
  }

  private put(ch: string): void {
    if (this.pending) {
      this.pending = false;
      this.lf();
      this.c = 0;
    }
    this.grid[this.r][this.c] = ch;
    if (this.c === this.columns - 1) this.pending = true;
    else this.c++;
  }

  private lf(): void {
    if (this.r === this.height - 1) {
      this.scrolled.push(this.row(this.grid.shift() ?? []));
      this.grid.push([]);
    } else this.r++;
  }

  private row(cells: string[]): string {
    return Array.from(cells, (x) => x ?? " ")
      .join("")
      .trimEnd();
  }

  private feed(text: string): void {
    this.raw += text;
    for (let i = 0; i < text.length; i++) {
      const ch = text[i];
      if (ch === "\x1b" && text[i + 1] === "[") {
        let j = i + 2;
        while (j < text.length && !/[@-~]/.test(text[j])) j++;
        this.csi(text.slice(i + 2, j), text[j]);
        i = j;
      } else if (ch === "\r") {
        this.c = 0;
        this.pending = false;
      } else if (ch === "\n") this.lf();
      else this.put(ch);
    }
  }

  private csi(params: string, final: string): void {
    const n = Number(params.replace(/\D/g, "")) || 0;
    const move = Math.max(1, n);
    this.pending = false;
    if (final === "A") this.r = Math.max(0, this.r - move);
    else if (final === "B") this.r = Math.min(this.height - 1, this.r + move);
    else if (final === "C") this.c = Math.min(this.columns - 1, this.c + move);
    else if (final === "D") this.c = Math.max(0, this.c - move);
    else if (final === "G") this.c = Math.min(this.columns - 1, Math.max(0, n - 1));
    else if (final === "K") {
      const row = this.grid[this.r];
      if (n === 0) row.length = Math.min(row.length, this.c);
      else if (n === 2) row.length = 0;
      else for (let k = 0; k <= this.c; k++) row[k] = " ";
    } else if (final === "J" && n === 0) {
      this.grid[this.r].length = Math.min(this.grid[this.r].length, this.c);
      for (let k = this.r + 1; k < this.height; k++) this.grid[k] = [];
    }
  }

  /** Everything on the terminal, the scrollback first, without the empty rows at the bottom. */
  lines(): string[] {
    const all = [...this.scrolled, ...this.grid.map((g) => this.row(g))];
    while (all.at(-1) === "") all.pop();
    return all;
  }

  /** Where the cursor is, in the grid. */
  get cursor(): { row: number; col: number } {
    return { row: this.r, col: this.c };
  }
}

/** What follows each `ESC [` in `raw`: the parameters and the final letter of every control sequence, and then some text. */
export function escapes(raw: string): string[] {
  return raw.split("\x1b[").slice(1);
}

/** The parameters of every colour or style (`m`) sequence in `raw`. */
export function sgrCodes(raw: string): string[] {
  return escapes(raw).flatMap((e) => {
    const m = /^([0-9;]*)m/.exec(e);
    return m ? [m[1]] : [];
  });
}

/** A terminal's keyboard: the stream the chat reads, and what a person can do on it. */
export class Keyboard extends PassThrough {
  readonly isTTY = true;

  /** Type `text` as it comes from the terminal (one write, one chunk). */
  async type(text: string): Promise<void> {
    this.write(text);
    await sleep(5);
  }

  /** The Escape key: the terminal sends it alone, and a decoder waits to see if more follows. */
  async esc(): Promise<void> {
    await this.type("\x1b");
    await sleep(80);
  }

  async enter(): Promise<void> {
    await this.type("\r");
  }

  async altEnter(): Promise<void> {
    await this.type("\x1b\r");
  }

  /** A bracketed paste, as a terminal that supports it sends one. */
  async paste(text: string): Promise<void> {
    await this.type(`\x1b[200~${text}\x1b[201~`);
  }
}
