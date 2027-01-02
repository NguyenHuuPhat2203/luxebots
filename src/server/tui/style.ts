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

export type PaintKind = keyof typeof CODES;

const RESET = "\x1b[0m";

export interface PaintStyle {
  kind: PaintKind;
  base?: PaintKind;
}

export function paint(look: Look, text: string, { kind, base }: PaintStyle): string {
  if (!look.color || text === "") return text;
  const back: string = base === undefined ? "" : `\x1b[${CODES[base]}m`;
  return `\x1b[${CODES[kind]}m${text}${RESET}${back}`;
}

export const MARK = "> ";

const FENCE = /^\s*```/;
const TOOL_LINE = /^`\[([+\-#/])\] (.*)`$/;
const TOOL_MARK_PAINT: Record<string, PaintKind | undefined> = {
  "+": "green",
  "-": "red",
  "#": "dim",
  "/": "dim",
};

const SOURCE_LINK: RegExp = /\[([^[\]]*)\]\(source:[^\s)]*(?:\s+"[^"]*")?\)/g;

export class MarkdownPainter {
  private fenced: boolean = false;
  readonly look: Look;

  constructor(look: Look) {
    this.look = look;
  }

  get inFence(): boolean {
    return this.fenced;
  }

  line(text: string): string {
    const isFence: boolean = FENCE.test(text);
    if (isFence) this.fenced = !this.fenced;
    if (isFence || this.fenced) return paint(this.look, text, { kind: "dim" });
    const call: RegExpExecArray | null = TOOL_LINE.exec(text);
    if (call) return this.toolLine(call[1], call[2]);
    return this.proseLine(text);
  }

  private toolLine(mark: string, rest: string): string {
    const kind: PaintKind | undefined = TOOL_MARK_PAINT[mark];
    const shown: string = kind ? paint(this.look, `[${mark}]`, { kind }) : `[${mark}]`;
    return `${shown} ${rest}`;
  }

  private proseLine(text: string): string {
    const heading: RegExpExecArray | null = /^#{1,6}\s+(.*)$/.exec(text);
    if (heading) return paint(this.look, this.inline(heading[1], "bold"), { kind: "bold" });
    const quote: RegExpExecArray | null = /^>\s?(.*)$/.exec(text);
    if (quote) return `${paint(this.look, "│ ", { kind: "dim" })}${this.inline(quote[1])}`;
    const bullet: RegExpExecArray | null = /^(\s*)[-*]\s+(.*)$/.exec(text);
    if (bullet) return `${bullet[1]}• ${this.inline(bullet[2])}`;
    return this.inline(text);
  }

  private inline(text: string, base?: PaintKind): string {
    return text
      .replace(SOURCE_LINK, "$1")
      .split(/(`[^`]*`)/)
      .map((part: string, index: number): string =>
        index % 2 === 1 ? this.codeSpan(part, base) : this.emphasis(part, base),
      )
      .join("");
  }

  private codeSpan(part: string, base: PaintKind | undefined): string {
    const tick: string = paint(this.look, "`", { kind: "dim", base });
    return `${tick}${part.slice(1, -1)}${tick}`;
  }

  private emphasis(part: string, base: PaintKind | undefined): string {
    const bold = (inner: string): string => paint(this.look, inner, { kind: "bold", base });
    const italic = (inner: string): string => paint(this.look, inner, { kind: "italic", base });
    return part
      .replace(/\[([^\]]+)\]\(([^)\s]+)\)/g, "$1 ($2)")
      .replace(/(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g, (_match: string, _marker: string, inner: string) =>
        bold(inner),
      )
      .replace(
        /(?<![\w*])\*(?=[^\s*])([^*]+?)(?<=[^\s*])\*(?![\w*])/g,
        (_match: string, inner: string) => italic(inner),
      )
      .replace(
        /(?<![\w_])_(?=[^\s_])([^_]+?)(?<=[^\s_])_(?![\w_])/g,
        (_match: string, inner: string) => italic(inner),
      );
  }
}

export function humanLines(
  look: Look,
  text: string,
  { isSteering }: { isSteering: boolean },
): string[] {
  const lines: string[] = text.split("\n");
  return lines.map((line: string, index: number): string => {
    const head: string = index === 0 ? paint(look, MARK, { kind: "gold" }) : "  ";
    const isLast: boolean = index === lines.length - 1;
    const tail: string = isSteering && isLast ? paint(look, "  (steering)", { kind: "dim" }) : "";
    return `${head}${line}${tail}`;
  });
}

export interface SlipFrame {
  title: string;
  body: string[];
  foot: string;
}

export function slipFrame(look: Look, { title, body, foot }: SlipFrame): string[] {
  const bar: string = paint(look, "│ ", { kind: "gold" });
  return [
    `${paint(look, "╭─ ", { kind: "gold" })}${paint(look, title, { kind: "bold" })}`,
    ...body.map((line: string): string => `${bar}${line}`),
    `${paint(look, "╰─ ", { kind: "gold" })}${paint(look, foot, { kind: "dim" })}`,
  ];
}

const WIDE_CHARACTER =
  /[\u1100-\u115f\u2e80-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6\u{1f300}-\u{1f64f}\u{1f680}-\u{1f6ff}\u{1f900}-\u{1faff}\u{20000}-\u{3fffd}]/u;
const ZERO_WIDTH_CHARACTER = /[\p{Mn}\p{Me}\p{Cf}\p{Cc}]/u;

export function cellWidth(character: string): number {
  if (ZERO_WIDTH_CHARACTER.test(character)) return 0;
  return WIDE_CHARACTER.test(character) ? 2 : 1;
}

export function textWidth(text: string): number {
  let total: number = 0;
  for (const character of text) total += cellWidth(character);
  return total;
}

export function clipToCells(text: string, maxCells: number): string {
  if (textWidth(text) <= maxCells) return text;
  let kept: string = "";
  let used: number = 0;
  for (const character of text) {
    const cells: number = cellWidth(character);
    if (used + cells > maxCells - 1) break;
    kept += character;
    used += cells;
  }
  return `${kept}…`;
}
