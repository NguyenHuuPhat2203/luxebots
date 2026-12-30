import { useCallback, useMemo, useState } from "react";
import { desktop } from "./desktop";
import type { Spot } from "./file_tree";
import { CHAT } from "./middle_tabs";
import { startAddress, storeKey } from "./preview_address";
import { useCtrlKey } from "./useCtrlKey";
import type { Workspace } from "./useWorkspace";

export type MiddleColumn = {
  spot: Spot | null;
  openFile: (spot: Spot, loose?: boolean) => void;
  openFigure: (url: string, title?: string) => void;
  openPage: () => void;
  officeOn: boolean;
  toggleOffice: () => void;
  isFinding: boolean;
  find: () => void;
  found: () => void;
};

type Opening = Pick<MiddleColumn, "spot" | "openFile" | "openFigure" | "openPage">;

function useOpening({ tabs, panes, repo, initial }: Workspace): Opening {
  const [spot, setSpot] = useState<Spot | null>(null);
  const { openFile: openTab, openFigure: openFigureTab, openWeb } = tabs;
  const { show: showPane } = panes;
  const openFigure = useCallback(
    (url: string, title?: string): void => {
      openFigureTab(url, title);
      showPane("chat");
    },
    [openFigureTab, showPane],
  );
  const openFile = useCallback(
    (target: Spot, loose = true): void => {
      setSpot({ ...target });
      openTab(target.file, loose);
      showPane("chat");
    },
    [openTab, showPane],
  );
  const openPage = useCallback(
    (): void =>
      openWeb(
        startAddress(
          localStorage.getItem(storeKey(repo)),
          initial?.preview ?? null,
          location.origin,
          !!desktop,
        ),
      ),
    [openWeb, repo, initial],
  );
  return useMemo(
    () => ({ spot, openFile, openFigure, openPage }),
    [spot, openFile, openFigure, openPage],
  );
}

type Finding = Pick<MiddleColumn, "isFinding" | "find" | "found">;

function useFinding({ hasFiles, panes }: Workspace): Finding {
  const [isFinding, setFinding] = useState(false);
  const { show: showPane } = panes;
  const find = useCallback((): void => {
    if (!hasFiles) return;
    setFinding(true);
    showPane("files");
  }, [hasFiles, showPane]);
  const found = useCallback(() => setFinding(false), []);
  return useMemo(() => ({ isFinding, find, found }), [isFinding, find, found]);
}

export function useMiddleColumn(workspace: Workspace): MiddleColumn {
  const { tabs, panes, setFront } = workspace;
  const opening = useOpening(workspace);
  const finding = useFinding(workspace);
  useCtrlKey("p", finding.find);
  const { active, openView } = tabs;
  useCtrlKey("w", () => {
    if (desktop && active !== CHAT) document.getElementById(`mclose-${active}`)?.click();
  });
  const officeOn = active === "office" && panes.visible.has("chat");
  const { show: showPane } = panes;
  const toggleOffice = useCallback((): void => {
    if (officeOn) {
      setFront(CHAT);
      return;
    }
    openView("office");
    showPane("chat");
  }, [officeOn, setFront, openView, showPane]);
  return useMemo(
    () => ({ ...opening, ...finding, officeOn, toggleOffice }),
    [opening, finding, officeOn, toggleOffice],
  );
}
