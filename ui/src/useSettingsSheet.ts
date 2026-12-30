import {
  type Dispatch,
  type RefObject,
  type SetStateAction,
  useCallback,
  useMemo,
  useRef,
  useState,
} from "react";
import { hiddenTabs, type Opens, type SettingsTab } from "./types";
import type { Conversation } from "./useConversation";
import type { Workspace } from "./useWorkspace";

export type SettingsSheet = {
  sheet: SettingsTab | null;
  setSheet: Dispatch<SetStateAction<SettingsTab | null>>;
  closeSheet: () => void;
  ping: { target: "search" | "memory" } | null;
  gear: RefObject<HTMLButtonElement | null>;
  hidden: SettingsTab[];
  open: (panel: Opens, text: string) => void;
};

export function useSettingsSheet(
  { initial, refresh, channel, connections }: Workspace,
  { sending }: Conversation,
): SettingsSheet {
  const [sheet, setSheet] = useState<SettingsTab | null>(null);
  const [ping, setPing] = useState<SettingsSheet["ping"]>(null);
  const gear = useRef<HTMLButtonElement>(null);
  const closeSheet = useCallback((): void => {
    setSheet(null);
    refresh();
    gear.current?.focus();
  }, [refresh]);
  const hidden = useMemo(
    () => hiddenTabs(initial?.admin ?? true, initial?.hasRoutines ?? true),
    [initial],
  );
  const { send } = sending;
  const open = useCallback(
    (panel: Opens, text: string): void => {
      if (panel === "search" || (panel === "memory" && !channel)) {
        setPing({ target: panel });
        return;
      }
      const unavailable = panel === "connections" && !connections;
      if (channel || panel === "memory" || hidden.includes(panel) || unavailable) void send(text);
      else setSheet(panel);
    },
    [channel, hidden, connections, send],
  );
  return useMemo(
    () => ({ sheet, setSheet, closeSheet, ping, gear, hidden, open }),
    [sheet, closeSheet, ping, hidden, open],
  );
}
