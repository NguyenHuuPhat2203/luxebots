import { useEffect, useRef, useState } from "react";
import { desktop } from "./desktop.ts";
import {
  type Alert,
  type AlertEnv,
  alertsOn,
  type EndedTurns,
  newAlerts,
  type Seen,
  whyAlertsUnavailable,
} from "./desktop_alerts.ts";
import type { BellOpen, BellRow } from "./feed.ts";
import { useStored } from "./useStored.ts";

const isStoredOn = (stored: string | null): boolean => stored === "on";
const storedWord = (on: boolean): string => (on ? "on" : "off");

type DesktopAlertsRequest = {
  need: readonly BellRow[];
  ended: EndedTurns;
  titles: Readonly<Record<string, string>>;
  firstListsLoaded: boolean;
  open: (target: BellOpen) => void;
};

export type DesktopAlerts = {
  isOn: boolean;
  blockedReason: string | null;
  toggle: () => Promise<void>;
};

function tryNotify(alerts: readonly Alert[], open: (target: BellOpen) => void): boolean {
  try {
    for (const alert of alerts) {
      const notification = new Notification(alert.head, { body: alert.body, tag: alert.tag });
      notification.onclick = (): void => {
        window.focus();
        desktop?.show();
        open(alert.open);
        notification.close();
      };
    }
    return true;
  } catch {
    return false;
  }
}

export function useDesktopAlerts({
  need,
  ended,
  titles,
  firstListsLoaded,
  open,
}: DesktopAlertsRequest): DesktopAlerts {
  const [isWanted, setWanted] = useStored("alerts", isStoredOn, storedWord);
  const [isBroken, setBroken] = useState(false);
  const [, bumpPermission] = useState(0);
  const env: AlertEnv = {
    permission: typeof Notification === "undefined" ? null : Notification.permission,
    secure: window.isSecureContext,
    broke: isBroken,
  };
  const blockedReason = whyAlertsUnavailable(env);
  const isOn = alertsOn(isWanted, env);
  const memory = useRef<Seen>(null);
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => {
    if (!firstListsLoaded) return;
    const news = newAlerts(need, ended, titles, memory.current);
    memory.current = news.seen;
    if (!isOn || (document.visibilityState === "visible" && document.hasFocus())) return;
    if (!tryNotify(news.raise, (target) => openRef.current(target))) setBroken(true);
  }, [firstListsLoaded, need, ended, titles, isOn]);
  const toggle = async (): Promise<void> => {
    if (isOn) return setWanted(false);
    const permission =
      Notification.permission === "default"
        ? await Notification.requestPermission()
        : Notification.permission;
    bumpPermission((count) => count + 1);
    if (permission !== "granted") return;
    setWanted(true);
  };
  return { isOn, blockedReason, toggle };
}
