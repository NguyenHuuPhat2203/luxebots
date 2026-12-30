/**
 * A small TOML reader (Python has `tomllib`, Node has nothing): tables, arrays of tables,
 * dotted keys, basic and literal strings (also multi-line), integers, floats, booleans, arrays,
 * inline tables and comments: everything `checks.toml` uses. Date and time values are not read.
 * A syntax error is a ValueError that says where (`... (at line 3, column 5)`), as
 * `tomllib.TOMLDecodeError` does.
 *
 * ponytail: an integer-valued float (`10.0`) reads as the number 10, so it cannot be told from
 * an integer; add a float marker when a caller needs the difference.
 */
import { InvalidValueError } from "./compat.ts";

type Table = Record<string, unknown>;

const BARE = /[A-Za-z0-9_-]/;
const INT = /^[+-]?(0|[1-9](_?[0-9])*)$/;
const RADIX = /^0(?:x[0-9a-fA-F](_?[0-9a-fA-F])*|o[0-7](_?[0-7])*|b[01](_?[01])*)$/;
const FLOAT = /^[+-]?(0|[1-9](_?[0-9])*)(\.[0-9](_?[0-9])*)?([eE][+-]?[0-9](_?[0-9])*)?$/;
const ESCAPES: Record<string, string> = {
  b: "\b",
  t: "\t",
  n: "\n",
  f: "\f",
  r: "\r",
  '"': '"',
  "\\": "\\",
};

/** A property set by `defineProperty`: a key named `__proto__` is data, not the prototype. */
function put(t: Table, key: string, value: unknown): void {
  Object.defineProperty(t, key, { value, writable: true, enumerable: true, configurable: true });
}

function has(t: Table, key: string): boolean {
  return Object.hasOwn(t, key);
}

/** One read of one document: the cursor, and what the TOML rules say may not be extended or declared twice. */
class Parser {
  private i = 0;
  private readonly s: string;
  private readonly root: Table = {};
  private current: Table = this.root;
  private readonly closed = new WeakSet<object>(); // inline tables and arrays: never extended
  private readonly declared = new WeakSet<Table>(); // tables a [header] named
  private readonly dotted = new WeakSet<Table>(); // tables a dotted key made
  private readonly tables = new WeakSet<object>(); // arrays of tables

  constructor(source: string) {
    // Python reads the file as text, where a line ends in "\n" however the file spelled it.
    this.s = source.replace(/^\uFEFF/, "").replaceAll("\r\n", "\n");
  }

  private fail(message: string, at = this.i): never {
    const before = this.s.slice(0, at);
    const line = before.split("\n").length;
    const column = at - before.lastIndexOf("\n");
    throw new InvalidValueError(`${message} (at line ${line}, column ${column})`);
  }

  private blank(): void {
    while (this.s[this.i] === " " || this.s[this.i] === "\t") this.i++;
  }

  private comment(): void {
    if (this.s[this.i] === "#") while (this.i < this.s.length && this.s[this.i] !== "\n") this.i++;
  }
  /** Blanks, comments and newlines: between the items of an array, between statements. */
  private space(): void {
    for (;;) {
      this.blank();
      this.comment();
      if (this.s[this.i] !== "\n") return;
      this.i++;
    }
  }

  private escaped(): string {
    const c = this.s[this.i++];
    if (c in ESCAPES) return ESCAPES[c];
    if (c === "u" || c === "U") {
      const n = c === "u" ? 4 : 8;
      const hex = this.s.slice(this.i, this.i + n);
      const code = Number.parseInt(hex, 16);
      if (!new RegExp(`^[0-9a-fA-F]{${n}}$`).test(hex) || code > 0x10ffff) {
        this.fail("Invalid hex value", this.i - 2);
      }
      if (code >= 0xd800 && code <= 0xdfff)
        this.fail("Escaped character is not a Unicode scalar value", this.i - 2);
      this.i += n;
      return String.fromCodePoint(code);
    }
    return this.fail("Unescaped '\\' in a string", this.i - 2);
  }

