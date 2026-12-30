import { type Dispatch, type SetStateAction, useCallback, useRef, useState } from "react";

export function useStored<T>(
  key: string,
  load: (raw: string | null) => T,
  dump: (value: T) => string,
): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState(() => load(localStorage.getItem(key)));
  const latest = useRef(value);
  const set = useCallback(
    (next: SetStateAction<T>): void => {
      latest.current =
        typeof next === "function" ? (next as (previous: T) => T)(latest.current) : next;
      localStorage.setItem(key, dump(latest.current));
      setValue(latest.current);
    },
    [key, dump],
  );
  return [value, set];
}

export const useStoredText = (
  key: string,
  fallback: string | (() => string) = "",
): [string, Dispatch<SetStateAction<string>>] =>
  useStored(key, (raw) => raw ?? (typeof fallback === "function" ? fallback() : fallback), String);
