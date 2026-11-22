import { memo, useCallback, useEffect, useId, useRef, useState } from "react";
import type { Note } from "./feed";
import Icon from "./Icon";
import { ago, useDismiss } from "./shared";
import type { Connections, FeatureSummary } from "../../src/wire.ts";
import { FEEDS, type Tab as SheetTab } from "./types";

const SHOWN = 8;
const TABS = [
  ["need", "Needs you"],
  ["info", "For your info"],
  ["done", "Done"],
] as const;
type Tab = (typeof TABS)[number][0];
type Row = {
  key: string;
  head: string;
  sub: string;
  when: string;
  fresh: boolean;
  open: () => void;
};

/** The bell: one place for what wants the human, whichever chat is open.
 *  - Needs you: gates waiting for an answer (until answered), features that stopped on
 *    their own (until opened once) and strangers waiting for Allow on a chat app (`conns`;
 *    a click opens the Connections tab of Settings through `setSheet`).
 *  - For your info: what the inbox and the routines posted (`notes`, dated, oldest first), unread until this tab has
 *    been looked at or their chat is the one on screen.
 *  - Done: the same things afterwards, and the features that were deployed.
 *  The number counts the first two. In the page only: nothing is raised on the host. */
function Bell(p: {
  notes: Note[];
  features: FeatureSummary[];
  selected: string;
  onChat: (chat: string) => void;
  onGate: (f: FeatureSummary) => void;
  conns: Connections | null;
  setSheet: (tab: SheetTab) => void; // the Settings sheet's setter: stable, so memo holds
}) {
  const { notes } = p;
  const [seen, setSeen] = useState(() => Number(localStorage.getItem("bell") ?? 0)); // `at` of the last note read
  const [acked, setAcked] = useState<string[]>(() =>
    JSON.parse(localStorage.getItem("bell-ack") ?? "[]"),
  ); // stopped features opened once
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<Tab>("need");
  const box = useRef<HTMLDivElement>(null);
  const ids = useId();
  const last = notes.reduce((a, n) => Math.max(a, n.at), 0);

  const read = useCallback(() => {
    setSeen(last);
    localStorage.setItem("bell", String(last));
  }, [last]);
  const looked = useRef(false); // the info tab was on screen while the list was open
  useEffect(() => {
    if (open && tab === "info") looked.current = true;
    if (FEEDS.includes(p.selected) && last > seen) read();
  }, [open, tab, p.selected, last, seen, read]);
  const close = () => {
    setOpen(false);
    if (looked.current) read();
    looked.current = false;
  };
  useDismiss(open, box, close);

  const name = (f: FeatureSummary) =>
    [f.title, f.id, f.waiting?.task_id].filter(Boolean).join(" · ");
  const chat = (f: FeatureSummary) => () => f.chat !== null && p.onChat(f.chat);
  const gate = (f: FeatureSummary): Row => ({
    key: f.id,
    head: `Waiting for you: the ${f.waiting?.gate} gate`,
    sub: name(f),
    when: "gate",
    fresh: true,
    open: () => p.onGate(f),
  });
  const stopped = (f: FeatureSummary, fresh: boolean): Row => ({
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
    return {
      key: `n${n.id}`,
      head,
      sub: sub.replace(/^[•\s]+/, ""),
      when: ago(n.at),
      fresh,
      open: () => p.onChat(n.feature_id),
    };
  };
  const requests = Object.values(p.conns ?? {}).flatMap((s) =>
    s.requests.map(
      (r): Row => ({
        key: `r:${s.app}:${r.id}`,
        head: `${r.name} wants to chat on ${s.label}`,
        sub: r.text,
        when: ago(r.at),
        fresh: true,
        open: () => p.setSheet("connections"),
      }),
    ),
  );
  const halted = p.features.filter((f) => f.state === "halted");
  const rows: Record<Tab, Row[]> = {
    need: [
      ...p.features.filter((f) => f.waiting).map(gate),
      ...requests,
      ...halted.filter((f) => !acked.includes(f.id)).map((f) => stopped(f, true)),
    ],
    info: notes
      .filter((n) => n.at > seen)
      .reverse()
      .map((n) => note(n, true)),
    done: [
      ...notes
        .filter((n) => n.at <= seen)
        .slice(-SHOWN)
        .reverse()
        .map((n) => note(n, false)),
      ...halted.filter((f) => acked.includes(f.id)).map((f) => stopped(f, false)),
      ...p.features
        .filter((f) => f.state === "deployed")
        .slice(-SHOWN)
        .reverse()
        .map(
          (f): Row => ({
            key: f.id,
            head: `Deployed: ${f.title}`,
            sub: `feature ${f.id} · $${f.cost_usd.toFixed(2)}`,
            when: "done",
            fresh: false,
            open: chat(f),
          }),
        ),
    ],
  };
  const unread = rows.need.length + rows.info.length;
  const empty = {
    need: "Nothing is waiting for you.",
    info: "Nothing new. Mail and routine reports show up here.",
    done: "Nothing yet.",
  };
  const tabId = (id: Tab) => `${ids}-tab-${id}`;
  // arrow keys, Home and End move between the tabs (the tablist pattern); the tab chosen takes focus
  const moveTab = (key: string) => {
    const at = TABS.findIndex(([id]) => id === tab);
    const to =
      key === "ArrowRight"
        ? at + 1
        : key === "ArrowLeft"
          ? at - 1
          : key === "Home"
            ? 0
            : key === "End"
              ? TABS.length - 1
              : null;
    if (to === null) return false;
    const next = TABS[(to + TABS.length) % TABS.length][0];
    setTab(next);
    box.current?.querySelector<HTMLElement>(`[id="${tabId(next)}"]`)?.focus();
    return true;
  };

  return (
    <div className="pop" ref={box}>
      <button
        type="button"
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
        <div className="pop-panel">
          <div
            className="bell-tabs"
            role="tablist"
            onKeyDown={(e) => moveTab(e.key) && e.preventDefault()}
          >
            {TABS.map(([id, label]) => (
              <button
                type="button"
                key={id}
                id={tabId(id)}
                role="tab"
                aria-selected={tab === id}
                aria-controls={`${ids}-panel`}
                tabIndex={tab === id ? 0 : -1}
                onClick={() => setTab(id)}
              >
                {label}
                {id !== "done" && rows[id].length > 0 && <b>{rows[id].length}</b>}
              </button>
            ))}
          </div>
          <div id={`${ids}-panel`} role="tabpanel" aria-labelledby={tabId(tab)}>
            <ul className="pop-list">
              {rows[tab].length === 0 && <li className="none">{empty[tab]}</li>}
              {rows[tab].map((r) => (
                <li key={r.key} className={r.fresh ? "new" : undefined}>
                  <button
                    type="button"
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
        </div>
      )}
    </div>
  );
}
export default memo(Bell);
