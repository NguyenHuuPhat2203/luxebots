import { InvalidValueError } from "./errors.ts";

type Table = Record<string, unknown>;

interface Declaration {
  readonly parent: Table;
  readonly name: string;
  readonly parts: readonly string[];
  readonly headerStart: number;
}

const BARE_KEY_CHARACTER: RegExp = /[A-Za-z0-9_-]/;
const INTEGER: RegExp = /^[+-]?(0|[1-9](_?[0-9])*)$/;
const RADIX_INTEGER: RegExp = /^0(?:x[0-9a-fA-F](_?[0-9a-fA-F])*|o[0-7](_?[0-7])*|b[01](_?[01])*)$/;
const FLOAT: RegExp = /^[+-]?(0|[1-9](_?[0-9])*)(\.[0-9](_?[0-9])*)?([eE][+-]?[0-9](_?[0-9])*)?$/;
const LINE_CONTINUATION: RegExp = /[ \t]*\n/y;
const VALUE_TERMINATORS: string = " \t\n,]}#";
const HIGHEST_CODE_POINT: number = 0x10ffff;
const ESCAPES: ReadonlyMap<string, string> = new Map([
  ["b", "\b"],
  ["t", "\t"],
  ["n", "\n"],
  ["f", "\f"],
  ["r", "\r"],
  ['"', '"'],
  ["\\", "\\"],
]);
const UNICODE_ESCAPE_DIGITS: ReadonlyMap<string, number> = new Map([
  ["u", 4],
  ["U", 8],
]);
const BOOLEANS: readonly boolean[] = [true, false];

function defineKey(table: Table, key: string, value: unknown): void {
  Object.defineProperty(table, key, {
    value,
    writable: true,
    enumerable: true,
    configurable: true,
  });
}

