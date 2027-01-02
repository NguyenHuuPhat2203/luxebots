import type { UsageBody } from "../../src/core/wire.ts";

const BYTES_PER_MEGABYTE: number = 1024 ** 2;
const BYTES_PER_GIGABYTE: number = 1024 ** 3;
const LOW_FREE_SHARE_DIVISOR: number = 10;

export const memory = (bytes: number): string =>
  bytes >= BYTES_PER_GIGABYTE
    ? `${(bytes / BYTES_PER_GIGABYTE).toFixed(1)} GB`
    : `${Math.round(bytes / BYTES_PER_MEGABYTE)} MB`;

export const percent = (value: number): string =>
  value > 0 && value < 1 ? "<1%" : `${Math.round(value)}%`;

export function memoryHog(usage: UsageBody): { name: string; ramBytes: number } | null {
  if (usage.freeBytes >= usage.totalBytes / LOW_FREE_SHARE_DIVISOR) return null;
  return (
    usage.rows.find((row) => row.name !== "Claude Code" && row.ramBytes >= BYTES_PER_GIGABYTE) ??
    null
  );
}
