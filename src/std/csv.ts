/** A reader of delimited text (CSV, TSV) that is handed its text piece by piece, so a large file is never held whole. */

const SEPARATORS = [",", ";", "\t", "|"];

/** What stands between the fields of `text`: the candidate its first line holds most of, outside quotes; none: a comma. */
export function separatorOf(text: string): string {
  const seen = new Map(SEPARATORS.map((s) => [s, 0]));
  let quoted = false;
  for (const c of text) {
    if (c === '"') quoted = !quoted;
    else if (quoted) continue;
    else if (c === "\n") break;
    else if (seen.has(c)) seen.set(c, (seen.get(c) ?? 0) + 1);
  }
  return [...seen].reduce((best, s) => (s[1] > best[1] ? s : best))[0];
}

/**
 * Rows as RFC 4180 writes them: a quoted field may hold the separator, a line's end and `""` for a quote. A line with
 * nothing on it is no row. `onRow` is called for each row, in order.
 */
export class CsvReader {
  private row: string[] = [];
  private field = "";
  private quoted = false;
  /** the field was quoted: a quote right after its closing one is a quote of its text, and it is not empty */
  private closed = false;
  private readonly separator: string;
  private readonly onRow: (row: string[]) => void;

  constructor(separator: string, onRow: (row: string[]) => void) {
    this.separator = separator;
    this.onRow = onRow;
  }

  push(text: string): void {
    let from = 0; // where the run of plain characters began
    for (let i = 0; i < text.length; i++) {
      const c = text[i];
      if (this.quoted) {
        if (c !== '"') continue;
        this.field += text.slice(from, i);
        from = i + 1;
        this.quoted = false;
        this.closed = true;
      } else if (c === '"') {
        const run = text.slice(from, i);
        if (this.field === "" && run === "" && !this.closed) this.quoted = true;
        else if (this.closed && run === "") {
          this.field += '"';
          this.quoted = true;
        } else continue; // a quote inside a field that has none around it is a character of it
        from = i + 1;
      } else if (c === this.separator || c === "\n") {
        this.field += text.slice(from, i);
        from = i + 1;
        if (c === "\n") this.line();
        else this.end();
      }
    }
    this.field += text.slice(from);
  }

  /** The text is over: its last line may have no end. */
  finish(): void {
    this.line();
  }

  private end(): void {
    this.row.push(this.field);
    this.field = "";
    this.closed = false;
  }

  private line(): void {
    if (this.field.endsWith("\r")) this.field = this.field.slice(0, -1);
    const blank = this.row.length === 0 && this.field === "" && !this.closed;
    this.end();
    if (!blank) this.onRow(this.row);
    this.row = [];
  }
}
