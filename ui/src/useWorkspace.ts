import { type Dispatch, type SetStateAction, useCallback, useMemo, useState } from "react";
import type { StatusBody } from "../../src/core/wire.ts";
import { TASK_LIST_WIDTH, sideWidth } from "./floating_window";
import { CHAT } from "./middle_tabs";
import type { PaneId } from "./pane_layout";
import { type Feed, useFeed } from "./useFeed";
import { type Nav, useNav } from "./useNav";
import { type PanesApi, usePanes } from "./usePanes";
import { type Side, useSide } from "./useSide";
import { type Status, useStatus } from "./useStatus";
import { useStored } from "./useStored";
import { type Tabs, useTabs } from "./useTabs";

export type Install = {
  initial: StatusBody | null;
  repo: string;
  admin: boolean;
  personal: boolean;
  hasFiles: boolean;
};

type Column = {
  panes: PanesApi;
  side: Side;
  width: number;
  setWidth: Dispatch<SetStateAction<number>>;
  setFront: (id: string) => void;
  show: (id: PaneId) => void;
  nav: Nav;
  tabs: Tabs;
};

export type Workspace = Install &
  Status &
  Column & {
    feed: Feed;
  };

function installOf(initial: StatusBody | null): Install {
  const personal = initial?.user === "";
  return {
    initial,
    repo: initial?.project ?? "",
    admin: initial?.admin ?? true,
    personal,
    hasFiles: personal,
  };
}

const widthOf = (raw: string | null): number => sideWidth(raw ? +raw : TASK_LIST_WIDTH.start);

function useColumn({ repo }: Install): Column {
  const panes = usePanes();
  const [front, setFront] = useState(CHAT);
  const { show: showPane } = panes;
  const show = useCallback(
    (id: PaneId): void => {
      if (id === "chat") setFront(CHAT);
      showPane(id);
    },
    [showPane],
  );
  const side = useSide(panes.narrow);
  const [width, setWidth] = useStored("side-width", widthOf, String);
  const nav = useNav(show, repo);
  const tabs = useTabs(repo, nav.selected, front, setFront);
  return useMemo(
    () => ({ panes, side, width, setWidth, setFront, show, nav, tabs }),
    [panes, side, width, setWidth, show, nav, tabs],
  );
}

export function useWorkspace(
  initial: StatusBody | null,
  onProject: (project: string) => void,
): Workspace {
  const status = useStatus(initial);
  const install = useMemo(() => installOf(initial), [initial]);
  const feed = useFeed(initial, onProject);
  const column = useColumn(install);
  return useMemo(
    () => ({ ...install, ...status, ...column, feed }),
    [install, status, column, feed],
  );
}
