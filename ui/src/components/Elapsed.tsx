import type { ReactNode } from "react";
import { formatDuration } from "../blocks.ts";
import { useClock } from "../blocks/clock.ts";

const SLOW_TOOL_MS = 5000;

export function Elapsed({ sinceMs }: { sinceMs: number }): ReactNode {
  useClock(true);
  return formatDuration(Date.now() - sinceMs);
}

export function SlowElapsed({ sinceMs }: { sinceMs: number }): ReactNode {
  useClock(true);
  const elapsedMs = Date.now() - sinceMs;
  return elapsedMs > SLOW_TOOL_MS ? ` - ${formatDuration(elapsedMs)}` : null;
}
