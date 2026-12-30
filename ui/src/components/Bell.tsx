import {
  memo,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import type { Connections, FeatureSummary, SlipMessage } from "../../../src/core/wire.ts";
import type { EndedTurns } from "../desktop_alerts.ts";
import {
  withAcked,
  type BellItem,
  type BellOpen,
  type BellRow,
  type BellTab,
  bellRows,
  readAcked,
} from "../feed.ts";
import { timeAgo, useDismiss, useTablist } from "../shared.tsx";
import { FEEDS, type SettingsTab } from "../types.ts";
import { type DesktopAlerts, useDesktopAlerts } from "../useDesktopAlerts.ts";
import { useStored } from "../useStored.ts";
import Icon from "./Icon.tsx";

const TABS: readonly { id: BellTab; label: string }[] = [
  { id: "need", label: "Needs you" },
  { id: "info", label: "For your info" },
  { id: "done", label: "Done" },
];
const TAB_IDS: readonly BellTab[] = TABS.map((tab) => tab.id);
const EMPTY_TEXT: Record<BellTab, string> = {
  need: "Nothing is waiting for you.",
  info: "Nothing new. Mail and routine reports show up here.",
  done: "Nothing yet.",
};
const MAX_BADGE_COUNT = 9;

type BellProps = {
  notes: BellItem[];
  features: FeatureSummary[];
  slips: SlipMessage[];
  selected: string;
  onChat: (chat: string) => void;
  onSlip: (id: string, chat: string | null) => void;
  connections: Connections | null;
  setSheet: (tab: SettingsTab) => void;
  ended: EndedTurns;
  titles: Record<string, string>;
  ready: boolean;
};

type ReadMarks = {
  seen: number;
  acked: readonly string[];
  setAcked: (keys: string[]) => void;
};

function useReadMarks(): ReadMarks & { markRead: (readAt: number) => void } {
  const [seen, markRead] = useStored("bell", (stored) => Number(stored ?? 0), String);
  const [acked, setAcked] = useStored("bell-ack", readAcked, JSON.stringify);
  return { seen, markRead, acked, setAcked };
}

type Panel = {
  isOpen: boolean;
  tab: BellTab;
  setTab: (tab: BellTab) => void;
  openOn: (tab: BellTab) => void;
  close: () => void;
};

type PanelRequest = {
  newestNoteAt: number;
  selected: string;
  seen: number;
  markRead: (readAt: number) => void;
};

function usePanel({ newestNoteAt, selected, seen, markRead }: PanelRequest): Panel {
  const [isOpen, setOpen] = useState(false);
  const [tab, setTab] = useState<BellTab>("need");
  const markNotesRead = useCallback((): void => markRead(newestNoteAt), [newestNoteAt, markRead]);
  const infoTabSeen = useRef(false);
  useEffect(() => {
    if (isOpen && tab === "info") infoTabSeen.current = true;
    if (FEEDS.includes(selected) && newestNoteAt > seen) markNotesRead();
  }, [isOpen, tab, selected, newestNoteAt, seen, markNotesRead]);
  const close = (): void => {
    setOpen(false);
    if (infoTabSeen.current) markNotesRead();
    infoTabSeen.current = false;
  };
  const openOn = (first: BellTab): void => {
    setTab(first);
    setOpen(true);
  };
  return { isOpen, tab, setTab, openOn, close };
}

type TargetHandlers = Pick<BellProps, "onSlip" | "onChat" | "setSheet"> & ReadMarks;

function openTarget(
  target: BellOpen,
  { onSlip, onChat, setSheet, acked, setAcked }: TargetHandlers,
): void {
  if (target.kind === "slip") onSlip(target.id, target.chat);
  else if (target.kind === "connections") setSheet("connections");
  else {
    if (target.ack) setAcked(withAcked(acked, target.ack));
    if (target.chat !== null) onChat(target.chat);
  }
}

function Bell({
  notes,
  features,
  slips,
  selected,
  onChat,
  onSlip,
  connections,
  setSheet,
  ended,
  titles,
  ready,
}: BellProps): ReactNode {
  const { seen, markRead: markReadAt, acked, setAcked } = useReadMarks();
  const box = useRef<HTMLDivElement>(null);
  const newestNoteAt = notes.reduce((newest, note) => Math.max(newest, note.at), 0);
  const panel = usePanel({ newestNoteAt, selected, seen, markRead: markReadAt });
  useDismiss(panel.isOpen, box, panel.close);
  const rows = useMemo(
    () => bellRows({ features, slips, notes, connections, seen, acked }),
    [features, slips, notes, connections, seen, acked],
  );
  const open = (target: BellOpen): void =>
    openTarget(target, { onSlip, onChat, setSheet, seen, acked, setAcked });
  const alerts = useDesktopAlerts({
    need: rows.need,
    ended,
    titles,
    firstListsLoaded: ready,
    open,
  });
  const unread = rows.need.length + rows.info.length;

  return (
    <div className="popover" ref={box}>
      <button
        type="button"
        className="icon-button named"
        title="Notifications"
        aria-label={unread ? `Notifications, ${unread} unread` : "Notifications"}
        aria-expanded={panel.isOpen}
        onClick={(): void => {
          if (panel.isOpen) panel.close();
          else panel.openOn(rows.need.length || !rows.info.length ? "need" : "info");
        }}
      >
        <Icon name="bell" />
        <span>Notifications</span>
        {unread > 0 && (
          <b className="badge">{unread > MAX_BADGE_COUNT ? `${MAX_BADGE_COUNT}+` : unread}</b>
        )}
      </button>
      {panel.isOpen && (
        <BellPanel
          rows={rows}
          panel={panel}
          alerts={alerts}
          onPick={(target: BellOpen): void => {
            panel.close();
            open(target);
          }}
        />
      )}
    </div>
  );
}

type BellPanelProps = {
  rows: Record<BellTab, BellRow[]>;
  panel: Panel;
  alerts: DesktopAlerts;
  onPick: (target: BellOpen) => void;
};

function BellPanel({ rows, panel, alerts, onPick }: BellPanelProps): ReactNode {
  const ids = useId();
  const { tab, setTab } = panel;
  const tabId = (id: BellTab): string => `${ids}-tab-${id}`;
  const tabList = useTablist(TAB_IDS, tab, setTab, tabId);
  const { blockedReason, isOn, toggle } = alerts;
  return (
    <div className="popover-panel">
      <div className="bell-tabs" role="tablist" {...tabList}>
        {TABS.map(({ id, label }) => (
          <button
            type="button"
            key={id}
            id={tabId(id)}
            role="tab"
            aria-selected={tab === id}
            aria-controls={`${ids}-panel`}
            tabIndex={tab === id ? 0 : -1}
            onClick={(): void => setTab(id)}
          >
            {label}
            {id !== "done" && rows[id].length > 0 && <b>{rows[id].length}</b>}
          </button>
        ))}
      </div>
      <div id={`${ids}-panel`} role="tabpanel" aria-labelledby={tabId(tab)}>
        <ul className="popover-list">
          {rows[tab].length === 0 && <li className="none">{EMPTY_TEXT[tab]}</li>}
          {rows[tab].map((row) => (
            <li key={row.key} className={row.fresh ? "new" : undefined}>
              <button type="button" onClick={(): void => onPick(row.open)}>
                <span>{row.head}</span>
                {row.sub && <small>{row.sub}</small>}
                <time>{typeof row.when === "number" ? timeAgo(row.when) : row.when}</time>
              </button>
            </li>
          ))}
        </ul>
      </div>
      <div className="popover-foot">
        <button
          type="button"
          aria-pressed={isOn}
          disabled={blockedReason !== null}
          title={blockedReason ?? undefined}
          onClick={toggle}
        >
          Desktop alerts: {isOn ? "on" : "off"}
        </button>
        {blockedReason && <small>{blockedReason}</small>}
      </div>
    </div>
  );
}

export default memo(Bell);