function isTable(value: unknown): value is Table {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isControlCharacter(character: string): boolean {
  return (character < " " && character !== "\t") || character === "\x7f";
}

class Parser {
  private cursor: number = 0;
  private readonly source: string;
  private readonly root: Table = {};
  private current: Table = this.root;
  private readonly neverExtended: WeakSet<object> = new WeakSet<object>();
  private readonly declaredByHeader: WeakSet<Table> = new WeakSet<Table>();
  private readonly madeByDottedKey: WeakSet<Table> = new WeakSet<Table>();
  private readonly arraysOfTables: Set<unknown> = new Set<unknown>();

  constructor(source: string) {
    this.source = source.replace(/^\uFEFF/, "").replaceAll("\r\n", "\n");
  }

  document(): Table {
    for (;;) {
      this.skipSpaceAndComments();
      if (this.cursor >= this.source.length) return this.root;
      this.statement();
      this.skipBlanks();
      this.skipComment();
      if (this.cursor < this.source.length && this.source[this.cursor] !== "\n") {
        this.fail("Expected a newline or the end after a statement");
      }
    }
  }

  private statement(): void {
    if (this.source[this.cursor] === "[") this.current = this.header();
    else this.pair(this.current);
  }

  private fail(message: string, position: number = this.cursor): never {
    const before = this.source.slice(0, position);
    const line = before.split("\n").length;
    const column = position - before.lastIndexOf("\n");
    throw new InvalidValueError(`${message} (at line ${line}, column ${column})`);
  }

  private skipBlanks(): void {
    while (this.source[this.cursor] === " " || this.source[this.cursor] === "\t") this.cursor++;
  }

  private skipComment(): void {
    if (this.source[this.cursor] !== "#") return;
    while (this.cursor < this.source.length && this.source[this.cursor] !== "\n") this.cursor++;
  }

  private skipSpaceAndComments(): void {
    for (;;) {
      this.skipBlanks();
      this.skipComment();
      if (this.source[this.cursor] !== "\n") return;
      this.cursor++;
    }
  }

  private unicodeEscape(digits: number): string {
    const start = this.cursor - 2;
    const hex = this.source.slice(this.cursor, this.cursor + digits);
    const code = Number.parseInt(hex, 16);
    const isHex = hex.length === digits && /^[0-9a-fA-F]+$/.test(hex);
    if (!isHex || code > HIGHEST_CODE_POINT) this.fail("Invalid hex value", start);
    if (code >= 0xd800 && code <= 0xdfff) {
      this.fail("Escaped character is not a Unicode scalar value", start);
    }
    this.cursor += digits;
    return String.fromCodePoint(code);
  }

  private escaped(): string {
    const character = this.source[this.cursor++];
    const simple = ESCAPES.get(character);
    if (simple !== undefined) return simple;
    const digits = UNICODE_ESCAPE_DIGITS.get(character);
    if (digits !== undefined) return this.unicodeEscape(digits);
    return this.fail("Unescaped '\\' in a string", this.cursor - 2);
  }

  private backslash(isMultiline: boolean): string {
    this.cursor++;
    LINE_CONTINUATION.lastIndex = this.cursor;
    if (!isMultiline || !LINE_CONTINUATION.test(this.source)) return this.escaped();
    while (/[ \t\n]/.test(this.source[this.cursor] ?? "")) this.cursor++;
    return "";
  }

  private quoteRun(quote: string, start: number): { text: string; isClosing: boolean } {
    let count = 0;
    while (this.source[this.cursor + count] === quote) count++;
    if (count > 5) this.fail("Unterminated string", start);
    this.cursor += count;
    const isClosing = count >= 3;
    return { text: quote.repeat(isClosing ? count - 3 : count), isClosing };
  }

  private requireAllowedInString(character: string, isMultiline: boolean, start: number): void {
    if (character === "\n") {
      if (!isMultiline) this.fail("Unterminated string", start);
    } else if (isControlCharacter(character)) {
      this.fail("Illegal character in a string");
    }
  }

  private stringPiece(quote: string, isMultiline: boolean, start: number): string {
    const character = this.source[this.cursor];
    this.requireAllowedInString(character, isMultiline, start);
    if (character === "\\" && quote === '"') return this.backslash(isMultiline);
    this.cursor++;
    return character;
  }

  private string(): string {
    const quote = this.source[this.cursor];
    const isMultiline = this.source.startsWith(quote.repeat(3), this.cursor);
    const start = this.cursor;
    this.cursor += isMultiline ? 3 : 1;
    if (isMultiline && this.source[this.cursor] === "\n") this.cursor++;
    let text = "";
    for (;;) {
      if (this.cursor >= this.source.length) this.fail("Unterminated string", start);
      if (this.source[this.cursor] !== quote) {
        text += this.stringPiece(quote, isMultiline, start);
      } else if (isMultiline) {
        const run = this.quoteRun(quote, start);
        text += run.text;
        if (run.isClosing) return text;
      } else {
        this.cursor++;
        return text;
      }
    }
  }

  private keyPart(): string {
    const first = this.source[this.cursor];
    if (first === '"' || first === "'") {
      if (this.source.startsWith(first.repeat(3), this.cursor)) this.fail("Invalid key");
      return this.string();
    }
    const start = this.cursor;
    while (BARE_KEY_CHARACTER.test(this.source[this.cursor] ?? "")) this.cursor++;
    if (this.cursor === start) this.fail("Invalid key");
    return this.source.slice(start, this.cursor);
  }

  private key(): string[] {
    const parts: string[] = [];
    for (;;) {
      this.skipBlanks();
      parts.push(this.keyPart());
      this.skipBlanks();
      if (this.source[this.cursor] !== ".") return parts;
      this.cursor++;
    }
  }

  private number(): number {
    const start = this.cursor;
    while (
      this.cursor < this.source.length &&
      !VALUE_TERMINATORS.includes(this.source[this.cursor])
    ) {
      this.cursor++;
    }
    const token = this.source.slice(start, this.cursor);
    if (/^[+-]?inf$/.test(token)) return token.startsWith("-") ? -Infinity : Infinity;
    if (/^[+-]?nan$/.test(token)) return Number.NaN;
    if (INTEGER.test(token) || RADIX_INTEGER.test(token) || FLOAT.test(token)) {
      return Number(token.replaceAll("_", ""));
    }
    return this.fail(`Invalid value ${JSON.stringify(token)}`, start);
  }

  private isWordAt(word: string): boolean {
    return (
      this.source.startsWith(word, this.cursor) &&
      !BARE_KEY_CHARACTER.test(this.source[this.cursor + word.length] ?? "")
    );
  }

  private scalar(): boolean | number {
    const literal = BOOLEANS.find((candidate) => this.isWordAt(String(candidate)));
    if (literal !== undefined) {
      this.cursor += String(literal).length;
      return literal;
    }
    const character = this.source[this.cursor];
    if (character === undefined || character === "\n") return this.fail("Expected a value");
    return this.number();
  }

  private value(): unknown {
    const character = this.source[this.cursor];
    if (character === '"' || character === "'") return this.string();
    if (character === "[") return this.array();
    if (character === "{") return this.inlineTable();
    return this.scalar();
  }

  private array(): unknown[] {
    this.cursor++;
    const items: unknown[] = [];
    this.neverExtended.add(items);
    for (;;) {
      this.skipSpaceAndComments();
      if (this.cursor >= this.source.length) this.fail("Unterminated array");
      if (this.source[this.cursor] === "]") {
        this.cursor++;
        return items;
      }
      items.push(this.value());
      this.skipSpaceAndComments();
      if (this.source[this.cursor] === ",") this.cursor++;
      else if (this.source[this.cursor] !== "]") this.fail("Expected ',' or ']' in an array");
    }
  }

  private childTable(
    table: Table,
    name: string,
    parts: readonly string[],
    made: WeakSet<Table> | null,
  ): Table {
    if (!Object.hasOwn(table, name)) {
      const next: Table = {};
      made?.add(next);
      defineKey(table, name, next);
      return next;
    }
    let next = table[name];
    if (Array.isArray(next) && this.arraysOfTables.has(next)) next = next.at(-1);
    if (!isTable(next) || this.neverExtended.has(next)) {
      this.fail(`Cannot declare ${JSON.stringify(parts.join("."))}: a value is there already`);
    }
    return next;
  }

  private descend(from: Table, parts: readonly string[], made: WeakSet<Table> | null): Table {
    let table = from;
    for (const name of parts) table = this.childTable(table, name, parts, made);
    return table;
  }

  private pair(into: Table): void {
    const start = this.cursor;
    const parts = this.key();
    if (this.source[this.cursor] !== "=") this.fail("Expected '=' after a key");
    this.cursor++;
    this.skipBlanks();
    const table = this.descend(into, parts.slice(0, -1), this.madeByDottedKey);
    const name = parts[parts.length - 1];
    if (Object.hasOwn(table, name)) this.fail("Cannot overwrite a value", start);
    defineKey(table, name, this.value());
  }

  private inlineTable(): Table {
    this.cursor++;
    const table: Table = {};
    this.neverExtended.add(table);
    this.skipBlanks();
    if (this.source[this.cursor] === "}") {
      this.cursor++;
      return table;
    }
    do {
      this.skipBlanks();
      this.pair(table);
    } while (this.hasNextInlinePair());
    return table;
  }

  private hasNextInlinePair(): boolean {
    this.skipBlanks();
    const separator = this.source[this.cursor];
    if (separator !== "," && separator !== "}") {
      this.fail("Expected ',' or '}' in an inline table");
    }
    this.cursor++;
    if (separator === "}") return false;
    this.skipBlanks();
    if (this.source[this.cursor] === "}") this.fail("Trailing comma in an inline table");
    return true;
  }

  private header(): Table {
    const headerStart = this.cursor;
    const isArray = this.source[this.cursor + 1] === "[";
    this.cursor += isArray ? 2 : 1;
    const parts = this.key();
    const close = isArray ? "]]" : "]";
    if (!this.source.startsWith(close, this.cursor)) {
      this.fail(`Expected '${close}' to end the header`);
    }
    this.cursor += close.length;
    const declaration: Declaration = {
      parent: this.descend(this.root, parts.slice(0, -1), null),
      name: parts[parts.length - 1],
      parts,
      headerStart,
    };
    return isArray ? this.appendTable(declaration) : this.declareTable(declaration);
  }

  private arrayOfTables({ parent, name, parts, headerStart }: Declaration): unknown[] {
    if (!Object.hasOwn(parent, name)) {
      const list: unknown[] = [];
      this.arraysOfTables.add(list);
      defineKey(parent, name, list);
      return list;
    }
    const list = parent[name];
    if (!Array.isArray(list) || !this.arraysOfTables.has(list)) {
      this.fail(`Cannot append to ${JSON.stringify(parts.join("."))}`, headerStart);
    }
    return list;
  }

  private appendTable(declaration: Declaration): Table {
    const table: Table = {};
    this.arrayOfTables(declaration).push(table);
    return table;
  }

  private declareTable({ parent, name, parts, headerStart }: Declaration): Table {
    if (!Object.hasOwn(parent, name)) {
      const table: Table = {};
      this.declaredByHeader.add(table);
      defineKey(parent, name, table);
      return table;
    }
    const existing = parent[name];
    if (!isTable(existing) || this.isClosedToHeaders(existing)) {
      this.fail(`Cannot declare ${JSON.stringify(parts.join("."))} twice`, headerStart);
    }
    this.declaredByHeader.add(existing);
    return existing;
  }

  private isClosedToHeaders(table: Table): boolean {
    return (
      this.neverExtended.has(table) ||
      this.declaredByHeader.has(table) ||
      this.madeByDottedKey.has(table)
    );
  }
}

export function parseToml(source: string): Record<string, unknown> {
  return new Parser(source).document();
}
