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

export class SystemFailureError extends Error {
  override name = "OSError";
}

export function isSystemFailure(error: unknown): boolean {
  return (
    error instanceof SystemFailureError ||
    (error instanceof Error && "errno" in error && typeof error.errno === "number")
  );
}

export type Json = Record<string, unknown>;

export function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const LINE_END: RegExp = /\r\n|[\n\r\u2028\u2029]/;

export function splitLines(text: string): string[] {
  const lines = text.split(LINE_END);
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

export function pyRepr(text: string): string {
  const quote = text.includes("'") && !text.includes('"') ? '"' : "'";
  const body = text
    .replaceAll("\\", "\\\\")
    .replaceAll("\n", "\\n")
    .replaceAll("\r", "\\r")
    .replaceAll("\t", "\\t");
  return quote + (quote === "'" ? body.replaceAll("'", "\\'") : body) + quote;
}

export function pyReprJson(value: unknown): string {
  if (value === null || value === undefined) return "None";
  if (typeof value === "boolean") return value ? "True" : "False";
  if (typeof value === "string") return pyRepr(value);
  if (Array.isArray(value)) return `[${value.map(pyReprJson).join(", ")}]`;
  if (typeof value !== "object") return String(value);
  const entries = Object.entries(value).map(([key, item]) => `${pyRepr(key)}: ${pyReprJson(item)}`);
  return `{${entries.join(", ")}}`;
}

export function textOf(value: unknown): string {
  if (value === null || value === undefined) return "";
  return typeof value === "string" ? value : pyReprJson(value);
}

export function pyType(value: unknown): string {
  if (value === null || value === undefined) return "NoneType";
  if (Array.isArray(value)) return "list";
  if (typeof value === "object") return "dict";
  if (typeof value === "boolean") return "bool";
  if (typeof value === "number") return Number.isInteger(value) ? "int" : "float";
  return "str";
}

function truncatedNumber(value: number): number {
  if (!Number.isFinite(value)) {
    throw new InvalidValueError(`cannot convert float ${value} to integer`);
  }
  return Math.trunc(value);
}

function parsedInteger(text: string): number {
  if (!/^\s*[+-]?\d+\s*$/.test(text)) {
    throw new InvalidValueError(`invalid literal for int() with base 10: ${pyRepr(text)}`);
  }
  return Number(text);
}

export function toInteger(value: unknown): number {
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "number") return truncatedNumber(value);
  if (typeof value === "string") return parsedInteger(value);
  throw new TypeError(
    `int() argument must be a string, a real number, or a bytes-like object, not '${pyType(value)}'`,
  );
}

function roundedToEvenInteger(value: number): number {
  const floor = Math.floor(value);
  const fraction = value - floor;
  const isUp = fraction > 0.5 || (fraction === 0.5 && floor % 2 !== 0);
  const rounded = isUp ? floor + 1 : floor;
  const isNegativeZero = rounded === 0 && (value < 0 || Object.is(value, -0));
  return isNegativeZero ? -0 : rounded;
}

const MAX_ROUNDED_DECIMALS: number = 22;
const TIE_PROBE_DIGITS: number = 25;

function roundedHalfEven(value: number, decimalPlaces: number): number {
  if (!Number.isFinite(value)) return value;
  if (decimalPlaces <= 0) {
    const scale = 10 ** -decimalPlaces;
    return roundedToEvenInteger(value / scale) * scale;
  }
  if (decimalPlaces > MAX_ROUNDED_DECIMALS || Math.abs(value) >= 2 ** 52) return value;
  const exact = Math.abs(value).toFixed(decimalPlaces + TIE_PROBE_DIGITS);
  const fraction = exact.split(".")[1];
  const isExactTie = fraction.slice(decimalPlaces) === `5${"0".repeat(TIE_PROBE_DIGITS - 1)}`;
  if (isExactTie && Number(fraction[decimalPlaces - 1]) % 2 === 0) {
    return Math.sign(value) * Number(exact.slice(0, exact.length - TIE_PROBE_DIGITS));
  }
  return Number(value.toFixed(decimalPlaces));
}

