import { InvalidValueError } from "../std/errors.ts";
import { toInteger } from "../std/values.ts";

export type ModelRecord = Readonly<Record<string, unknown>>;

export function mismatch(what: string): InvalidValueError {
  return new InvalidValueError(`output does not match its schema: ${what}`);
}

export function recordOf(value: unknown, name: string): ModelRecord {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw mismatch(`${name} is not an object`);
  }
  return value as ModelRecord;
}

export function textAt(record: ModelRecord, key: string): string {
  const value = record[key];
  if (typeof value !== "string") throw mismatch(`${key} is not text`);
  return value;
}

export function textOrEmptyAt(record: ModelRecord, key: string): string {
  return record[key] === undefined ? "" : textAt(record, key);
}

export function integerAt(record: ModelRecord, key: string): number {
  return toInteger(record[key]);
}

export function numberAt(record: ModelRecord, key: string): number {
  const value = Number(record[key]);
  if (!Number.isFinite(value)) throw mismatch(`${key} is not a number`);
  return value;
}

export function listAt(record: ModelRecord, key: string): readonly unknown[] {
  const value = record[key];
  if (!Array.isArray(value)) throw mismatch(`${key} is not a list`);
  return value;
}

export function textListAt(record: ModelRecord, key: string): string[] {
  return listAt(record, key).map((item) => {
    if (typeof item !== "string") throw mismatch(`${key} is not a list of text`);
    return item;
  });
}

export function recordListAt(record: ModelRecord, key: string): ModelRecord[] {
  return listAt(record, key).map((item) => recordOf(item, `an item of ${key}`));
}
