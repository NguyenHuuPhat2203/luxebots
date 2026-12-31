import { type ReactNode, useMemo } from "react";
import {
  OpenChangedFileProvider,
  OpenFigureProvider,
  OpenFileProvider,
  RepoRootProvider,
  SourceChatProvider,
} from "../blocks/openers.ts";
import type { AppModel } from "../useAppModel";

export default function AppContexts({
  app,
  children,
}: {
  app: AppModel;
  children: ReactNode;
}): ReactNode {
  const { workspace, git, middle, conversation } = app;
  const { feed, nav, channel, hasFiles } = workspace;
  const copyDir = feed.chats.find((chat) => chat.id === nav.selected)?.copy?.dir;
  const { sendNotes } = conversation;
  const source = useMemo(
    () => ({
      chat: nav.selected,
      ask: (text: string): void => sendNotes({ text, images: [] }),
    }),
    [nav.selected, sendNotes],
  );
  return (
    <RepoRootProvider value={copyDir ?? feed.access?.project ?? ""}>
      <OpenFigureProvider value={channel ? null : middle.openFigure}>
        <OpenChangedFileProvider value={git.openChangedFile}>
          <OpenFileProvider value={hasFiles ? middle.openFile : null}>
            <SourceChatProvider value={source}>{children}</SourceChatProvider>
          </OpenFileProvider>
        </OpenChangedFileProvider>
      </OpenFigureProvider>
    </RepoRootProvider>
  );
}
