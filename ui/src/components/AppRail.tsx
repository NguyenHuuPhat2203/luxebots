import type { ReactNode } from "react";
import { humanName } from "../format";
import type { AppModel } from "../useAppModel";
import ProjectRail from "./ProjectRail.tsx";
import Sidebar from "./Sidebar.tsx";
import Me from "./UserCorner.tsx";

function appsOf({ workspace, settings }: AppModel): Parameters<typeof Me>[0]["apps"] {
  const { connections } = workspace;
  if (!connections) return connections;
  const { sheet, setSheet } = settings;
  return {
    waiting: Object.values(connections).reduce((count, app) => count + app.requests.length, 0),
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
      signedInUser={initial?.user ?? ""}
      rate={feed.rate}
      isCollapsed={!side.open}
      isChannel={channel}
      apps={appsOf(app)}
      gear={gear}
      hasUpdate={!!initial?.hasUpdates}
      isSheetOpen={sheet !== null}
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
        access={feed.access}
        waitingCount={feed.slips.length}
        isNewTask={fresh}
        onNew={tasks.startTask}
        isFolded={!side.open}
        canAddProjects={personal && !channel}
        onGit={gitToggle(app)}
        isGitShown={layout.isGitShown}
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
