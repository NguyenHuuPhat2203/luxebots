import { memo, useEffect, useRef, useState, type RefObject } from "react";
import { ago } from "./ChatList";
import Icon from "./Icon";
import { FEEDS, type Connections, type Feature, type Msg } from "./types";

/** A popover's dismissal: while `open`, a click outside `box` or Escape calls `close` (the
 *  latest one, so it may read fresh state). */
export function useDismiss(open: boolean, box: RefObject<HTMLElement | null>, close: () => void) {
  const latest = useRef(close);
  latest.current = close;
  useEffect(() => {
    if (!open) return;
    const away = (e: Event) => {
      if (e instanceof KeyboardEvent ? e.key === "Escape" : !box.current?.contains(e.target as Node)) latest.current();
    };
    document.addEventListener("pointerdown", away);
    document.addEventListener("keydown", away);
    return () => {
      document.removeEventListener("pointerdown", away);
      document.removeEventListener("keydown", away);
    };
  }, [open, box]);
}

type Note = { id: number; feature_id: string; text: string; at: number };
const isNote = (m: Msg): m is Msg & Note => m.type === "notify" && FEEDS.includes(m.feature_id) && !!m.at && m.id !== undefined;
const SHOWN = 8;
const TABS = [
  ["need", "Needs you"],
  ["info", "For your info"],
  ["done", "Done"],
] as const;
type Tab = (typeof TABS)[number][0];
type Row = { key: string; head: string; sub: string; when: string; fresh: boolean; open: () => void };

/** The bell: one place for what wants the human, whichever chat is open.
 *  - Needs you: gates waiting for an answer (until answered), features that stopped on
 *    their own (until opened once) and strangers waiting for Allow on a chat app (`conns`;
 *    a click opens the Connections panel through `onRequest`).
 *  - For your info: what the inbox and the routines posted, unread until this tab has been
 *    looked at or their chat is the one on screen.
 *  - Done: the same things afterwards, and the features that were deployed.
 *  The number counts the first two. In the page only: nothing is raised on the host. */
