/**
 * Small helpers the other modules share, in four groups: Python-shaped errors and formats
 * (`ValueError`, `OSError`, `pyRepr`, `pyInt`, `pyG`, `fixed`, `pyDumps`, `splitLines`,
 * `byCodePoint`), dates (`isoDate`, `isoSeconds`, `unixNow`...), files and PATH lookups (`isFile`, `which`,
 * `resolveReal`, `relativeTo`, `readJson`, `writeJson`, `readText`, `sha256Hex`, `comparePaths`), and chat
 * text (`pieces`, `reason`). Nothing here does I/O at import time.
 */
import { createHash, randomBytes } from "node:crypto";
import {
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  statSync,
  writeFileSync,
} from "node:fs";
import path from "node:path";

export class InvalidValueError extends Error {
  override name = "ValueError";
}

export class MissingKeyError extends Error {
  override name = "KeyError";
}

/** Python's `OSError`: why a file, a process or the network failed. */
export class OperatingSystemError extends Error {
  override name = "OSError";
}

/** True for `OSError` and for Node system errors (ENOENT, EACCES, ECONNREFUSED...): those carry a numeric `errno`. Not `ABORT_ERR` or other `ERR_*`. */
export function isOSError(e: unknown): boolean {
  return (
    e instanceof OperatingSystemError ||
    (e instanceof Error && "errno" in e && typeof e.errno === "number")
  );
}

/** A JSON object whose fields are read after a check. */
export type Json = Record<string, unknown>;

/** The message of an error, or the text of whatever else was thrown. */
export function errorText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

// splitlines() breaks on these control characters too
// biome-ignore lint/suspicious/noControlCharactersInRegex: the characters are the point
const LINE_END = /\r\n|[\n\r\v\f\x1c\x1d\x1e\x85\u2028\u2029]/;

