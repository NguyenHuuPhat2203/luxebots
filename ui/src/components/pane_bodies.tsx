import type { ReactNode } from "react";
import { fileTab, type ColumnTab, tabsKey } from "../middle_tabs";
import type { PaneId } from "../pane_layout";
import { unsaved } from "../unsaved_text";
import type { AppModel } from "../useAppModel";
import ChatPane from "./ChatPane.tsx";
import { chatSlot } from "./chat_slot.ts";
import { CanvasPane, ChangesPane, FilesPane, GitPane } from "./deferred_views.ts";
import type { UncommittedChanges } from "./GitPane.tsx";
import Later from "./Later.tsx";
import Middle from "./Middle.tsx";
import { middleTabBody } from "./middle_tab_body.tsx";
import WorkPane from "./TeamPane.tsx";
import type { FileOpenOptions } from "./FileTree.tsx";

function chatBody(app: AppModel): ReactNode {
  const { workspace, conversation, middle } = app;
  const chat = <ChatPane {...chatSlot(app)} />;
  if (workspace.channel) return chat;
  const isWaiting = app.standingByChat.get(workspace.nav.selected)?.waiting;
  const working = conversation.view.turnRuns ? "works" : null;
  return (
    <Middle
      tabs={workspace.tabs}
      dot={isWaiting ? "waits" : working}
      onFind={workspace.hasFiles ? middle.find : null}
      onPage={middle.openPage}
      chat={chat}
      view={(tab: ColumnTab): ReactNode => middleTabBody(tab, app)}
    />
  );
}

function changesBody(app: AppModel, rest: UncommittedChanges | null): ReactNode {
  const { workspace, conversation, git, tasks } = app;
  const { selected } = workspace.nav;
  return (
    <Later>
      <ChangesPane
        chat={selected}
        notesKey={tabsKey(workspace.repo, selected)}
        subscribe={workspace.feed.subscribe}
        slips={workspace.feed.slips}
        onOpenSlip={tasks.openSlip}
        file={git.changedFile}
        onFile={git.setChangedFile}
        onSend={conversation.sendNotes}
        uncommitted={rest}
      />
    </Later>
  );
}

function filesBody(app: AppModel): ReactNode {
  const { workspace, middle } = app;
  const { tabs, nav, feed } = workspace;
  const openPath = tabs.tabs.reduce(
    (path, tab) => (tab.id === tabs.active && tab.kind === "file" ? tab.file : path),
    "",
  );
  return (
    <Later>
      <FilesPane
        key={nav.selected}
        chat={nav.selected}
        subscribe={feed.subscribe}
        openFile={openPath}
        onOpen={(file: string, { keepTab }: FileOpenOptions): void =>
          middle.openFile({ file }, !keepTab)
        }
        hasUnsaved={(file: string): boolean => unsaved.has(tabs.buffer(file))}
        onRenamed={tabs.renamed}
        onDeleted={(file: string): void => tabs.close(fileTab(file))}
        shouldFocusFind={middle.isFinding}
        onFound={middle.found}
      />
    </Later>
  );
}

function gitBody(app: AppModel): ReactNode {
  const { workspace, git } = app;
  return (
    <Later box="git">
      <GitPane
        key={workspace.feed.access?.project ?? ""}
        folder={workspace.hasFiles}
        subscribe={workspace.feed.subscribe}
        titles={app.titles}
        onTask={workspace.nav.setSelected}
        tab={git.gitTab}
        onTab={git.setGitTab}
        asked={git.asked}
        setAsked={git.setAsked}
        onGraph={git.openGraph}
        changes={(rest: UncommittedChanges | null): ReactNode => changesBody(app, rest)}
      />
    </Later>
  );
}

function canvasBody(app: AppModel): ReactNode {
  const { workspace, conversation, middle } = app;
  const { tabs, nav } = workspace;
  const openUrl = tabs.tabs.reduce(
    (url, tab) => (tab.id === tabs.active && tab.kind === "figure" ? tab.url : url),
    "",
  );
  return (
    <Later box="canvas">
      <CanvasPane
        chat={nav.selected}
        titles={app.titles}
        list={app.figures}
        open={openUrl}
        onOpen={middle.openFigure}
        onSend={conversation.sendNotes}
      />
    </Later>
  );
}

export function paneBodies(app: AppModel): Record<PaneId, () => ReactNode> {
  const { workspace, conversation, tasks } = app;
  return {
    chat: () => chatBody(app),
    work: () => (
      <WorkPane
        feed={workspace.feed}
        nav={workspace.nav}
        view={conversation.view}
        admin={workspace.admin}
        openSlip={tasks.openSlip}
      />
    ),
    changes: () => changesBody(app, null),
    files: () => filesBody(app),
    git: () => gitBody(app),
    canvas: () => canvasBody(app),
  };
}
