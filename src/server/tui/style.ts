/**
 * What the terminal chat paints: the light markdown `Lines` emits and the model writes, as ANSI.
 * Pure. Gold is the human side only (the prompt mark, the slip's frame); `[+]` is green, `[-]` red.
 * With `color` off (not a terminal, or `NO_COLOR`) the same text comes out without a single escape.
 */

export interface Look {
  readonly color: boolean;
}

const CODES = {
  gold: "38;5;178",
  green: "32",
  red: "31",
  dim: "2",
  bold: "1",
  italic: "3",
} as const;

export type Paint = keyof typeof CODES;

const RESET = "\x1b[0m";

/** `text` in `kind`, and (inside a styled line) back to `base` afterwards. */
export function paint(look: Look, kind: Paint, text: string, base: Paint | null = null): string {
  if (!look.color || text === "") return text;
  return `\x1b[${CODES[kind]}m${text}${RESET}${base === null ? "" : `\x1b[${CODES[base]}m`}`;
}

/** The prompt mark of the human's own lines. */
export const MARK = "> ";

/** A fence's opening or closing line. */
const FENCE = /^\s*```/;
/**
 * A tool line of `Lines`: `` `[+] Read src/a.ts - 0.4s` ``. Only `Lines` writes one: it changes any
 * line of model prose or of a slip that starts like it (`unmark`), so no such line from the
 * server is anything but a call, and the painter needs to know no more than the text.
 */
const CALL = /^`\[([+\-#/])\] (.*)`$/;
const CALL_PAINT: Record<string, Paint | null> = {
  "+": "green",
  "-": "red",
  "#": "dim",
  "/": "dim",
};

/**
 * Markdown, one whole line at a time (a code fence spans lines, so it is remembered between
 * calls). Headings and bold are bold, `*x*` italic, a fence dim, a bullet a dot, a link
 * `text (url)`, a tool line its mark in colour; the text of inline code stays as written.
 */
export class Md {
  private fenced = false;
  readonly look: Look;

  constructor(look: Look) {
    this.look = look;
  }

  /** Inside a code fence: its blank lines count. */
  get inFence(): boolean {
    return this.fenced;
  }

  line(text: string): string {
    const { look } = this;
    if (FENCE.test(text)) {
      this.fenced = !this.fenced;
      return paint(look, "dim", text);
    }
    if (this.fenced) return paint(look, "dim", text);
    const call = CALL.exec(text);
    if (call) {
      const [, mark, rest] = call;
      const kind = CALL_PAINT[mark];
      return `${kind ? paint(look, kind, `[${mark}]`) : `[${mark}]`} ${rest}`;
    }
    const heading = /^#{1,6}\s+(.*)$/.exec(text);
    if (heading) return paint(look, "bold", this.inline(heading[1], "bold"));
    const quote = /^>\s?(.*)$/.exec(text);
    if (quote) return `${paint(look, "dim", "│ ")}${this.inline(quote[1])}`;
    const bullet = /^(\s*)[-*]\s+(.*)$/.exec(text);
    if (bullet) return `${bullet[1]}• ${this.inline(bullet[2])}`;
    return this.inline(text);
  }

  /** Spans inside a line: code stays as written, then bold, italic and links. */
  private inline(text: string, base: Paint | null = null): string {
    const { look } = this;
    return text
      .split(/(`[^`]*`)/)
      .map((part, i) => {
        if (i % 2 === 1)
          return `${paint(look, "dim", "`", base)}${part.slice(1, -1)}${paint(look, "dim", "`", base)}`;
        return part
          .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, "$1 ($2)")
          .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, (_, _m, s) => paint(look, "bold", s, base))
          .replace(/(?<![\w*])\*(?=[^\s*])([^*]+?)(?<=[^\s*])\*(?![\w*])/g, (_, s) =>
            paint(look, "italic", s, base),
          )
          .replace(/(?<![\w_])_(?=[^\s_])([^_]+?)(?<=[^\s_])_(?![\w_])/g, (_, s) =>
            paint(look, "italic", s, base),
          );
      })
      .join("");
  }
}

/** What the human typed, as the transcript keeps it: the gold mark, then the lines. `told`: it went into a running turn. */
export function human(look: Look, text: string, told: boolean): string[] {
  const lines = text.split("\n");
  return lines.map((l, i) => {
    const head = i === 0 ? paint(look, "gold", MARK) : "  ";
    const tail = told && i === lines.length - 1 ? paint(look, "dim", "  (steering)") : "";
    return `${head}${l}${tail}`;
  });
}

/** A slip: a gold bar down its left side, so it needs no width to be drawn right. */
export function frame(look: Look, title: string, body: string[], foot: string): string[] {
  const bar = paint(look, "gold", "│ ");
  return [
    `${paint(look, "gold", "╭─ ")}${paint(look, "bold", title)}`,
    ...body.map((l) => `${bar}${l}`),
    `${paint(look, "gold", "╰─ ")}${paint(look, "dim", foot)}`,
  ];
}

/** East Asian wide and fullwidth forms, and emoji: two cells each. */
const WIDE =
  /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{1f300}-\u{1f64f}\u{1f680}-\u{1f6ff}\u{1f900}-\u{1faff}\u{20000}-\u{3fffd}]/u;

/** How many cells of the terminal one character takes: none for a mark that combines, two for wide text. */
export function cells(ch: string): number {
  if (/[\p{Mn}\p{Me}\p{Cf}\p{Cc}]/u.test(ch)) return 0;
  return WIDE.test(ch) ? 2 : 1;
}

/** How many cells of the terminal `text` takes. */
export function width(text: string): number {
  let n = 0;
  for (const ch of text) n += cells(ch);
  return n;
}

/** `text` cut to `max` cells, its last one `…` when it was cut. */
export function clip(text: string, max: number): string {
  if (width(text) <= max) return text;
  let out = "";
  let used = 0;
  for (const ch of text) {
    const w = cells(ch);
    if (used + w > max - 1) break;
    out += ch;
    used += w;
  }
  return `${out}…`;
}