function Bell(p: {
  subscribe: (fn: (m: Msg) => void) => () => void;
  features: Feature[];
  selected: string;
  onChat: (chat: string) => void;
  onGate: (f: Feature) => void;
  conns: Connections | null;
  onRequest: (open: boolean) => void; // the Connections panel's setter: stable, so memo holds
}) {
  const [notes, setNotes] = useState<Note[]>([]);
  const [seen, setSeen] = useState(() => Number(localStorage.getItem("bell") ?? 0)); // `at` of the last note read
  const [acked, setAcked] = useState<string[]>(() => JSON.parse(localStorage.getItem("bell-ack") ?? "[]")); // stopped features opened once
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<Tab>("need");
  const box = useRef<HTMLDivElement>(null);
  const last = notes.reduce((a, n) => Math.max(a, n.at), 0);

  useEffect(() => {
    for (const feed of FEEDS)
      fetch(`/api/log?channel=${encodeURIComponent(feed)}`).then(async (r) => {
        if (!r.ok) return;
        const hist = ((await r.json()) as Msg[]).filter(isNote);
        setNotes((live) => [...hist, ...live.filter((n) => !hist.some((h) => h.id === n.id))].sort((a, b) => a.at - b.at));
      });
    return p.subscribe((m) => {
      if (m.type === "reset" && FEEDS.includes(m.feature_id)) setNotes((prev) => prev.filter((n) => n.feature_id !== m.feature_id));
      else if (isNote(m)) setNotes((prev) => (prev.some((n) => n.id === m.id) ? prev : [...prev, m]));
    });
  }, [p.subscribe]);

  const read = () => {
    setSeen(last);
    localStorage.setItem("bell", String(last));
  };
  const reading = (open && tab === "info") || FEEDS.includes(p.selected);
  const looked = useRef(false); // the info tab was on screen while the list was open
  useEffect(() => {
    if (open && tab === "info") looked.current = true;
    if (FEEDS.includes(p.selected) && last > seen) read();
  }, [reading, last]); // eslint-disable-line react-hooks/exhaustive-deps
  const close = () => {
    setOpen(false);
    if (looked.current) read();
    looked.current = false;
  };
  useDismiss(open, box, close);

  const name = (f: Feature) => [f.title, f.id, f.waiting?.task_id].filter(Boolean).join(" · ");
  const chat = (f: Feature) => () => f.chat !== null && p.onChat(f.chat);
  const gate = (f: Feature): Row => ({ key: f.id, head: `Waiting for you: the ${f.waiting!.gate} gate`, sub: name(f), when: "gate", fresh: true, open: () => p.onGate(f) });
  const stopped = (f: Feature, fresh: boolean): Row => ({
    key: f.id,
    head: `Stopped: ${f.halted}`,
    sub: name(f),
    when: "stopped",
    fresh,
    open: () => {
      const next = [...new Set([...acked, f.id])];
      setAcked(next);
      localStorage.setItem("bell-ack", JSON.stringify(next));
      chat(f)();
    },
  });
  const note = (n: Note, fresh: boolean): Row => {
    const [head, sub = ""] = n.text.split("\n");
    return { key: "n" + n.id, head, sub: sub.replace(/^[•\s]+/, ""), when: ago(n.at), fresh, open: () => p.onChat(n.feature_id) };
  };
  const requests = Object.values(p.conns ?? {}).flatMap((s) =>
    s.requests.map((r): Row => ({
      key: `r:${s.app}:${r.id}`,
      head: `${r.name} wants to chat on ${s.app === "telegram" ? "Telegram" : "Discord"}`,
      sub: r.text,
      when: ago(r.at),
      fresh: true,
      open: () => p.onRequest(true),
    })),
  );
  const halted = p.features.filter((f) => f.state === "halted");
  const rows: Record<Tab, Row[]> = {
    need: [...p.features.filter((f) => f.waiting).map(gate), ...requests, ...halted.filter((f) => !acked.includes(f.id)).map((f) => stopped(f, true))],
    info: notes.filter((n) => n.at > seen).reverse().map((n) => note(n, true)),
    done: [
      ...notes.filter((n) => n.at <= seen).slice(-SHOWN).reverse().map((n) => note(n, false)),
      ...halted.filter((f) => acked.includes(f.id)).map((f) => stopped(f, false)),
      ...p.features.filter((f) => f.state === "deployed").slice(-SHOWN).reverse()
        .map((f): Row => ({ key: f.id, head: `Deployed: ${f.title}`, sub: `feature ${f.id} · $${f.cost_usd.toFixed(2)}`, when: "done", fresh: false, open: chat(f) })),
    ],
  };
  const unread = rows.need.length + rows.info.length;
  const empty = { need: "Nothing is waiting for you.", info: "Nothing new. Mail and routine reports show up here.", done: "Nothing yet." };

  return (
    <div className="bell" ref={box}>
      <button
        title="Notifications"
        aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"}
        aria-expanded={open}
        onClick={() => {
          if (open) return close();
          setTab(rows.need.length || !rows.info.length ? "need" : "info");
          setOpen(true);
        }}
      >
        <Icon name="bell" />
        {unread > 0 && <b>{unread > 9 ? "9+" : unread}</b>}
      </button>
      {open && (
        <div className="bell-pop">
          <div className="bell-tabs" role="tablist">
            {TABS.map(([id, label]) => (
              <button key={id} role="tab" aria-selected={tab === id} onClick={() => setTab(id)}>
                {label}
                {id !== "done" && rows[id].length > 0 && <b>{rows[id].length}</b>}
              </button>
            ))}
          </div>
          <ul className="bell-list">
            {rows[tab].length === 0 && <li className="none">{empty[tab]}</li>}
            {rows[tab].map((r) => (
              <li key={r.key} className={r.fresh ? "new" : undefined}>
                <button
                  onClick={() => {
                    close();
                    r.open();
                  }}
                >
                  <span>{r.head}</span>
                  {r.sub && <small>{r.sub}</small>}
                  <time>{r.when}</time>
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}
export default memo(Bell);
