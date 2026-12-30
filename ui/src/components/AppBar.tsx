import type { ReactNode } from "react";
import type { AppModel } from "../useAppModel";
import Bell from "./Bell.tsx";
import Memory from "./Memory.tsx";
import Search from "./Search.tsx";
import TopBar from "./TopBar.tsx";

export default function AppBar({ app }: { app: AppModel }): ReactNode {
  const { workspace, settings, middle, layout, tasks } = app;
  const { feed, channel, panes, side, nav, connections } = workspace;
  const { ping } = settings;
  return (
    <TopBar
      panes={panes}
      side={side.open}
      onSide={side.toggle}
      back={nav.back}
      forward={nav.forward}
      office={channel ? null : { isOn: middle.officeOn, toggle: middle.toggleOffice }}
      tools={layout.tools}
      search={
        <Search
          chats={feed.chats}
          features={feed.features}
          open={nav.openHit}
          openRequest={ping?.target === "search" ? ping : null}
        />
      }
    >
      {!channel && <Memory ping={ping?.target === "memory" ? ping : null} />}
      <Bell
        notes={feed.notes}
        features={feed.features}
        slips={feed.slips}
        selected={nav.selected}
        onChat={nav.setSelected}
        onSlip={tasks.openSlip}
        connections={connections}
        setSheet={settings.setSheet}
        ended={feed.turns.ended}
        titles={app.titles}
        ready={feed.ready}
      />
    </TopBar>
  );
}
