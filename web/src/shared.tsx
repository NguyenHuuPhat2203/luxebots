import { type RefObject, useCallback, useEffect, useRef, useState } from "react";
import type { RateLimit } from "../../src/wire.ts";
import type { Msg } from "./types";

/** The raw event feed of the stream: every message as it came; returns the stop. */
export type Subscribe = (fn: (m: Msg) => void) => () => void;

/** Plain text with http(s) URLs turned into links (login URL, PR links). */
export function linkify(text: string) {
  return text.split(/(https?:\/\/\S+)/).map((part, i) =>
    /^https?:\/\//.test(part) ? (
      // biome-ignore lint/suspicious/noArrayIndexKey: the parts of one fixed string have no id but their place
      <a key={i} href={part} target="_blank" rel="noreferrer">
        {part}
      </a>
    ) : (
      part
    ),
  );
}

/** A request init that sends `body` as JSON with `method`. */
export const jsonInit = (method: string, body: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: JSON.stringify(body),
});

/** What a request came to: its JSON body, or the reason it has none (the server's `error`, else `error <status>`, else
 *  that the server did not answer). */
export type Called<T> = { ok: true; body: T } | { ok: false; error: string };

/** The one way the page talks to the server: it never throws, and a refusal, a plain-text 500 and a dead server all
 *  come back as `{ ok: false, error }` for the caller to show or act on. `T` is the body the route promises. */
export async function call<T = Record<string, unknown>>(
  url: string,
  init?: RequestInit,
): Promise<Called<T>> {
  try {
    const r = await fetch(url, init);
    const body = await r.json().catch(() => undefined);
    if (r.ok && body !== undefined) return { ok: true, body: body as T };
    return {
      ok: false,
      error: String((body as { error?: unknown } | undefined)?.error ?? `error ${r.status}`),
    };
  } catch {
    return { ok: false, error: "The server did not answer." };
  }
}

/** POST `body` as JSON. */
export const post = (url: string, body: unknown) => call(url, jsonInit("POST", body));

/** The quota's share: `42%`, else its status when the server gave no number. */
export const quotaText = (rl: RateLimit) =>
  rl.utilization != null ? `${Math.round(rl.utilization * 100)}%` : rl.status;

/** How long ago a unix-seconds time was: `now`, `5m`, `3h`, `2d`. */
export const ago = (t: number) => {
  const s = Math.max(0, Date.now() / 1000 - t);
  return s < 60
    ? "now"
    : s < 3600
      ? `${Math.floor(s / 60)}m`
      : s < 86400
        ? `${Math.floor(s / 3600)}h`
        : `${Math.floor(s / 86400)}d`;
};

export type Theme = "dark" | "light";
/** Bright unless the human picked dark with the toggle (the older "theme" key was written on every
 *  load, so it never recorded a choice). */
export const initialTheme = (): Theme =>
  (localStorage.getItem("theme-pick") as Theme | null) ?? "light";

/** A popover's dismissal: while `open`, a click outside `box` or Escape calls `close` (the latest one, so it may
 *  read fresh state). Escape is the innermost layer's: the listener runs first (capture) and marks the key handled
 *  (`preventDefault`), which the Settings sheet and the chat's input read as "not mine". */
export function useDismiss(open: boolean, box: RefObject<HTMLElement | null>, close: () => void) {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!open) return;
    const away = (e: PointerEvent) => {
      if (!box.current?.contains(e.target as Node)) latest.current();
    };
    const onEscape = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      e.preventDefault();
      latest.current();
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", onEscape, true);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", onEscape, true);
    };
  }, [open, box]);
}

/** What a tab's GET said: its body, or why it has none (`gone`: 403 or 404, the server does not offer this tab);
 *  `loading` until it said either. */
export function useResource<T>(url: string, every = 0) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(async () => {
    try {
      const r = await fetch(url);
      if (r.ok) {
        setData(await r.json());
        setError("");
      } else
        setError(
          r.status === 403 || r.status === 404
            ? "This server does not offer this."
            : `error ${r.status}`,
        );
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
  return { data, error, loading: data === null && !error, load };
}

/** What a tab says under its content: why it has no data (`error`), that it is still asking (`loading`), the `reply` to
 *  the last command. Each is a live region, so a screen reader hears it arrive. */
export function TabStatus(p: { error: string; loading: boolean; reply: string }) {
  return (
    <>
      {p.error && (
        <p className="tab-reply" role="alert">
          {p.error}
        </p>
      )}
      {p.loading && (
        <p className="tab-reply" role="status">
          Loading…
        </p>
      )}
      {p.reply && (
        <p className="tab-reply" role="status">
          {linkify(p.reply)}
        </p>
      )}
    </>
  );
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
 *  running one, buttons lock until its answer), its `reply` shown under the tab; a refusal or a dead server is a reply,
 *  not a throw. `run` says whether the line worked. `reload` runs after each. */
export function useRun(url: string, reload: () => void) {
  const [busy, setBusy] = useState("");
  const [reply, setReply] = useState("");
  const run = async (command: string, key = command) => {
    if (busy) return false;
    setBusy(key);
    const r = await post(url, { command });
    setReply(r.ok ? String(r.body.reply ?? "") : r.error);
    setBusy("");
    reload();
    return r.ok;
  };
  /** Button text: `working…` while this key runs. */
  const label = (key: string, text: string) => (busy === key ? "working…" : text);
  return { busy, reply, run, label };
}
