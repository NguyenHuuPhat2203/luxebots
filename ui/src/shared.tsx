import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
  type SyntheticEvent,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import type { AreaReply, ChannelMessage, RateLimit } from "../../src/core/wire.ts";
import { post, request } from "./api.ts";
import { desktop } from "./desktop.ts";
import { startPollLoop } from "./poll_loop.ts";

const SECONDS_PER_MINUTE = 60;
const SECONDS_PER_HOUR: number = 60 * SECONDS_PER_MINUTE;
const SECONDS_PER_DAY: number = 24 * SECONDS_PER_HOUR;
const MS_PER_SECOND = 1000;
const THEME_KEY = "theme-pick";
const DEFAULT_LOCK_MS = 4000;
const MENU_ITEMS = '[role^="menuitem"]';
const URL_PARTS = /(https?:\/\/\S+)/;
const URL_START = /^https?:\/\//;
const HTTP_FORBIDDEN = 403;
const HTTP_NOT_FOUND = 404;

export type Subscribe = (listener: (message: ChannelMessage) => void) => () => void;

export function linkify(text: string): ReactNode[] {
  let offset = 0;
  return text.split(URL_PARTS).map((part) => {
    const startsAt = offset;
    offset += part.length;
    if (!URL_START.test(part)) return part;
    return (
      <a key={startsAt} href={part} target="_blank" rel="noreferrer">
        {part}
      </a>
    );
  });
}

export const quotaText = (limit: RateLimit): string =>
  limit.utilization != null ? `${Math.round(limit.utilization * 100)}%` : limit.status;

export const timeAgo = (atSeconds: number): string => {
  const seconds = Math.max(0, Date.now() / MS_PER_SECOND - atSeconds);
  if (seconds < SECONDS_PER_MINUTE) return "now";
  if (seconds < SECONDS_PER_HOUR) return `${Math.floor(seconds / SECONDS_PER_MINUTE)}m`;
  if (seconds < SECONDS_PER_DAY) return `${Math.floor(seconds / SECONDS_PER_HOUR)}h`;
  return `${Math.floor(seconds / SECONDS_PER_DAY)}d`;
};

export type Theme = "dark" | "light";

export const initialTheme = (): Theme =>
  localStorage.getItem(THEME_KEY) === "light" ? "light" : "dark";

export function showTheme(theme: Theme): void {
  document.documentElement.dataset.theme = theme;
  desktop?.theme(theme);
}

export function setTheme(theme: Theme): void {
  localStorage.setItem(THEME_KEY, theme);
  showTheme(theme);
}

export function useDismiss(
  open: boolean,
  box: RefObject<HTMLElement | null>,
  close: () => void,
): void {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent): void => {
      if (!box.current?.contains(event.target as Node)) latest.current();
    };
    const onEscape = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      latest.current();
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onEscape, true);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onEscape, true);
    };
  }, [open, box]);
}

export function usePoll(task: () => unknown, periodMs: number): void {
  const latest = useRef(task);
  latest.current = task;
  useEffect(() => {
    if (!periodMs) return;
    return startPollLoop({
      task: () => latest.current(),
      periodMs,
      isHidden: () => document.hidden,
    });
  }, [periodMs]);
}

export const CARD_POLL_MS = 2000;

export type CardProps = { onToggle: (event: SyntheticEvent<HTMLDetailsElement>) => void };

export function useOpen(): { open: boolean; props: CardProps } {
  const [open, setOpen] = useState(false);
  const props = useMemo<CardProps>(
    () => ({
      onToggle: (event: SyntheticEvent<HTMLDetailsElement>): void =>
        setOpen(event.currentTarget.open),
    }),
    [],
  );
  return useMemo(() => ({ open, props }), [open, props]);
}

export type Resource<T> = {
  data: T | null;
  error: string;
  gone: boolean;
  loading: boolean;
  load: () => Promise<void>;
};

export function useCard<T>(url: string): Resource<T> & { props: CardProps } {
  const card = useOpen();
  return { props: card.props, ...useResource<T>(url, card.open ? CARD_POLL_MS : 0) };
}

export function useResource<T>(url: string | null, periodMs = 0): Resource<T> {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [gone, setGone] = useState(false);
  const load = useCallback(async (): Promise<void> => {
    if (url === null) return;
    const reply = await request<T>(url);
    if (reply.ok) {
      setData(reply.body);
      setError("");
      setGone(false);
    } else {
      const unavailable = reply.status === HTTP_FORBIDDEN || reply.status === HTTP_NOT_FOUND;
      setGone(unavailable);
      setError(unavailable ? "This server does not offer this." : reply.error);
    }
  }, [url]);
  useEffect(() => void load(), [load]);
  usePoll(load, periodMs);
  return useMemo(
    () => ({ data, error, gone, loading: data === null && !error, load }),
    [data, error, gone, load],
  );
}

