import { type Look, MarkdownPainter, paint } from "./style.ts";

export class Transcript {
  private readonly look: Look;
  private readonly printOut: (text: string) => void;
  private painter: MarkdownPainter;
  private partialLine: string = "";
  private isLastLineBlank: boolean = true;

  constructor(look: Look, printOut: (text: string) => void) {
    this.look = look;
    this.printOut = printOut;
    this.painter = new MarkdownPainter(look);
  }

  reset(): void {
    this.painter = new MarkdownPainter(this.look);
    this.partialLine = "";
    this.isLastLineBlank = true;
  }

  showLines(lines: readonly string[]): void {
    const shown: string[] = [];
    for (const line of lines) {
      if (line.trim() === "" && !this.painter.inFence) {
        if (this.isLastLineBlank) continue;
        this.isLastLineBlank = true;
        shown.push("");
      } else {
        this.isLastLineBlank = false;
        shown.push(this.painter.line(line));
      }
    }
    if (shown.length > 0) this.printOut(`${shown.join("\n")}\n`);
  }

  showStreamed(text: string): void {
    this.partialLine += text;
    const cut: number = this.partialLine.lastIndexOf("\n");
    if (cut < 0) return;
    const whole: string = this.partialLine.slice(0, cut);
    this.partialLine = this.partialLine.slice(cut + 1);
    this.showLines(whole.split("\n"));
  }

  flush(): void {
    if (this.partialLine === "") return;
    const rest: string = this.partialLine;
    this.partialLine = "";
    this.showLines([rest]);
  }

  showBlock(block: string): void {
    this.flush();
    this.printOut(block);
    this.endBlock();
  }

  note(text: string): void {
    this.showBlock(`${paint(this.look, text, { kind: "dim" })}\n`);
  }

  endBlock(): void {
    this.isLastLineBlank = false;
  }
}
