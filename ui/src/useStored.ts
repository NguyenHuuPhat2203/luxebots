import { type Dispatch, type SetStateAction, useCallback, useRef, useState } from "react";

/** State kept in `localStorage[key]`: read once with `load` (`raw` is null when nothing is kept), and written back as `dump`
 *  makes it each time it is set, never on mount: what is only read (or only defaulted) is not kept until the human sets it. */
export function useStored<T>(
  key: string,
  load: (raw: string | null) => T,
  dump: (value: T) => string,
): [T, Dispatch<SetStateAction<T>>] {
  const [value, setValue] = useState(() => load(localStorage.getItem(key)));
  const latest = useRef(value); // what the next functional update starts from
  const set = useCallback(
    (to: SetStateAction<T>) => {
      latest.current = typeof to === "function" ? (to as (v: T) => T)(latest.current) : to;
      localStorage.setItem(key, dump(latest.current));
      setValue(latest.current);
    },
    [key, dump],
  );
  return [value, set];
}

/** A string kept under `key`, `fallback` when nothing is kept. */
export const useStoredText = (key: string, fallback = "") =>
  useStored(key, (raw) => raw ?? fallback, String);
