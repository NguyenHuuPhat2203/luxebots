import type { ReactNode } from "react";
import { OpenChangedFile, OpenFigure, OpenFile, RepoRoot } from "../blocks/Frame";
import type { AppModel } from "../useAppModel";

export default function AppContexts({
  app,
  children,
}: {
  app: AppModel;
  children: ReactNode;
}): ReactNode {
  const { workspace, git, middle } = app;
  const { feed, nav, channel, hasFiles } = workspace;
  const copyDir = feed.chats.find((chat) => chat.id === nav.selected)?.copy?.dir;
  return (
    <RepoRoot value={copyDir ?? feed.me?.repo ?? ""}>
      <OpenFigure value={channel ? null : middle.openFigure}>
        <OpenChangedFile value={git.openChangedFile}>
          <OpenFile value={hasFiles ? middle.openFile : null}>{children}</OpenFile>
        </OpenChangedFile>
      </OpenFigure>
    </RepoRoot>
  );
}