  private string(): string {
    const q = this.s[this.i];
    const multi = this.s.startsWith(q.repeat(3), this.i);
    const start = this.i;
    this.i += multi ? 3 : 1;
    if (multi && this.s[this.i] === "\n") this.i++;
    let out = "";
    for (;;) {
      if (this.i >= this.s.length) this.fail("Unterminated string", start);
      const c = this.s[this.i];
      if (c === q) {
        if (!multi) {
          this.i++;
          return out;
        }
        let n = 0;
        while (this.s[this.i + n] === q) n++;
        if (n >= 3) {
          if (n > 5) this.fail("Unterminated string", start);
          this.i += n;
          return out + q.repeat(n - 3);
        }
        out += q.repeat(n);
        this.i += n;
        continue;
      }
      if (c === "\n" && !multi) this.fail("Unterminated string", start);
      if ((c < " " && c !== "\t" && !(c === "\n" && multi)) || c === "\x7f") {
        this.fail("Illegal character in a string");
      }
      if (c === "\\" && q === '"') {
        this.i++;
        if (multi && /^[ \t]*\n/.test(this.s.slice(this.i))) {
          while (/[ \t\n]/.test(this.s[this.i] ?? "")) this.i++;
        } else {
          out += this.escaped();
        }
        continue;
      }
      out += c;
      this.i++;
    }
  }

  /** `a.b."c d"`: the parts of a key, up to (not including) `=` or `]`. */
  private key(): string[] {
    const parts: string[] = [];
    for (;;) {
      this.blank();
      if (this.s[this.i] === '"' || this.s[this.i] === "'") {
        if (this.s.startsWith(this.s[this.i].repeat(3), this.i)) this.fail("Invalid key");
        parts.push(this.string());
      } else {
        const start = this.i;
        while (BARE.test(this.s[this.i] ?? "")) this.i++;
        if (this.i === start) this.fail("Invalid key");
        parts.push(this.s.slice(start, this.i));
      }
      this.blank();
      if (this.s[this.i] !== ".") return parts;
      this.i++;
    }
  }

  private number(): number {
    const start = this.i;
    while (this.i < this.s.length && !" \t\n,]}#".includes(this.s[this.i])) this.i++;
    const t = this.s.slice(start, this.i);
    if (/^[+-]?inf$/.test(t)) return t.startsWith("-") ? -Infinity : Infinity;
    if (/^[+-]?nan$/.test(t)) return Number.NaN;
    const plain = t.replaceAll("_", "");
    if (INT.test(t)) return Number(plain);
    if (RADIX.test(t)) return Number(plain);
    if (FLOAT.test(t)) return Number(plain);
    return this.fail(`Invalid value ${JSON.stringify(t)}`, start);
  }

  private value(): unknown {
    const c = this.s[this.i];
    if (c === '"' || c === "'") return this.string();
    if (c === "[") return this.array();
    if (c === "{") return this.inline();
    if (this.s.startsWith("true", this.i) && !BARE.test(this.s[this.i + 4] ?? "")) {
      this.i += 4;
      return true;
    }
    if (this.s.startsWith("false", this.i) && !BARE.test(this.s[this.i + 5] ?? "")) {
      this.i += 5;
      return false;
    }
    if (c === undefined || c === "\n") return this.fail("Expected a value");
    return this.number();
  }

  private array(): unknown[] {
    this.i++;
    const out: unknown[] = [];
    this.closed.add(out);
    for (;;) {
      this.space();
      if (this.i >= this.s.length) this.fail("Unterminated array");
      if (this.s[this.i] === "]") {
        this.i++;
        return out;
      }
      out.push(this.value());
      this.space();
      if (this.s[this.i] === ",") this.i++;
      else if (this.s[this.i] !== "]") this.fail("Expected ',' or ']' in an array");
    }
  }

