import type { ReactNode } from "react";
import {
  OpenChangedFileProvider,
  OpenFigureProvider,
  OpenFileProvider,
  RepoRootProvider,
} from "../blocks/openers.ts";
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
    <RepoRootProvider value={copyDir ?? feed.access?.project ?? ""}>
      <OpenFigureProvider value={channel ? null : middle.openFigure}>
        <OpenChangedFileProvider value={git.openChangedFile}>
          <OpenFileProvider value={hasFiles ? middle.openFile : null}>{children}</OpenFileProvider>
        </OpenChangedFileProvider>
      </OpenFigureProvider>
    </RepoRootProvider>
  );
}
