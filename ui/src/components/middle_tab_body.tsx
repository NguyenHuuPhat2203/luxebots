import type { ComponentProps, ReactNode } from "react";
import { linesOf } from "../feed";
import { CHAT, FIGURE, type ColumnTab } from "../middle_tabs";
import { storeKey } from "../preview_address";
import type { AppModel } from "../useAppModel";
import { BrowserPane, FigureTab, GitGraph, PreviewPane } from "./deferred_views.ts";
import FileView from "./FileView.tsx";
import Later from "./Later.tsx";
import OfficePane from "./OfficePane.tsx";
import { desktop } from "../desktop";

type PdfChat = ComponentProps<typeof FileView>["talk"];
type OfTab<Kind extends ColumnTab["kind"]> = Extract<ColumnTab, { kind: Kind }>;

function pdfChat({ workspace, conversation }: AppModel): PdfChat {
  const { feed, nav, setFront } = workspace;
  const { view, sending } = conversation;
  return {
    messages: linesOf(feed.channels, nav.selected),
    queue: feed.queues[nav.selected],
    runs: view.turnRuns,
    slip: feed.slips.some((slip) => slip.kind === "tool" && slip.channel === nav.selected),
    paused: !!feed.queues[nav.selected]?.paused,
    ask: sending.askIn,
    next: () => void sending.onNext(),
    show: () => setFront(CHAT),
  };
}

function viewTab(tab: OfTab<"view">, app: AppModel): ReactNode {
  const { workspace, conversation, git } = app;
  if (tab.id === "office") return <OfficePane feed={workspace.feed} view={conversation.view} />;
  return (
    <Later box="file-tab">
      <GitGraph
        subscribe={workspace.feed.subscribe}
        commit={git.commit}
        onCommit={git.setCommit}
        onBranch={git.branchFrom}
      />
    </Later>
  );
}

function fileView(tab: OfTab<"file">, app: AppModel): ReactNode {
  const { workspace, conversation, middle } = app;
  const { tabs, nav, feed } = workspace;
  return (
    <FileView
      key={tabs.buffer(tab.file)}
      id={tabs.buffer(tab.file)}
      chat={nav.selected}
      file={tab.file}
      openedAt={middle.spot?.file === tab.file ? middle.spot : null}
      subscribe={feed.subscribe}
      onChange={() => tabs.keep(tab.id)}
      onOpen={middle.openFile}
      onSend={conversation.sendNotes}
      talk={pdfChat(app)}
    />
  );
}

function figureTab(tab: OfTab<"figure">, app: AppModel): ReactNode {
  const { workspace, conversation, middle } = app;
  return (
    <Later box="canvas">
      <FigureTab
        chat={workspace.nav.selected}
        titles={app.titles}
        list={app.figures}
        open={tab.url}
        onOpen={(url: string, title: string): void =>
          url === "" ? workspace.tabs.close(FIGURE) : middle.openFigure(url, title)
        }
        onSend={conversation.sendFigure}
      />
    </Later>
  );
}

function webTab(tab: OfTab<"web">, { workspace, conversation }: AppModel): ReactNode {
  const onMoved = (target: { url?: string; title?: string }): void => {
    if (target.url) localStorage.setItem(storeKey(workspace.repo), target.url);
    workspace.tabs.moved(tab.id, target);
  };
  return (
    <Later box="file-tab">
      {desktop ? (
        <BrowserPane id={tab.id} url={tab.url} onMoved={onMoved} onSend={conversation.sendNotes} />
      ) : (
        <PreviewPane url={tab.url} onMoved={onMoved} />
      )}
    </Later>
  );
}

export function middleTabBody(tab: ColumnTab, app: AppModel): ReactNode {
  if (tab.kind === "view") return viewTab(tab, app);
  if (tab.kind === "file") return fileView(tab, app);
  if (tab.kind === "figure") return figureTab(tab, app);
  return webTab(tab, app);
}
