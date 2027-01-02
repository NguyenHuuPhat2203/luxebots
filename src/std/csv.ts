const SEPARATORS: readonly string[] = [",", ";", "\t", "|"];

function separatorCounts(text: string): Map<string, number> {
  const counts = new Map<string, number>(SEPARATORS.map((separator) => [separator, 0]));
  let isQuoted = false;
  for (const character of text) {
    if (character === '"') isQuoted = !isQuoted;
    else if (isQuoted) continue;
    else if (character === "\n") break;
    else if (counts.has(character)) counts.set(character, (counts.get(character) ?? 0) + 1);
  }
  return counts;
}

export function separatorOf(text: string): string {
  const counts = [...separatorCounts(text)];
  return counts.reduce((best, entry) => (entry[1] > best[1] ? entry : best))[0];
}

export class CsvReader {
  private row: string[] = [];
  private field: string = "";
  private isQuoted: boolean = false;
  private wasQuoted: boolean = false;
  private readonly separator: string;
  private readonly onRow: (row: string[]) => void;

  constructor(separator: string, onRow: (row: string[]) => void) {
    this.separator = separator;
    this.onRow = onRow;
  }

  push(text: string): void {
    let runStart = 0;
    for (let i = 0; i < text.length; i++) {
      const character = text[i];
      if (!this.isDelimiter(character)) continue;
      if (this.consume(character, text.slice(runStart, i))) runStart = i + 1;
    }
    this.field += text.slice(runStart);
  }

  finish(): void {
    this.endRow();
  }

  private isDelimiter(character: string): boolean {
    if (character === '"') return true;
    return !this.isQuoted && (character === this.separator || character === "\n");
  }

  private consume(delimiter: string, run: string): boolean {
    if (this.isQuoted) {
      this.closeQuote(run);
      return true;
    }
    if (delimiter === '"') return this.openQuote(run);
    this.field += run;
    if (delimiter === "\n") this.endRow();
    else this.endField();
    return true;
  }

  private openQuote(run: string): boolean {
    const isInsideBareField = run !== "" || (!this.wasQuoted && this.field !== "");
    if (isInsideBareField) return false;
    if (this.wasQuoted) this.field += '"';
    this.isQuoted = true;
    return true;
  }

  private closeQuote(run: string): void {
    this.field += run;
    this.isQuoted = false;
    this.wasQuoted = true;
  }

  private endField(): void {
    this.row.push(this.field);
    this.field = "";
    this.wasQuoted = false;
  }

  private endRow(): void {
    if (this.field.endsWith("\r")) this.field = this.field.slice(0, -1);
    const isBlank = this.row.length === 0 && this.field === "" && !this.wasQuoted;
    this.endField();
    if (!isBlank) this.onRow(this.row);
    this.row = [];
  }
}