export function decimals(value: number, decimalPlaces: number): string {
  const text = roundedHalfEven(value, decimalPlaces).toFixed(decimalPlaces);
  const isNegative = value < 0 || Object.is(value, -0);
  return isNegative && !text.startsWith("-") ? `-${text}` : text;
}

const SIGNIFICANT_DIGITS: number = 6;

export function pyG(value: number): string {
  const [mantissa, exponentText] = value.toExponential(SIGNIFICANT_DIGITS - 1).split("e");
  const exponent = Number(exponentText);
  if (exponent >= -4 && exponent < SIGNIFICANT_DIGITS) {
    return String(roundedHalfEven(value, SIGNIFICANT_DIGITS - 1 - exponent));
  }
  const trimmed = mantissa.includes(".") ? mantissa.replace(/\.?0+$/, "") : mantissa;
  const sign = exponent < 0 ? "-" : "+";
  return `${trimmed}e${sign}${twoDigits(Math.abs(exponent))}`;
}

interface Layout {
  readonly indent: number | undefined;
  readonly depth: number;
}

function lineBreak({ indent, depth }: Layout): string {
  return indent === undefined ? "" : `\n${" ".repeat(indent * depth)}`;
}

function wrapped(
  items: readonly string[],
  brackets: { open: string; close: string },
  layout: Layout,
): string {
  if (items.length === 0) return `${brackets.open}${brackets.close}`;
  const separator = layout.indent === undefined ? ", " : ",";
  const inner = lineBreak({ indent: layout.indent, depth: layout.depth + 1 });
  const body = items.map((item) => `${inner}${item}`).join(separator);
  return `${brackets.open}${body}${lineBreak(layout)}${brackets.close}`;
}

function dumped(value: unknown, layout: Layout): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value) ?? "null";
  const deeper: Layout = { indent: layout.indent, depth: layout.depth + 1 };
  if (Array.isArray(value)) {
    const items = value.map((item) => dumped(item, deeper));
    return wrapped(items, { open: "[", close: "]" }, layout);
  }
  const entries = value instanceof Map ? [...value] : Object.entries(value);
  const fields = entries
    .filter(([, item]) => item !== undefined)
    .map(([key, item]) => `${JSON.stringify(String(key))}: ${dumped(item, deeper)}`);
  return wrapped(fields, { open: "{", close: "}" }, layout);
}

export function pyDumps(value: unknown, indent?: number): string {
  return dumped(value, { indent, depth: 0 });
}

export function compareCodePoints(first: string, second: string): number {
  const length = Math.min(first.length, second.length);
  for (let i = 0; i < length; i++) {
    const difference = (first.codePointAt(i) ?? 0) - (second.codePointAt(i) ?? 0);
    if (difference !== 0) return Math.sign(difference);
  }
  return Math.sign(first.length - second.length);
}

const twoDigits = (value: number): string => String(value).padStart(2, "0");

export function isoDate(date: Date): string {
  return `${date.getFullYear()}-${twoDigits(date.getMonth() + 1)}-${twoDigits(date.getDate())}`;
}

export function hourMinute(date: Date): string {
  return `${twoDigits(date.getHours())}:${twoDigits(date.getMinutes())}`;
}

export function dayMonthTime(date: Date): string {
  return `${twoDigits(date.getDate())}/${twoDigits(date.getMonth() + 1)} ${hourMinute(date)}`;
}

export function isoSeconds(date: Date = new Date()): string {
  return `${isoDate(date)}T${hourMinute(date)}:${twoDigits(date.getSeconds())}`;
}

export function unixNow(): number {
  return Math.trunc(Date.now() / 1000);
}

export function isFile(location: string): boolean {
  try {
    return statSync(location).isFile();
  } catch {
    return false;
  }
}

export function isDir(location: string): boolean {
  try {
    return statSync(location).isDirectory();
  } catch {
    return false;
  }
}

