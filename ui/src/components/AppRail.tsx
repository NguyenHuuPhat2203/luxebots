import type { ReactNode } from "react";
import { humanName } from "../format";
import type { AppModel } from "../useAppModel";
import ProjectRail from "./ProjectRail.tsx";
import Sidebar from "./Sidebar.tsx";
import Me from "./UserCorner.tsx";

function appsOf({ workspace, settings }: AppModel): Parameters<typeof Me>[0]["apps"] {
  const { conns } = workspace;
  if (!conns) return conns;
  const { sheet, setSheet } = settings;
  return {
    waiting: Object.values(conns).reduce((count, app) => count + app.requests.length, 0),
    open: sheet === "connections",
    onOpen: () => setSheet(sheet === "connections" ? null : "connections"),
  };
}

function gitToggle({ workspace, git, layout }: AppModel): (() => void) | null {
  if (!workspace.hasFiles) return null;
  return () => {
    git.setGitTab("history");
    if (layout.isGitShown) workspace.panes.toggleTools();
    else workspace.show("git");
  };
}

function corner(app: AppModel): ReactNode {
  const { workspace, settings } = app;
  const { status, initial, side, feed, channel } = workspace;
  const { sheet, setSheet, closeSheet, gear } = settings;
  return (
    <Me
      name={humanName(status?.user ?? "", status?.email ?? "")}
      user={initial?.user ?? ""}
      rate={feed.rate}
      small={!side.open}
      channel={channel}
      apps={appsOf(app)}
      gear={gear}
      updates={!!initial?.updates}
      sheet={sheet !== null}
      onSettings={() => (sheet ? closeSheet() : setSheet("account"))}
    />
  );
}

export default function AppRail({ app }: { app: AppModel }): ReactNode {
  const { workspace, conversation, tasks, layout } = app;
  const { feed, side, nav, personal, channel } = workspace;
  const { fresh } = conversation.view;
  return (
    <>
      <ProjectRail
        me={feed.me}
        waiting={feed.slips.length}
        fresh={fresh}
        onNew={tasks.startTask}
        small={!side.open}
        adds={personal && !channel}
        onGit={gitToggle(app)}
        git={layout.isGitShown}
      >
        <Sidebar
          chats={feed.chats}
          selected={nav.selected}
          fresh={fresh}
          standings={app.standingByChat}
          running={feed.turns.running}
          onSelect={tasks.openChat}
          onDelete={tasks.deleteChat}
        />
      </ProjectRail>
      {corner(app)}
    </>
  );
}
