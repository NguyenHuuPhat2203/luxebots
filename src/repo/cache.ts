import { type Stats, statSync } from "node:fs";
import { readJson, writeJson } from "../std/compat.ts";

export function stampOf(stats: Stats): string {
  return `${stats.ino}:${stats.size}:${stats.mtimeMs}:${stats.ctimeMs}`;
}

export function setBounded<Value>(
  cache: Map<string, Value>,
  entry: { key: string; value: Value },
  maxEntries: number,
): void {
  cache.delete(entry.key);
  cache.set(entry.key, entry.value);
  for (const oldest of cache.keys()) {
    if (cache.size <= maxEntries) return;
    cache.delete(oldest);
  }
}

const MTIME_SETTLE_MS = 2000;

export function isSettled(stats: Stats): boolean {
  return Date.now() - stats.mtimeMs > MTIME_SETTLE_MS;
}

export interface Stamped<Value> {
  readonly stamp: string;
  readonly value: Value;
}

interface StampedRead<Value> {
  readonly file: string;
  readonly read: () => Value;
  readonly maxEntries: number;
}

export function readOnceSettled<Value>(
  cache: Map<string, Stamped<Value>>,
  { file, read, maxEntries }: StampedRead<Value>,
): Value {
  const stats = statSync(file);
  const stamp = stampOf(stats);
  const known = cache.get(file);
  if (known?.stamp === stamp) return known.value;
  const value = read();
  if (isSettled(stats)) setBounded(cache, { key: file, value: { stamp, value } }, maxEntries);
  else cache.delete(file);
  return value;
}

export class CachedJsonFile<Value> {
  private readonly file: string;
  private cached: { stamp: string; value: Value } | null = null;

  constructor(file: string) {
    this.file = file;
  }

  read(fallback: Value): Value {
    const stats = statSync(this.file, { throwIfNoEntry: false });
    if (stats === undefined) return fallback;
    const stamp = stampOf(stats);
    if (this.cached?.stamp !== stamp) {
      this.cached = { stamp, value: readJson<Value>(this.file, fallback) };
    }
    return this.cached.value;
  }

  write(value: Value): void {
    writeJson(this.file, value);
    this.cached = null;
  }
}
