import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { request, Latest } from "./api";
import { type AtWord, keepClosed } from "./composer";

/** The `@` list of the composer: the workspace paths that match `at` (asked once typing pauses; null when the caret is in
 *  no `@word`), the one chosen (`cur`) and whether Esc closed the list for this `@`. */
export function useFilePicker(at: AtWord | null) {
  const query = at?.query;
  const start = at?.start ?? null;
  const [files, setFiles] = useState<string[]>([]);
  const [cur, setCur] = useState(0);
  const [closedAt, setClosedAt] = useState<number | null>(null); // the `@` whose list Esc closed
  const latest = useRef(new Latest());
  useEffect(() => {
    const live = latest.current.start();
    if (query === undefined) return setFiles([]);
    const t = setTimeout(async () => {
      const r = await request<string[]>(`/api/files?q=${encodeURIComponent(query)}`);
      if (!live()) return;
      setFiles(r.ok ? r.body : []);
      setCur(0);
    }, 120);
    return () => clearTimeout(t);
  }, [query]);
  useEffect(() => setClosedAt((c) => keepClosed(c, start)), [start]);
  const hits = at !== null && start !== closedAt ? files : [];
  const step = (dir: 1 | -1) => setCur((cur + (dir === 1 ? 1 : hits.length - 1)) % hits.length);
  return {
    hits,
    cur,
    /** Esc: the list stays closed until the caret is in another `@` */
    close: () => setClosedAt(start),
    /** ↑↓ move the choice, Tab or Enter pick it with `choose`; says whether the key was handled */
    key: (e: KeyboardEvent, choose: (path: string) => void): boolean => {
      if (hits.length === 0) return false;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        step(e.key === "ArrowDown" ? 1 : -1);
        return true;
      }
      if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey)) {
        e.preventDefault();
        choose(hits[cur]);
        return true;
      }
      return false;
    },
    /** the message was sent: the next `@` opens a list again */
    reopen: () => setClosedAt(null),
  };
}