/** Python's `str.splitlines()`. */
export function splitLines(text: string): string[] {
  const lines = text.split(LINE_END);
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

/** Python's `repr` of a str. */
export function pyRepr(s: string): string {
  const quote = s.includes("'") && !s.includes('"') ? '"' : "'";
  const body = s
    .replaceAll("\\", "\\\\")
    .replaceAll("\n", "\\n")
    .replaceAll("\r", "\\r")
    .replaceAll("\t", "\\t");
  return quote + (quote === "'" ? body.replaceAll("'", "\\'") : body) + quote;
}

/** Python's `repr` of what JSON can hold: None, True/False, str, list, dict. */
export function pyReprJson(v: unknown): string {
  if (v === null || v === undefined) return "None";
  if (typeof v === "boolean") return v ? "True" : "False";
  if (typeof v === "string") return pyRepr(v);
  if (Array.isArray(v)) return `[${v.map(pyReprJson).join(", ")}]`;
  if (typeof v === "object") {
    return `{${Object.entries(v)
      .map(([k, x]) => `${pyRepr(k)}: ${pyReprJson(x)}`)
      .join(", ")}}`;
  }
  return String(v);
}

/** Python's `str(v)` of what JSON can hold: a string as it is, anything else as its repr. */
export function textOf(v: unknown): string {
  return typeof v === "string" ? v : pyReprJson(v);
}

/** Python's `type(v).__name__` of what JSON can hold. */
export function pyType(v: unknown): string {
  if (v === null || v === undefined) return "NoneType";
  if (Array.isArray(v)) return "list";
  if (typeof v === "object") return "dict";
  if (typeof v === "boolean") return "bool";
  if (typeof v === "number") return Number.isInteger(v) ? "int" : "float";
  return "str";
}

/** Python's `int(v)`: ValueError for a bad string, TypeError for what has no integer meaning. */
export function toInteger(v: unknown): number {
  if (typeof v === "boolean") return v ? 1 : 0;
  if (typeof v === "number") {
    if (!Number.isFinite(v)) throw new InvalidValueError(`cannot convert float ${v} to integer`);
    return Math.trunc(v);
  }
  if (typeof v === "string") {
    if (!/^\s*[+-]?\d+\s*$/.test(v)) {
      throw new InvalidValueError(`invalid literal for int() with base 10: ${pyRepr(v)}`);
    }
    return Number(v);
  }
  throw new TypeError(
    `int() argument must be a string, a real number, or a bytes-like object, not '${pyType(v)}'`,
  );
}

function roundHalfEven(x: number): number {
  const floor = Math.floor(x);
  const diff = x - floor;
  const r = diff < 0.5 ? floor : diff > 0.5 ? floor + 1 : floor % 2 === 0 ? floor : floor + 1;
  return r === 0 && (x < 0 || Object.is(x, -0)) ? -0 : r;
}

/** Python `round(x, ndigits)`: half to even, on the exact binary value of `x`. */
function pyRound(x: number, ndigits = 0): number {
  if (!Number.isFinite(x)) return x;
  if (ndigits <= 0) {
    const m = 10 ** -ndigits;
    return roundHalfEven(x / m) * m;
  }
  if (ndigits > 22 || Math.abs(x) >= 2 ** 52) return x;
  // toFixed rounds an exact tie up; Python rounds it to the even digit.
  const exact = Math.abs(x).toFixed(ndigits + 25);
  const frac = exact.split(".")[1];
  if (frac.slice(ndigits) === `5${"0".repeat(24)}` && Number(frac[ndigits - 1]) % 2 === 0) {
    return Math.sign(x) * Number(exact.slice(0, exact.length - 25));
  }
  return Number(x.toFixed(ndigits));
}

/**
 * `f"{x:.{n}f}"`: `x` with `n` decimals, an exact binary tie going to the even digit, and the
 * sign kept when a negative `x` rounds to zero (`-0.00`). |x| >= 1e21 prints in exponent form
 * (JS), unlike Python.
 */
export function decimals(x: number, n: number): string {
  const s = pyRound(x, n).toFixed(n);
  return (x < 0 || Object.is(x, -0)) && !s.startsWith("-") ? `-${s}` : s;
}

/**
 * Python's `f"{x:g}"`: six significant digits, no trailing zeros, exponent past 1e-4 / 1e6.
 * An exact binary tie goes to the even digit in plain notation (as in Python); in exponent
 * form it rounds up.
 */
export function pyG(x: number): string {
  const [mantissa, exp] = x.toExponential(5).split("e");
  const e = Number(exp);
  if (e < -4 || e >= 6) {
    const m = mantissa.includes(".") ? mantissa.replace(/\.?0+$/, "") : mantissa;
    return `${m}e${e < 0 ? "-" : "+"}${String(Math.abs(e)).padStart(2, "0")}`;
  }
  return String(pyRound(x, 5 - e));
}

/**
 * `json.dumps(obj, ensure_ascii=False, indent=indent)`: Python's separators, Maps as
 * objects in insertion order (a plain object would put numeric-looking keys first).
 * No `indent`: one line, `", "` and `": "` as Python writes it.
 */
export function pyDumps(obj: unknown, indent?: number): string {
  const nl = (depth: number) => (indent === undefined ? "" : `\n${" ".repeat(indent * depth)}`);
  const itemSep = indent === undefined ? ", " : ",";
  const walk = (x: unknown, depth: number): string => {
    if (x === null || typeof x !== "object") return JSON.stringify(x) ?? "null";
    if (Array.isArray(x)) {
      if (x.length === 0) return "[]";
      const items = x.map((v) => `${nl(depth + 1)}${walk(v, depth + 1)}`);
      return `[${items.join(itemSep)}${nl(depth)}]`;
    }
    const entries = x instanceof Map ? [...x] : Object.entries(x);
    const items = entries
      .filter(([, v]) => v !== undefined)
      .map(([k, v]) => `${nl(depth + 1)}${JSON.stringify(String(k))}: ${walk(v, depth + 1)}`);
    return items.length === 0 ? "{}" : `{${items.join(itemSep)}${nl(depth)}}`;
  };
  return walk(obj, 0);
}

/** Python's order of `sorted(strs)`: by code point, which is the order of the UTF-8 bytes (not of the UTF-16 units, nor the locale). */
export function compareCodePoints(a: string, b: string): number {
  return Buffer.compare(Buffer.from(a), Buffer.from(b));
}

const twoDigits = (n: number): string => String(n).padStart(2, "0");

/** `%Y-%m-%d` of a date, in the machine's zone. */
export function isoDate(d: Date): string {
  return `${d.getFullYear()}-${twoDigits(d.getMonth() + 1)}-${twoDigits(d.getDate())}`;
}

/** `%H:%M` of a date, in the machine's zone. */
export function hourMinute(d: Date): string {
  return `${twoDigits(d.getHours())}:${twoDigits(d.getMinutes())}`;
}

/** `%d/%m %H:%M` of a date, in the machine's zone. */
export function dayMonthTime(d: Date): string {
  return `${twoDigits(d.getDate())}/${twoDigits(d.getMonth() + 1)} ${hourMinute(d)}`;
}

/** `datetime.now().isoformat(timespec="seconds")`: local time, `YYYY-MM-DDTHH:MM:SS`, no zone. */
export function isoSeconds(d: Date = new Date()): string {
  return `${isoDate(d)}T${twoDigits(d.getHours())}:${twoDigits(d.getMinutes())}:${twoDigits(d.getSeconds())}`;
}

/** Unix seconds, whole: the `at` of a message that carries one. */
export function unixNow(): number {
  return Math.trunc(Date.now() / 1000);
}

export function isFile(p: string): boolean {
  try {
    return statSync(p).isFile();
  } catch {
    return false;
  }
}

export function isDir(p: string): boolean {
  try {
    return statSync(p).isDirectory();
  } catch {
    return false;
  }
}

/**
 * `shutil.which`: the file `cmd` names on PATH (with PATHEXT on Windows), or null. Unlike it, the
 * current folder is not looked in first on Windows: that may be a repo nobody trusts yet, and
 * its `git.exe` or `claude.exe` is not ours to run.
 */
export function which(cmd: string): string | null {
  const win = process.platform === "win32";
  const exts = win
    ? (process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD").split(";").filter((e) => e !== "")
    : [""];
  // A name that already ends in an extension is tried as it is; otherwise each extension is added.
  const names =
    win && exts.some((e) => cmd.toLowerCase().endsWith(e.toLowerCase()))
      ? [cmd]
      : exts.map((e) => cmd + e);
  if (path.dirname(cmd) !== ".") return names.find(isFile) ?? null;
  const dirs = (process.env.PATH ?? "").split(path.delimiter).filter((d) => d !== "");
  for (const dir of dirs) {
    for (const name of names) {
      const full = path.join(dir, name);
      if (isFile(full)) return full;
    }
  }
  return null;
}

/** `Path.resolve()`: symlinks and junctions followed; a part that does not exist yet is kept as written. */
export function resolveReal(p: string): string {
  const full = path.resolve(p);
  const rest: string[] = [];
  let dir = full;
  for (;;) {
    try {
      return path.join(realpathSync.native(dir), ...rest);
    } catch {
      const parent = path.dirname(dir);
      if (parent === dir) return full;
      rest.unshift(path.basename(dir));
      dir = parent;
    }
  }
}

/** `child.relative_to(root)` as a posix string, or null when it is not inside `root`. */
export function relativeTo(root: string, child: string): string | null {
  const rel = path.relative(root, child);
  if (rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
  return rel.split(path.sep).join("/") || ".";
}

/** The JSON in `file`, or `fallback` when there is no such file. A broken file is a `ValueError` naming it. */
export function readJson<T>(file: string, fallback: T): T {
  let text: string;
  try {
    text = readFileSync(file, "utf-8");
  } catch (e) {
    if ((e as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    throw e;
  }
  try {
    return JSON.parse(text) as T;
  } catch (e) {
    throw new InvalidValueError(`${file}: ${errorText(e)}`);
  }
}

/**
 * `data` as JSON in `file`: written beside it, then moved over it, so a reader never finds half
 * a file. `mode` is for a file that holds a secret.
 */
export function writeJson(file: string, data: unknown, options: { mode?: number } = {}): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const tmp = `${file}.${randomBytes(4).toString("hex")}.tmp`;
  writeFileSync(tmp, `${JSON.stringify(data, null, 2)}\n`, {
    encoding: "utf-8",
    mode: options.mode,
  });
  renameSync(tmp, file);
}

/** `Path.read_text`: universal newlines, so a CRLF file (Windows checkout) reads as LF. */
export function readText(file: string): string {
  return readFileSync(file, "utf-8").replace(/\r\n?/g, "\n");
}

export function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

/**
 * Order of `sorted(paths)` for Path objects: on Windows `PureWindowsPath` compares its
 * lower-cased parts, so `a2` sorts before `b` and `B` before `C`; elsewhere plain code points.
 * Ties fall back to the original strings. Plain `str` sorts stay case-sensitive: not this.
 */
export function comparePaths(a: string, b: string): number {
  const [x, y] = process.platform === "win32" ? [a.toLowerCase(), b.toLowerCase()] : [a, b];
  return x < y ? -1 : x > y ? 1 : compareCodePoints(a, b);
}

/** Why a network call failed, without the URL (it can hold the token). */
export function networkFailureText(e: unknown): string {
  return (e as { cause?: { message?: string } }).cause?.message ?? (e as Error).message;
}

/**
 * `text` in messages of at most `limit` characters, cut at a line end when one is near,
 * never inside a surrogate pair.
 * ponytail: a cut inside a code block shows its fences as text; split by block if it shows.
 */
export function splitForMessages(text: string, limit: number): string[] {
  const out: string[] = [];
  while (text.length > limit) {
    let cut = text.lastIndexOf("\n", limit - 1);
    if (cut < Math.floor(limit / 2)) cut = -1;
    cut = cut > 0 ? cut + 1 : limit;
    if (cut === limit && /[\ud800-\udbff]/.test(text[cut - 1])) cut--; // not inside a surrogate pair
    out.push(text.slice(0, cut));
    text = text.slice(cut);
  }
  return text.trim().length > 0 ? [...out, text] : out;
}
