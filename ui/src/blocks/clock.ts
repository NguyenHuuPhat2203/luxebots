import { useSyncExternalStore } from "react";

const CLOCK_TICK_MS = 100;

let clockTicks = 0;
let clockTimer: number | undefined;
const clockListeners = new Set<() => void>();

function subscribeClock(listener: () => void): () => void {
  clockListeners.add(listener);
  clockTimer ??= window.setInterval(() => {
    clockTicks++;
    for (const notify of clockListeners) notify();
  }, CLOCK_TICK_MS);
  return (): void => {
    clockListeners.delete(listener);
    if (clockListeners.size > 0) return;
    clearInterval(clockTimer);
    clockTimer = undefined;
  };
}

const subscribeNothing = (): (() => void) => (): void => {};

export const useClock = (active: boolean): number =>
  useSyncExternalStore(
    active ? subscribeClock : subscribeNothing,
    (): number => (active ? clockTicks : 0),
    (): number => 0,
  );
