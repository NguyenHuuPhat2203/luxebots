import { type KeyboardEvent, useEffect, useRef, useState } from "react";
import { Latest, request } from "./api";
import { type AtWord, keepClosed } from "./composer";

const SEARCH_DELAY_MS = 120;

export type FilePicker = {
  hits: string[];
  selectedIndex: number;
  close: () => void;
  key: (event: KeyboardEvent, choose: (path: string) => void) => boolean;
  reopen: () => void;
};

function useMatches(query: string | undefined, onFound: () => void): string[] {
  const [files, setFiles] = useState<string[]>([]);
  const latest = useRef(new Latest());
  const found = useRef(onFound);
  found.current = onFound;
  useEffect(() => {
    const isLatest = latest.current.start();
    if (query === undefined) return setFiles([]);
    const timer = setTimeout(async () => {
      const reply = await request<string[]>(`/api/files?q=${encodeURIComponent(query)}`);
      if (!isLatest()) return;
      setFiles(reply.ok ? reply.body : []);
      found.current();
    }, SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [query]);
  return files;
}

export function useFilePicker(word: AtWord | null): FilePicker {
  const start = word?.start ?? null;
  const [cur, setCur] = useState(0);
  const [closedAt, setClosedAt] = useState<number | null>(null);
  const files = useMatches(word?.query, () => setCur(0));
  useEffect(() => setClosedAt((closed) => keepClosed(closed, start)), [start]);
  const hits = word !== null && start !== closedAt ? files : [];
  const step = (direction: 1 | -1): void =>
    setCur((cur + (direction === 1 ? 1 : hits.length - 1)) % hits.length);
  const key = (event: KeyboardEvent, choose: (path: string) => void): boolean => {
    if (hits.length === 0) return false;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      step(event.key === "ArrowDown" ? 1 : -1);
      return true;
    }
    if (event.key === "Tab" || (event.key === "Enter" && !event.shiftKey)) {
      event.preventDefault();
      choose(hits[cur]);
      return true;
    }
    return false;
  };
  return {
    hits,
    selectedIndex: cur,
    close: () => setClosedAt(start),
    key,
    reopen: () => setClosedAt(null),
  };
}