function executableNames(command: string): string[] {
  if (process.platform !== "win32") return [command];
  const extensions = (process.env.PATHEXT ?? ".COM;.EXE;.BAT;.CMD")
    .split(";")
    .filter((extension) => extension !== "");
  const hasExtension = extensions.some((extension) =>
    command.toLowerCase().endsWith(extension.toLowerCase()),
  );
  return hasExtension ? [command] : extensions.map((extension) => command + extension);
}

export function which(command: string): string | null {
  const names = executableNames(command);
  if (path.dirname(command) !== ".") return names.find(isFile) ?? null;
  const folders = (process.env.PATH ?? "").split(path.delimiter).filter((folder) => folder !== "");
  for (const folder of folders) {
    for (const name of names) {
      const candidate = path.join(folder, name);
      if (isFile(candidate)) return candidate;
    }
  }
  return null;
}

export function resolveReal(location: string): string {
  const absolute = path.resolve(location);
  const missing: string[] = [];
  let existing = absolute;
  for (;;) {
    try {
      return path.join(realpathSync.native(existing), ...missing);
    } catch {
      const parent = path.dirname(existing);
      if (parent === existing) return absolute;
      missing.unshift(path.basename(existing));
      existing = parent;
    }
  }
}

export function relativeTo(root: string, child: string): string | null {
  const relative = path.relative(root, child);
  const isOutside =
    relative === ".." || relative.startsWith(`..${path.sep}`) || path.isAbsolute(relative);
  if (isOutside) return null;
  return relative.split(path.sep).join("/") || ".";
}

function isMissingFile(error: unknown): boolean {
  return error instanceof Error && "code" in error && error.code === "ENOENT";
}

export function readJson<Value>(file: string, fallback: Value): Value {
  let text: string;
  try {
    text = readFileSync(file, "utf-8");
  } catch (error) {
    if (isMissingFile(error)) return fallback;
    throw error;
  }
  try {
    return JSON.parse(text) as Value;
  } catch (error) {
    throw new InvalidValueError(`${file}: ${errorText(error)}`);
  }
}

const TEMPORARY_SUFFIX_BYTES: number = 4;

export function writeJson(file: string, data: unknown, options: { mode?: number } = {}): void {
  mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${randomBytes(TEMPORARY_SUFFIX_BYTES).toString("hex")}.tmp`;
  writeFileSync(temporary, `${JSON.stringify(data, null, 2)}\n`, {
    encoding: "utf-8",
    mode: options.mode,
  });
  renameSync(temporary, file);
}

export function readText(file: string): string {
  return readFileSync(file, "utf-8").replace(/\r\n?/g, "\n");
}

export function sha256Hex(data: string | Uint8Array): string {
  return createHash("sha256").update(data).digest("hex");
}

export function comparePaths(first: string, second: string): number {
  const isCaseless = process.platform === "win32";
  const left = isCaseless ? first.toLowerCase() : first;
  const right = isCaseless ? second.toLowerCase() : second;
  if (left < right) return -1;
  if (left > right) return 1;
  return compareCodePoints(first, second);
}

export function networkFailureText(error: unknown): string {
  const failure = error as { message: string; cause?: { message?: string } };
  return failure.cause?.message ?? failure.message;
}

export function splitForMessages(text: string, limit: number): string[] {
  const messages: string[] = [];
  let rest = text;
  while (rest.length > limit) {
    const cut = cutPoint(rest, limit);
    messages.push(rest.slice(0, cut));
    rest = rest.slice(cut);
  }
  return rest.trim().length > 0 ? [...messages, rest] : messages;
}

function cutPoint(text: string, limit: number): number {
  const lineEnd = text.lastIndexOf("\n", limit - 1);
  if (lineEnd > 0 && lineEnd >= Math.floor(limit / 2)) return lineEnd + 1;
  return /[\ud800-\udbff]/.test(text[limit - 1]) ? limit - 1 : limit;
}
