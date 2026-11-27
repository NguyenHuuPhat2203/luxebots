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
import { ValueError } from "./compat.ts";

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

export function parseToml(source: string): Record<string, unknown> {
  // Python reads the file as text, where a line ends in "\n" however the file spelled it.
  const s = source.replace(/^\uFEFF/, "").replaceAll("\r\n", "\n");
  let i = 0;
  const root: Table = {};
  const closed = new WeakSet<object>(); // inline tables and arrays: never extended
  const declared = new WeakSet<Table>(); // tables a [header] named
  const dotted = new WeakSet<Table>(); // tables a dotted key made
  const tables = new WeakSet<object>(); // arrays of tables

  function fail(message: string, at = i): never {
    const before = s.slice(0, at);
    const line = before.split("\n").length;
    const column = at - before.lastIndexOf("\n");
    throw new ValueError(`${message} (at line ${line}, column ${column})`);
  }

  const blank = () => {
    while (s[i] === " " || s[i] === "\t") i++;
  };
  const comment = () => {
    if (s[i] === "#") while (i < s.length && s[i] !== "\n") i++;
  };
  /** Blanks, comments and newlines: between the items of an array, between statements. */
  const space = () => {
    for (;;) {
      blank();
      comment();
      if (s[i] !== "\n") return;
      i++;
    }
  };

  function escaped(): string {
    const c = s[i++];
    if (c in ESCAPES) return ESCAPES[c];
    if (c === "u" || c === "U") {
      const n = c === "u" ? 4 : 8;
      const hex = s.slice(i, i + n);
      const code = Number.parseInt(hex, 16);
      if (!new RegExp(`^[0-9a-fA-F]{${n}}$`).test(hex) || code > 0x10ffff) {
        fail("Invalid hex value", i - 2);
      }
      if (code >= 0xd800 && code <= 0xdfff)
        fail("Escaped character is not a Unicode scalar value", i - 2);
      i += n;
      return String.fromCodePoint(code);
    }
    return fail("Unescaped '\\' in a string", i - 2);
  }

  function string(): string {
    const q = s[i];
    const multi = s.startsWith(q.repeat(3), i);
    const start = i;
    i += multi ? 3 : 1;
    if (multi && s[i] === "\n") i++;
    let out = "";
    for (;;) {
      if (i >= s.length) fail("Unterminated string", start);
      const c = s[i];
      if (c === q) {
        if (!multi) {
          i++;
          return out;
        }
        let n = 0;
        while (s[i + n] === q) n++;
        if (n >= 3) {
          if (n > 5) fail("Unterminated string", start);
          i += n;
          return out + q.repeat(n - 3);
        }
        out += q.repeat(n);
        i += n;
        continue;
      }
      if (c === "\n" && !multi) fail("Unterminated string", start);
      if ((c < " " && c !== "\t" && !(c === "\n" && multi)) || c === "\x7f") {
        fail("Illegal character in a string");
      }
      if (c === "\\" && q === '"') {
        i++;
        if (multi && /^[ \t]*\n/.test(s.slice(i))) {
          while (/[ \t\n]/.test(s[i] ?? "")) i++;
        } else {
          out += escaped();
        }
        continue;
      }
      out += c;
      i++;
    }
  }

  /** `a.b."c d"`: the parts of a key, up to (not including) `=` or `]`. */
  function key(): string[] {
    const parts: string[] = [];
    for (;;) {
      blank();
      if (s[i] === '"' || s[i] === "'") {
        if (s.startsWith(s[i].repeat(3), i)) fail("Invalid key");
        parts.push(string());
      } else {
        const start = i;
        while (BARE.test(s[i] ?? "")) i++;
        if (i === start) fail("Invalid key");
        parts.push(s.slice(start, i));
      }
      blank();
      if (s[i] !== ".") return parts;
      i++;
    }
  }

  function number(): number {
    const start = i;
    while (i < s.length && !" \t\n,]}#".includes(s[i])) i++;
    const t = s.slice(start, i);
    if (/^[+-]?inf$/.test(t)) return t.startsWith("-") ? -Infinity : Infinity;
    if (/^[+-]?nan$/.test(t)) return Number.NaN;
    const plain = t.replaceAll("_", "");
    if (INT.test(t)) return Number(plain);
    if (RADIX.test(t)) return Number(plain);
    if (FLOAT.test(t)) return Number(plain);
    return fail(`Invalid value ${JSON.stringify(t)}`, start);
  }

  function value(): unknown {
    const c = s[i];
    if (c === '"' || c === "'") return string();
    if (c === "[") return array();
    if (c === "{") return inline();
    if (s.startsWith("true", i) && !BARE.test(s[i + 4] ?? "")) {
      i += 4;
      return true;
    }
    if (s.startsWith("false", i) && !BARE.test(s[i + 5] ?? "")) {
      i += 5;
      return false;
    }
    if (c === undefined || c === "\n") return fail("Expected a value");
    return number();
  }

  function array(): unknown[] {
    i++;
    const out: unknown[] = [];
    closed.add(out);
    for (;;) {
      space();
      if (i >= s.length) fail("Unterminated array");
      if (s[i] === "]") {
        i++;
        return out;
      }
      out.push(value());
      space();
      if (s[i] === ",") i++;
      else if (s[i] !== "]") fail("Expected ',' or ']' in an array");
    }
  }

  /** The table at `parts` below `at` (made when missing), for a dotted key or a header. */
  function descend(at: Table, parts: string[], made: WeakSet<Table> | null): Table {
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
      if (Array.isArray(next) && tables.has(next)) next = next[next.length - 1];
      if (typeof next !== "object" || next === null || Array.isArray(next) || closed.has(next)) {
        fail(`Cannot declare ${JSON.stringify(parts.join("."))}: a value is there already`);
      }
      t = next as Table;
    }
    return t;
  }

  /** `key = value` into `into`; the key may be dotted. */
  function pair(into: Table): void {
    const at = i;
    const parts = key();
    if (s[i] !== "=") fail("Expected '=' after a key");
    i++;
    blank();
    const t = descend(into, parts.slice(0, -1), dotted);
    const last = parts[parts.length - 1];
    if (has(t, last)) fail("Cannot overwrite a value", at);
    const v = value();
    put(t, last, v);
  }

  function inline(): Table {
    i++;
    const out: Table = {};
    closed.add(out);
    blank();
    if (s[i] === "}") {
      i++;
      return out;
    }
    for (;;) {
      blank();
      pair(out);
      blank();
      if (s[i] === ",") i++;
      else if (s[i] === "}") {
        i++;
        return out;
      } else fail("Expected ',' or '}' in an inline table");
      blank();
      if (s[i] === "}") fail("Trailing comma in an inline table");
    }
  }

  let current = root;
  for (;;) {
    space();
    if (i >= s.length) return root;
    if (s[i] === "[") {
      const at = i;
      const isArray = s[i + 1] === "[";
      i += isArray ? 2 : 1;
      const parts = key();
      const close = isArray ? "]]" : "]";
      if (!s.startsWith(close, i)) fail(`Expected '${close}' to end the header`);
      i += close.length;
      const last = parts[parts.length - 1];
      const parent = descend(root, parts.slice(0, -1), null);
      if (isArray) {
        let list = parent[last];
        if (!has(parent, last)) {
          list = [];
          tables.add(list as object);
          put(parent, last, list);
        } else if (!Array.isArray(list) || !tables.has(list)) {
          fail(`Cannot append to ${JSON.stringify(parts.join("."))}`, at);
        }
        current = {};
        (list as Table[]).push(current);
      } else if (has(parent, last)) {
        const t = parent[last] as Table;
        if (
          typeof t !== "object" ||
          t === null ||
          Array.isArray(t) ||
          closed.has(t) ||
          declared.has(t) ||
          dotted.has(t)
        ) {
          fail(`Cannot declare ${JSON.stringify(parts.join("."))} twice`, at);
        }
        declared.add(t);
        current = t;
      } else {
        current = {};
        declared.add(current);
        put(parent, last, current);
      }
    } else {
      pair(current);
    }
    blank();
    comment();
    if (i < s.length && s[i] !== "\n") fail("Expected a newline or the end after a statement");
  }
}
