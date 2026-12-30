import { type Dispatch, type SetStateAction, useCallback, useMemo, useState } from "react";
import type { Connections, StatusBody } from "../../src/core/wire.ts";
import { desktop } from "./desktop";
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
  channel: boolean;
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
    connections: Connections | null;
  };

function installOf(initial: StatusBody | null): Install {
  const channel = !desktop && (initial?.isDesktopApp ?? false);
  const personal = initial?.user === "";
  return {
    initial,
    repo: initial?.project ?? "",
    channel,
    admin: initial?.admin ?? true,
    personal,
    hasFiles: personal && !channel,
  };
}

const widthOf = (raw: string | null): number => sideWidth(raw ? +raw : TASK_LIST_WIDTH.start);

function useColumn({ channel, repo }: Install): Column {
  const panes = usePanes(channel);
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
  const connections = install.channel ? null : feed.connections;
  return useMemo(
    () => ({ ...install, ...status, ...column, feed, connections }),
    [install, status, column, feed, connections],
  );
}
