// What the agents use of the machine, in words: pure, no React and no DOM, so node checks it (tests/ui/machine_usage.test.ts).
import type { UsageBody } from "../../src/core/wire.ts";

const GB = 1024 ** 3;

/** `1.9 GB`, or `410 MB` under one. */
export const memory = (bytes: number): string =>
  bytes >= GB ? `${(bytes / GB).toFixed(1)} GB` : `${Math.round(bytes / 1024 ** 2)} MB`;

export const percent = (n: number): string => (n > 0 && n < 1 ? "<1%" : `${Math.round(n)}%`);

/**
 * What to warn of: the machine is almost out of memory (under a tenth is free) and a command of the agents holds a gigabyte
 * or more. Null: nothing. A machine that is full of other things is not the agents' doing.
 */
export function memoryHog(u: UsageBody): { name: string; ram: number } | null {
  if (u.free >= u.total / 10) return null;
  return u.rows.find((r) => r.name !== "Claude Code" && r.ram >= GB) ?? null;
}