  /** The table at `parts` below `at` (made when missing), for a dotted key or a header. */
  private descend(at: Table, parts: string[], made: WeakSet<Table> | null): Table {
    let t = at;
    for (const p of parts) {
      if (!has(t, p)) {
        const next: Table = {};
        if (made) made.add(next);
        put(t, p, next);
        t = next;
        continue;
      }
      let next = t[p];
      if (Array.isArray(next) && this.tables.has(next)) next = next[next.length - 1];
      if (
        typeof next !== "object" ||
        next === null ||
        Array.isArray(next) ||
        this.closed.has(next)
      ) {
        this.fail(`Cannot declare ${JSON.stringify(parts.join("."))}: a value is there already`);
      }
      t = next as Table;
    }
    return t;
  }

  /** `key = value` into `into`; the key may be dotted. */
  private pair(into: Table): void {
    const at = this.i;
    const parts = this.key();
    if (this.s[this.i] !== "=") this.fail("Expected '=' after a key");
    this.i++;
    this.blank();
    const t = this.descend(into, parts.slice(0, -1), this.dotted);
    const last = parts[parts.length - 1];
    if (has(t, last)) this.fail("Cannot overwrite a value", at);
    const v = this.value();
    put(t, last, v);
  }

  private inline(): Table {
    this.i++;
    const out: Table = {};
    this.closed.add(out);
    this.blank();
    if (this.s[this.i] === "}") {
      this.i++;
      return out;
    }
    for (;;) {
      this.blank();
      this.pair(out);
      this.blank();
      if (this.s[this.i] === ",") this.i++;
      else if (this.s[this.i] === "}") {
        this.i++;
        return out;
      } else this.fail("Expected ',' or '}' in an inline table");
      this.blank();
      if (this.s[this.i] === "}") this.fail("Trailing comma in an inline table");
    }
  }

  /** The whole document: statements, each a `[header]` or a `key = value`, one to a line. */
  document(): Table {
    for (;;) {
      this.space();
      if (this.i >= this.s.length) return this.root;
      if (this.s[this.i] === "[") this.current = this.header();
      else this.pair(this.current);
      this.blank();
      this.comment();
      if (this.i < this.s.length && this.s[this.i] !== "\n") {
        this.fail("Expected a newline or the end after a statement");
      }
    }
  }

  /** `[a.b]` or `[[a.b]]`: the table the statements after it fill. */
  private header(): Table {
    const at = this.i;
    const isArray = this.s[this.i + 1] === "[";
    this.i += isArray ? 2 : 1;
    const parts = this.key();
    const close = isArray ? "]]" : "]";
    if (!this.s.startsWith(close, this.i)) this.fail(`Expected '${close}' to end the header`);
    this.i += close.length;
    const last = parts[parts.length - 1];
    const parent = this.descend(this.root, parts.slice(0, -1), null);
    return isArray
      ? this.nextOfList(parent, last, parts, at)
      : this.declareTable(parent, last, parts, at);
  }

  /** `[[name]]`: a new table at the end of the array of tables `name` (made when missing). */
  private nextOfList(parent: Table, last: string, parts: string[], at: number): Table {
    let list = parent[last];
    if (!has(parent, last)) {
      list = [];
      this.tables.add(list as object);
      put(parent, last, list);
    } else if (!Array.isArray(list) || !this.tables.has(list)) {
      this.fail(`Cannot append to ${JSON.stringify(parts.join("."))}`, at);
    }
    const table: Table = {};
    (list as Table[]).push(table);
    return table;
  }

  /** `[name]`: the table `name`, once (one a dotted key or an earlier header made is refused). */
  private declareTable(parent: Table, last: string, parts: string[], at: number): Table {
    if (!has(parent, last)) {
      const table: Table = {};
      this.declared.add(table);
      put(parent, last, table);
      return table;
    }
    const t = parent[last] as Table;
    if (
      typeof t !== "object" ||
      t === null ||
      Array.isArray(t) ||
      this.closed.has(t) ||
      this.declared.has(t) ||
      this.dotted.has(t)
    ) {
      this.fail(`Cannot declare ${JSON.stringify(parts.join("."))} twice`, at);
    }
    this.declared.add(t);
    return t;
  }
}

export function parseToml(source: string): Record<string, unknown> {
  return new Parser(source).document();
}
