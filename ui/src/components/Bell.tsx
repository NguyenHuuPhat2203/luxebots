import { memo, useCallback, useEffect, useId, useRef, useState } from "react";
import {
  type AlertEnv,
  alertsOn,
  type EndedTurns,
  newAlerts,
  whyAlertsUnavailable,
  type Seen,
} from "../desktop_alerts.ts";
import { ack, type BellOpen, type BellTab, bellRows, type BellItem, readAcked } from "../feed.ts";
import Icon from "./Icon.tsx";
import { timeAgo, useDismiss, useTablist } from "../shared.tsx";
import type { Connections, FeatureSummary, SlipMessage } from "../../../src/core/wire.ts";
import { desktop } from "../desktop.ts";
import { FEEDS, type SettingsTab as SheetTab } from "../types.ts";
import { useStored } from "../useStored.ts";

const isOn = (raw: string | null) => raw === "on";
const onOff = (on: boolean) => (on ? "on" : "off");

const TABS = [
  ["need", "Needs you"],
  ["info", "For your info"],
  ["done", "Done"],
] as const;
const TAB_IDS = TABS.map(([id]) => id);
const EMPTY: Record<BellTab, string> = {
  need: "Nothing is waiting for you.",
  info: "Nothing new. Mail and routine reports show up here.",
  done: "Nothing yet.",
};

/** The bell: one place for what wants the human, whichever chat is open. What each tab lists is `bellRows`:
 *  - Needs you: slips waiting for an answer (a gate, the changes of a chat, a tool call; one row each, until answered), features that stopped on
 *    their own (until opened once) and strangers waiting for Allow on a chat app (`conns`;
 *    a click opens the Connections tab of Settings through `setSheet`).
 *  - For your info: what the inbox and the routines posted (`notes`, dated, oldest first), unread until this tab has
 *    been looked at or their chat is the one on screen.
 *  - Done: the same things afterwards, and the features that were deployed.
 *  The number counts the first two. Desktop alerts (off until turned on, see `newAlerts`) raise a new "Needs you" row or
 *  a finished turn as a browser notification, only while the page is hidden or unfocused.
 *  Bell keeps what was read (`seen`, `acked`, in `localStorage`) and draws the rows. */
function Bell(p: {
  notes: BellItem[];
  features: FeatureSummary[];
  slips: SlipMessage[];
  selected: string;
  onChat: (chat: string) => void;
  onSlip: (id: string, chat: string | null) => void;
  conns: Connections | null;
  setSheet: (tab: SheetTab) => void; // the Settings sheet's setter: stable, so memo holds
  ended: EndedTurns; // how each chat's last turns ended
  titles: Record<string, string>; // chat id → title (stable between changes, so memo holds)
  ready: boolean; // the first lists of features and slips have come back
}) {
  const { notes } = p;
  const [seen, setSeen] = useStored("bell", (raw) => Number(raw ?? 0), String); // `at` of the last note read
  const [acked, setAcked] = useStored("bell-ack", readAcked, JSON.stringify); // stopped features opened once
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<BellTab>("need");
  const box = useRef<HTMLDivElement>(null);
  const ids = useId();
  const last = notes.reduce((a, n) => Math.max(a, n.at), 0);

  const read = useCallback(() => {
    setSeen(last);
  }, [last, setSeen]);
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

  const go = (to: BellOpen) => {
    if (to.kind === "slip") return p.onSlip(to.id, to.chat);
    if (to.kind === "connections") return p.setSheet("connections");
    if (to.ack) setAcked(ack(acked, to.ack));
    if (to.chat !== null) p.onChat(to.chat);
  };
  const rows = bellRows({
    features: p.features,
    slips: p.slips,
    notes,
    conns: p.conns,
    seen,
    acked,
  });
  const unread = rows.need.length + rows.info.length;
  const tabId = (id: BellTab) => `${ids}-tab-${id}`;

  // Desktop alerts: off until the human turns them on (and the browser lets them); only raised when the page is not looked at.
  const [stored, setStored] = useStored("alerts", isOn, onOff);
  const [broke, setBroke] = useState(false); // a `new Notification` threw (Android Chrome): no alerts on this page
  const [, setPerm] = useState(0); // redraw when the permission changes
  const env: AlertEnv = {
    permission: typeof Notification === "undefined" ? null : Notification.permission,
    secure: window.isSecureContext,
    broke,
  };
  const why = whyAlertsUnavailable(env);
  const on = alertsOn(stored, env);
  const memory = useRef<Seen>(null);
  const goNow = useRef(go);
  goNow.current = go;
  useEffect(() => {
    if (!p.ready) return; // the first lists are not in yet: what is waiting at load is not news
    const r = newAlerts(rows.need, p.ended, p.titles, memory.current);
    memory.current = r.seen;
    if (!on || (document.visibilityState === "visible" && document.hasFocus())) return;
    try {
      for (const a of r.raise) {
        const n = new Notification(a.head, { body: a.body, tag: a.tag });
        n.onclick = () => {
          window.focus();
          desktop?.show(); // a page cannot open the closed window of the desktop app
          goNow.current(a.open);
          n.close();
        };
      }
    } catch {
      setBroke(true); // an effect that throws blanks the app
    }
  });
  const toggle = async () => {
    if (on) return setStored(false);
    const perm =
      Notification.permission === "default"
        ? await Notification.requestPermission()
        : Notification.permission;
    setPerm((n) => n + 1);
    if (perm !== "granted") return;
    setStored(true);
  };
  const tabs = useTablist(TAB_IDS, tab, setTab, tabId);

  return (
    <div className="pop" ref={box}>
      <button
        type="button"
        className="ib named"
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
        <span>Notifications</span>
        {unread > 0 && <b className="badge">{unread > 9 ? "9+" : unread}</b>}
      </button>
      {open && (
        <div className="pop-panel">
          <div className="bell-tabs" role="tablist" {...tabs}>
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
              {rows[tab].length === 0 && <li className="none">{EMPTY[tab]}</li>}
              {rows[tab].map((r) => (
                <li key={r.key} className={r.fresh ? "new" : undefined}>
                  <button
                    type="button"
                    onClick={() => {
                      close();
                      go(r.open);
                    }}
                  >
                    <span>{r.head}</span>
                    {r.sub && <small>{r.sub}</small>}
                    <time>{typeof r.when === "number" ? timeAgo(r.when) : r.when}</time>
                  </button>
                </li>
              ))}
            </ul>
          </div>
          <div className="pop-foot">
            <button
              type="button"
              aria-pressed={on}
              disabled={why !== null}
              title={why ?? undefined}
              onClick={toggle}
            >
              Desktop alerts: {on ? "on" : "off"}
            </button>
            {why && <small>{why}</small>}
          </div>
        </div>
      )}
    </div>
  );
}
export default memo(Bell);
