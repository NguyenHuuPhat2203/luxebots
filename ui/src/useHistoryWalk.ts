import { useCallback, useState } from "react";
import { stepHistory } from "./composer";

/** Up and Down through the lines this chat sent (`history`, oldest first), in the composer. `step` gives the line to show,
 *  or null when there is nowhere to go; `walking` says the input holds one the human is browsing. */
export function useHistoryWalk(history: readonly string[]) {
  const [at, setAt] = useState<number | null>(null); // where the walk stands, null when not browsing
  const reset = useCallback(() => setAt(null), []);
  return {
    walking: at !== null,
    reset,
    step: (dir: -1 | 1): string | null => {
      const s = stepHistory(history, at ?? history.length, dir);
      if (!s) return null;
      setAt(s.at === history.length ? null : s.at);
      return s.text;
    },
  };
}
