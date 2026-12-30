import type { CSSProperties, ReactNode } from "react";
import type { StatusBody } from "../../src/core/wire.ts";
import { changeSlip } from "./change_view";
import AppBar from "./components/AppBar.tsx";
import AppContexts from "./components/AppContexts.tsx";
import AppRail from "./components/AppRail.tsx";
import AppSettings from "./components/AppSettings.tsx";
import { paneBodies } from "./components/pane_bodies.tsx";
import PaneArea from "./components/PaneArea.tsx";
import SideGrip from "./components/SideGrip.tsx";
import type { PaneId } from "./pane_layout";
import { slipSays } from "./slips";
import { type AppModel, useAppModel } from "./useAppModel";
import "./styles/shell.css";
import "./styles/canvas.css";
import "./styles/dock.css";

type AppProps = { status: StatusBody | null; onProject: (project: string) => void };

function slipAnnouncement({ workspace, conversation }: AppModel): string {
  const { slip } = conversation.dock;
  if (!slip) return "";
  const feature = workspace.feed.features.find((candidate) => candidate.id === slip.channel);
  return slipSays(slip, feature?.title);
}

function waitingPane({ workspace }: AppModel): PaneId | null {
  if (!changeSlip(workspace.feed.slips, workspace.nav.selected)) return null;
  return workspace.channel ? "changes" : "git";
}

export default function App({ status, onProject }: AppProps): ReactNode {
  const app = useAppModel(status, onProject);
  const { side, width, setWidth, panes } = app.workspace;
  const { sheet } = app.settings;
  return (
    <AppContexts app={app}>
      <div
        className="app"
        data-side={side.open || undefined}
        style={{ "--side": `${width}px` } as CSSProperties}
      >
        <p className="screen-reader-only" role="status">
          {slipAnnouncement(app)}
        </p>
        <AppBar app={app} />
        <AppRail app={app} />
        {side.open && !panes.narrow && <SideGrip width={width} onWidth={setWidth} />}
        <PaneArea api={app.layout.screen} body={paneBodies(app)} waits={waitingPane(app)}>
          {sheet && <AppSettings app={app} sheet={sheet} />}
        </PaneArea>
      </div>
    </AppContexts>
  );
}
