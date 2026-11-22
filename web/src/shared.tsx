import { useCallback, useEffect, useRef, useState } from "react";

/** Plain text with http(s) URLs turned into links (login URL, PR links). */
export function linkify(text: string) {
  return text.split(/(https?:\/\/\S+)/).map((part, i) =>
    /^https?:\/\//.test(part) ? <a key={i} href={part} target="_blank" rel="noreferrer">{part}</a> : part,
  );
}

/** What a tab's GET said: its body, or why it has none (`gone`: 403 or 404, the server does not offer this tab). */
export function useResource<T>(url: string, every = 0) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    try {
      const r = await fetch(url);
      if (r.ok) {
        setData(await r.json());
        setError("");
      } else setError(r.status === 403 || r.status === 404 ? "This server does not offer this." : `error ${r.status}`);
    } catch {
      setError("The server did not answer.");
    }
  }, [url]);
  useEffect(() => {
    load();
    if (!every) return;
    const t = setInterval(load, every);
    return () => clearInterval(t);
  }, [load, every]);
  return { data, error, load };
}

/** A button that locks for `ms` after a click, so a double click sends once. */
export function useLock(ms = 4000) {
  const [locked, setLocked] = useState(false);
  const timer = useRef(0);
  useEffect(() => () => clearTimeout(timer.current), []);
  const lock = () => {
    setLocked(true);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setLocked(false), ms);
  };
  return [locked, lock] as const;
}

/** Runs command lines through a tab's route: `POST {command}` -> `{reply}`. One at a time (`busy` = the key of the
 *  running one, buttons lock until its answer), its `reply` shown under the tab; a network error is a reply, not a throw.
 *  `reload` runs after each. */
export function useRun(url: string, reload: () => void) {
  const [busy, setBusy] = useState("");
  const [reply, setReply] = useState("");
  const run = async (command: string, key = command) => {
    if (busy) return;
    setBusy(key);
    try {
      const r = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ command }) });
      const body = await r.json().catch(() => ({}));
      setReply(String(r.ok ? (body.reply ?? "") : (body.error ?? `error ${r.status}`)));
    } catch {
      setReply("The server did not answer.");
    }
    setBusy("");
    reload();
  };
  /** Button text: `working…` while this key runs. */
  const label = (key: string, text: string) => (busy === key ? "working…" : text);
  return { busy, reply, run, label };
}
