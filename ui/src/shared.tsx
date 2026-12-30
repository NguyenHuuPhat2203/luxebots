import {
  type KeyboardEvent as ReactKeyboardEvent,
  type RefObject,
  type SyntheticEvent,
  useCallback,
  useEffect,
  useRef,
  useState,
} from "react";
import type { AreaReply, ChannelMessage, RateLimit } from "../../src/core/wire.ts";
import { request, post } from "./api.ts";
import { desktop } from "./desktop.ts";

/** The raw event feed of the stream: every message as it came; returns the stop. */
export type Subscribe = (fn: (m: ChannelMessage) => void) => () => void;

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

/** The quota's share: `42%`, else its status when the server gave no number. */
export const quotaText = (rl: RateLimit) =>
  rl.utilization != null ? `${Math.round(rl.utilization * 100)}%` : rl.status;

/** How long ago a unix-seconds time was: `now`, `5m`, `3h`, `2d`. */
export const timeAgo = (t: number) => {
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
/** Dark unless the human picked light with the toggle (the older "theme" key was written on every
 *  load, so it never recorded a choice). Always "dark" or "light": anything else stored falls back. */
export const initialTheme = (): Theme =>
  localStorage.getItem("theme-pick") === "light" ? "light" : "dark";

/** The page (and the desktop app's window) in `theme`; `setTheme` also keeps it as the human's pick. */
export function showTheme(theme: Theme) {
  document.documentElement.dataset.theme = theme;
  desktop?.theme(theme);
}
export function setTheme(theme: Theme) {
  localStorage.setItem("theme-pick", theme);
  showTheme(theme);
}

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

/** Calls `fn` every `ms` while `ms` is above 0; 0 is not polling. */
export function usePoll(fn: () => void, ms: number) {
  useEffect(() => {
    if (!ms) return;
    const t = setInterval(fn, ms);
    return () => clearInterval(t);
  }, [fn, ms]);
}

/** How often an open card asks its route again, in ms. */
export const CARD_POLL_MS = 2000;

/** A `details` card's open state, so what a card polls is asked only while it is open. Spread `props` on the `details`. */
export function useOpen() {
  const [open, setOpen] = useState(false);
  return {
    open,
    props: { onToggle: (e: SyntheticEvent<HTMLDetailsElement>) => setOpen(e.currentTarget.open) },
  };
}
export type CardProps = ReturnType<typeof useOpen>["props"];

/** A Connections card over its GET `url`: what the route said (`useResource`), asked again every `CARD_POLL_MS` only while
 *  the card is open; spread `props` on its `details`. */
export function useCard<T>(url: string) {
  const card = useOpen();
  return { props: card.props, ...useResource<T>(url, card.open ? CARD_POLL_MS : 0) };
}

/** What a tab's GET said: its body, or why it has none (`gone`: 403 or 404, the server does not offer this tab);
 *  `loading` until it said either. A `url` of null asks nothing yet (the last body stays when it goes back to null). */
export function useResource<T>(url: string | null, every = 0) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [gone, setGone] = useState(false);
  const load = useCallback(async () => {
    if (url === null) return;
    const r = await request<T>(url);
    if (r.ok) {
      setData(r.body);
      setError("");
      setGone(false);
    } else {
      const unavailable = r.status === 403 || r.status === 404;
      setGone(unavailable);
      setError(unavailable ? "This server does not offer this." : r.error);
    }
  }, [url]);
  useEffect(() => void load(), [load]);
  usePoll(load, every);
  return { data, error, gone, loading: data === null && !error, load };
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

/** Runs command lines through a tab's route: `POST {command}` -> `{reply, ok}`. One at a time (`busy` = the key of the
 *  running one, buttons lock until its answer), its `reply` shown under the tab; a refusal or a dead server is a reply,
 *  not a throw. `run` says whether the line worked: the server answered and the command ran to its end (`ok` of the
 *  answer; a route that sends none counts as done). `reload` runs after each. */
export function useRun(url: string, reload: () => void) {
  const [busy, setBusy] = useState("");
  const [reply, setReply] = useState("");
  const run = async (command: string, key = command) => {
    if (busy) return false;
    setBusy(key);
    const r = await post<Partial<AreaReply>>(url, { command });
    setReply(r.ok ? String(r.body.reply ?? "") : r.error);
    setBusy("");
    reload();
    return r.ok && r.body.ok !== false;
  };
  /** Button text: `working…` while this key runs. */
  const label = (key: string, text: string) => (busy === key ? "working…" : text);
  return { busy, reply, run, label };
}

/** The tablist keyboard pattern, shared by the Bell, the Settings sheet and the groups of tabs of the panes: ArrowLeft and
 *  ArrowRight, Home and End move to another tab, wrapping round; the tab chosen is selected and takes focus. Spread the
 *  result on the `role="tablist"` element; `domId(id)` is the DOM id of each tab. */
export function useTablist<T extends string>(
  ids: readonly T[],
  current: T,
  select: (id: T) => void,
  domId: (id: T) => string,
) {
  const ref = useRef<HTMLDivElement>(null);
  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    const at = ids.indexOf(current);
    const to =
      e.key === "ArrowRight"
        ? at + 1
        : e.key === "ArrowLeft"
          ? at - 1
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? ids.length - 1
              : null;
    if (to === null) return;
    e.preventDefault();
    const next = ids[(to + ids.length) % ids.length];
    select(next);
    ref.current?.querySelector<HTMLElement>(`[id="${domId(next)}"]`)?.focus();
  };
  return { ref, onKeyDown };
}

/** The keyboard pattern of a `role="menu"`: while `open` the first item takes the focus; ArrowDown and ArrowUp move to
 *  the next and the previous item, wrapping round, Home and End to the first and the last; Tab calls `leave` (the focus
 *  then goes on past the menu). Spread `onKeyDown` and `ref` on the menu element; its items are `role="menuitem*"`. */
export function useMenuKeys(open: boolean, leave: () => void) {
  const ref = useRef<HTMLDivElement>(null);
  const items = () =>
    Array.from(ref.current?.querySelectorAll<HTMLElement>('[role^="menuitem"]') ?? []);
  useEffect(() => {
    if (open) ref.current?.querySelector<HTMLElement>('[role^="menuitem"]')?.focus();
  }, [open]);
  const onKeyDown = (e: ReactKeyboardEvent<HTMLElement>) => {
    if (e.key === "Tab") return leave();
    const all = items();
    const at = all.indexOf(document.activeElement as HTMLElement);
    const to =
      e.key === "ArrowDown"
        ? at + 1
        : e.key === "ArrowUp"
          ? at - 1
          : e.key === "Home"
            ? 0
            : e.key === "End"
              ? all.length - 1
              : null;
    if (to === null) return;
    e.preventDefault();
    all[(to + all.length) % all.length]?.focus();
  };
  return { ref, onKeyDown };
}

/** What `useRun` gives a card: `busy`, `reply`, `run`, `label`. */
export type CardAction = ReturnType<typeof useRun>;
