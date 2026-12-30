const LINE_END: RegExp = /\r\n|[\n\r\u2028\u2029]/;

export function splitLines(text: string): string[] {
  const lines = text.split(LINE_END);
  if (lines[lines.length - 1] === "") lines.pop();
  return lines;
}

export function textOf(value: unknown): string {
  if (value === null || value === undefined) return "";
  return typeof value === "string" ? value : JSON.stringify(value);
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

export function compactNumber(value: number): string {
  return String(Number(value.toPrecision(SIGNIFICANT_DIGITS)));
}

const FILES_NAMED: number = 5;

export function listFiles(files: readonly string[]): string {
  const unnamed: number = files.length - FILES_NAMED;
  const rest: string = unnamed > 0 ? ` and ${unnamed} more` : "";
  return files.slice(0, FILES_NAMED).join(", ") + rest;
}

export function compareCodePoints(first: string, second: string): number {
  const length = Math.min(first.length, second.length);
  for (let i = 0; i < length; i++) {
    const difference = (first.codePointAt(i) ?? 0) - (second.codePointAt(i) ?? 0);
    if (difference !== 0) return Math.sign(difference);
  }
  return Math.sign(first.length - second.length);
}

export function comparePaths(first: string, second: string): number {
  const isCaseless = process.platform === "win32";
  const left = isCaseless ? first.toLowerCase() : first;
  const right = isCaseless ? second.toLowerCase() : second;
  if (left < right) return -1;
  if (left > right) return 1;
  return compareCodePoints(first, second);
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