type TabStatusProps = { error: string; loading: boolean; reply: string };

export function TabStatus({ error, loading, reply }: TabStatusProps): ReactNode {
  return (
    <>
      {error && (
        <p className="tab-reply" role="alert">
          {error}
        </p>
      )}
      {loading && (
        <p className="tab-reply" role="status">
          Loading…
        </p>
      )}
      {reply && (
        <p className="tab-reply" role="status">
          {linkify(reply)}
        </p>
      )}
    </>
  );
}

export function useLock(lockMs = DEFAULT_LOCK_MS): readonly [boolean, () => void] {
  const [locked, setLocked] = useState(false);
  const timer = useRef(0);
  useEffect(() => (): void => clearTimeout(timer.current), []);
  const lock = useCallback((): void => {
    setLocked(true);
    clearTimeout(timer.current);
    timer.current = window.setTimeout(() => setLocked(false), lockMs);
  }, [lockMs]);
  return [locked, lock] as const;
}

export type CardAction = {
  busy: string;
  reply: string;
  run: (command: string, key?: string) => Promise<boolean>;
  label: (key: string, text: string) => string;
};

export function useRun(url: string, reload: () => void): CardAction {
  const [busy, setBusy] = useState("");
  const [reply, setReply] = useState("");
  const run = async (command: string, key = command): Promise<boolean> => {
    if (busy) return false;
    setBusy(key);
    const answer = await post<Partial<AreaReply>>(url, { command });
    setReply(answer.ok ? String(answer.body.reply ?? "") : answer.error);
    setBusy("");
    reload();
    return answer.ok && answer.body.ok !== false;
  };
  const label = (key: string, text: string): string => (busy === key ? "working…" : text);
  return { busy, reply, run, label };
}

type ListKeys = { previous: string; next: string };

type ListStep = { key: string; keys: ListKeys; position: number; count: number };

function indexAfterKey({ key, keys, position, count }: ListStep): number | null {
  const targets: Record<string, number> = {
    [keys.next]: position + 1,
    [keys.previous]: position - 1,
    Home: 0,
    End: count - 1,
  };
  return Object.hasOwn(targets, key) ? (targets[key] + count) % count : null;
}

export type TablistProps = {
  ref: RefObject<HTMLDivElement | null>;
  onKeyDown: (event: ReactKeyboardEvent<HTMLDivElement>) => void;
};

export function useTablist<T extends string>(
  ids: readonly T[],
  current: T,
  select: (id: T) => void,
  domId: (id: T) => string,
): TablistProps {
  const ref = useRef<HTMLDivElement>(null);
  const onKeyDown = (event: ReactKeyboardEvent<HTMLDivElement>): void => {
    const target = indexAfterKey({
      key: event.key,
      keys: { previous: "ArrowLeft", next: "ArrowRight" },
      position: ids.indexOf(current),
      count: ids.length,
    });
    if (target === null) return;
    event.preventDefault();
    const next = ids[target];
    select(next);
    ref.current?.querySelector<HTMLElement>(`[id="${domId(next)}"]`)?.focus();
  };
  return { ref, onKeyDown };
}

export type MenuKeys = {
  ref: RefObject<HTMLDivElement | null>;
  onKeyDown: (event: ReactKeyboardEvent<HTMLElement>) => void;
};

export function useMenuKeys(open: boolean, leave: () => void): MenuKeys {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (open) ref.current?.querySelector<HTMLElement>(MENU_ITEMS)?.focus();
  }, [open]);
  const onKeyDown = (event: ReactKeyboardEvent<HTMLElement>): void => {
    if (event.key === "Tab") {
      leave();
      return;
    }
    const items = Array.from(ref.current?.querySelectorAll<HTMLElement>(MENU_ITEMS) ?? []);
    const target = indexAfterKey({
      key: event.key,
      keys: { previous: "ArrowUp", next: "ArrowDown" },
      position: items.indexOf(document.activeElement as HTMLElement),
      count: items.length,
    });
    if (target === null) return;
    event.preventDefault();
    items[target]?.focus();
  };
  return { ref, onKeyDown };
}
