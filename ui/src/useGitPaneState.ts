import { type Dispatch, type SetStateAction, useCallback, useMemo, useState } from "react";
import type { NewBranchRequest } from "./components/Branches.tsx";
import type { GitTab } from "./components/GitPane.tsx";
import type { Workspace } from "./useWorkspace";

export type GitPaneState = {
  gitTab: GitTab;
  setGitTab: Dispatch<SetStateAction<GitTab>>;
  asked: NewBranchRequest;
  setAsked: Dispatch<SetStateAction<NewBranchRequest>>;
  commit: string;
  setCommit: Dispatch<SetStateAction<string>>;
  changedFile: string | null | undefined;
  setChangedFile: (file: string | null) => void;
  openChangedFile: (file: string) => void;
  branchFrom: (from: string, label: string) => void;
  openGraph: (commit: string) => void;
};

type ChangedFiles = Pick<GitPaneState, "changedFile" | "setChangedFile">;

function useChangedFiles(chat: string): ChangedFiles {
  const [files, setFiles] = useState<Record<string, string | null>>({});
  const setChangedFile = useCallback(
    (file: string | null) => setFiles((current) => ({ ...current, [chat]: file })),
    [chat],
  );
  const changedFile = files[chat];
  return useMemo(() => ({ changedFile, setChangedFile }), [changedFile, setChangedFile]);
}

export function useGitPaneState({ nav, show, channel, tabs, panes }: Workspace): GitPaneState {
  const [gitTab, setGitTab] = useState<GitTab>("changes");
  const [asked, setAsked] = useState<NewBranchRequest>(null);
  const [commit, setCommit] = useState("");
  const changed = useChangedFiles(nav.selected);
  const { setChangedFile } = changed;
  const openChangedFile = useCallback(
    (file: string): void => {
      setChangedFile(file);
      setGitTab("changes");
      show(channel ? "changes" : "git");
    },
    [setChangedFile, show, channel],
  );
  const branchFrom = useCallback(
    (from: string, label: string): void => {
      setAsked({ from, label });
      setGitTab("branches");
      show("git");
    },
    [show],
  );
  const { openView } = tabs;
  const { show: showPane } = panes;
  const openGraph = useCallback(
    (id: string): void => {
      setCommit(id);
      openView("graph");
      showPane("chat");
    },
    [openView, showPane],
  );
  return useMemo(
    () => ({
      ...changed,
      gitTab,
      setGitTab,
      asked,
      setAsked,
      commit,
      setCommit,
      openChangedFile,
      branchFrom,
      openGraph,
    }),
    [changed, gitTab, asked, commit, openChangedFile, branchFrom, openGraph],
  );
}
