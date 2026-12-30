import { useCallback, useState } from "react";
import { stepHistory } from "./composer";

export type HistoryWalk = {
  walking: boolean;
  reset: () => void;
  step: (direction: -1 | 1) => string | null;
};

export function useHistoryWalk(history: readonly string[]): HistoryWalk {
  const [position, setPosition] = useState<number | null>(null);
  const reset = useCallback(() => setPosition(null), []);
  const step = (direction: -1 | 1): string | null => {
    const stepped = stepHistory(history, position ?? history.length, direction);
    if (!stepped) return null;
    setPosition(stepped.position === history.length ? null : stepped.position);
    return stepped.text;
  };
  return { walking: position !== null, reset, step };
}
