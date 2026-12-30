import { InvalidValueError } from "./errors.ts";

export type Json = Record<string, unknown>;

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function truncatedNumber(value: number): number {
  if (!Number.isFinite(value)) {
    throw new InvalidValueError(`cannot convert float ${value} to integer`);
  }
  return Math.trunc(value);
}

function parsedInteger(text: string): number {
  if (!/^\s*[+-]?\d+\s*$/.test(text)) {
    throw new InvalidValueError(`not a whole number: ${JSON.stringify(text)}`);
  }
  return Number(text);
}

export function toInteger(value: unknown): number {
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "number") return truncatedNumber(value);
  if (typeof value === "string") return parsedInteger(value);
  throw new TypeError(`expected a whole number, not ${JSON.stringify(value) ?? "nothing"}`);
}

export function getOrCreate<Key, Value>(
  map: Map<Key, Value>,
  key: Key,
  create: () => Value,
): Value {
  const known: Value | undefined = map.get(key);
  if (known !== undefined) return known;
  const made: Value = create();
  map.set(key, made);
  return made;
}

export function isStringMap(value: unknown): value is Record<string, string> {
  return isRecord(value) && Object.values(value).every((entry) => typeof entry === "string");
}
