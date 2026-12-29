import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { Approval, StatusBody } from "../../src/core/wire.ts";
import { call, post } from "./api";
import { changeSlip } from "./changes";
import { OpenChangedFile, OpenFigure, OpenFile, RepoRoot } from "./blocks/Frame";
import { standings } from "./chats";
import Bell from "./components/Bell.tsx";
import BrowserPane from "./components/BrowserPane.tsx";
import CanvasPane, { FigureTab } from "./components/CanvasPane.tsx";
import ChangesPane from "./components/ChangesPane.tsx";
import AskLevel from "./components/AskLevel.tsx";
import ChatPane from "./components/ChatPane.tsx";
import FilesPane from "./components/FilesPane.tsx";
import FileView from "./components/FileView.tsx";
import type { Asked } from "./components/Branches.tsx";
import GitGraph from "./components/GitGraph.tsx";
import GitPane, { type GitTab, type Rest } from "./components/GitPane.tsx";
import Me from "./components/Me.tsx";
import Memory from "./components/Memory.tsx";
import Middle from "./components/Middle.tsx";
import OfficePane from "./components/OfficePane.tsx";
import PaneArea from "./components/PaneArea.tsx";
import PreviewPane from "./components/PreviewPane.tsx";
import ProjectRail from "./components/ProjectRail.tsx";
import Search from "./components/Search.tsx";
import Settings from "./components/Settings.tsx";
import SettingsPanel from "./components/SettingsPanel.tsx";
import SideGrip from "./components/SideGrip.tsx";
import Sidebar from "./components/Sidebar.tsx";
import TopBar from "./components/TopBar.tsx";
import WorkPane from "./components/WorkPane.tsx";
import type { Draft } from "./compose";
import { desktop } from "./desktop";
import { humanName } from "./fmt";
import type { Spot } from "./files";
import { SIDE, sideWidth } from "./float";
import { chatOnly, type PaneId } from "./panes";
import { startAddress, storeKey } from "./preview";
import { slipSays } from "./slips";
import { CHAT, FIGURE, fileTab, type Tab as MiddleTab, tabsKey } from "./tabs";
import { unsaved } from "./unsaved";
import {
  hiddenTabs,
  INBOX,
  type Mode,
  type ModelPick,
  type Opens,
  type Place,
  type Tab,
} from "./types";
import { useChatView } from "./useChatView";
import { useFeed } from "./useFeed";
import { useFigures } from "./useFigures";
import { useNav } from "./useNav";
import { useCtrlKey, usePanes } from "./usePanes";
import { useSending } from "./useSending";
import { useSide } from "./useSide";
import { useSlipDock } from "./useSlipDock";
import { useStored, useStoredText } from "./useStored";
import { useTabs } from "./useTabs";
import "./styles/shell.css";
import "./styles/canvas.css";
import "./styles/dock.css";

/** What the human had picked for `key` before a pick was kept apart from the default. */
const older = (key: "model" | "effort") => {
  const had = localStorage.getItem(key);
  return had === null || had === "auto" ? "" : had;
};

/** `status`: the one GET /api/status of the page load (main.tsx asked it), null when the server did not answer it.
 *  App holds the navigation (`useNav`: the open chat), the gate in front (`useSlipDock`), the Settings window, what the
 *  composer picks (model, effort, who a new task goes to), and lays out the screen: the bar, the projects and their tasks,
 *  the middle column (`Middle`: the chat, and what is open beside it, `useTabs`) and the panes; where those sit is `usePanes`, what the open chat shows is `useChatView`, what happens when a message is
 *  sent is `useSending`, how the chat scrolls is `Log`.
 *  In a browser beside the desktop app (`channel`) the page is one more chat channel: the tasks, the chat, its slips and
 *  the change they ask about; the other tools, the agents' memory and the settings are the app's.
 *  An App is one project's: when the server shows another, `onProject` (stable) puts a new one in its place. */
export default function App(p: { status: StatusBody | null; onProject: () => void }) {
  const [status, setStatus] = useState(p.status);
  const channel = !desktop && (p.status?.app ?? false);
  const feed = useFeed(p.status, p.onProject);
  const { features, chats, slips, turns } = feed;
  const conns = channel ? null : feed.conns;
  const panes = usePanes(channel);
  // The tab shown in the middle column; whatever asks for the chat puts the chat's own in front.
  const [front, setFront] = useState(CHAT);
  const { show: showPane } = panes;
  const show = useCallback(
    (id: PaneId) => {
      if (id === "chat") setFront(CHAT);
      showPane(id);
    },
    [showPane],
  );
  const side = useSide(panes.narrow);
  const [width, setWidth] = useStored(
    "side-width",
    (raw) => sideWidth(raw ? +raw : SIDE.start),
    String,
  );
  const nav = useNav(show, p.status?.repo ?? "");
  const { selected, setSelected, newChat } = nav;
  const repo = p.status?.repo ?? "";
  const tabs = useTabs(repo, selected, front, setFront);
  const admin = p.status?.admin ?? true;
  const personal = p.status?.user === "";
  // What the composer picks: kept here, because every line App sends carries it.
  // "auto" under the older keys was the default then, not a pick
  const [model, setModel] = useStoredText("model-pick", older("model"));
  const [effort, setEffort] = useStoredText("effort-pick", older("effort"));
  const [picked, setMode] = useStoredText("mode", "one");
  const mode: Mode = picked === "team" || picked === "analysis" ? picked : "one";
  const [placed, setPlace] = useStoredText("place", "copy");
  const canCopy = status?.copies ?? false;
  const place: Place = canCopy && placed !== "folder" ? "copy" : "folder";
  const pick = useMemo<ModelPick>(() => ({ model, effort }), [model, effort]);
  const setPick = useCallback(
    (to: ModelPick) => {
      setModel(to.model);
      setEffort(to.effort);
    },
    [setModel, setEffort],
  );
  const view = useChatView(feed, selected);
  const dock = useSlipDock(feed, selected);
  const sending = useSending({
    feed,
    selected,
    pick: view.toStart && personal ? { ...pick, mode, ...(mode === "one" ? { place } : {}) } : pick,
    turnRuns: view.turnRuns,
    setSelected,
  });
  const { send } = sending;
  const { setFront: setSlip } = dock;
  useEffect(() => {
    document.title = slips.length ? `(${slips.length}) luxebots` : "luxebots";
  }, [slips.length]);
  const { leave } = side;
  const openChat = (chat: string) => {
    setSelected(chat);
    leave();
  };
  /** Deletes the task `chat` for good -> why the server kept it, or "". */
  const deleteChat = async (chat: string) => {
    const r = await post("/api/chats/delete", { chat });
    if (!r.ok) return r.error;
    tabs.forget(chat);
    nav.forget(chat);
    void feed.refreshChats();
    return "";
  };
  const startTask = () => {
    if (!view.fresh) newChat();
    show("chat");
    leave();
  };
  const start = useRef(startTask);
  start.current = startTask;
  useCtrlKey(
    "n",
    useCallback(() => start.current(), []),
  ); // the desktop app's: a browser keeps the key

  // The slip picked in the bell comes to the front, in the chat that owns it.
  const openSlip = useCallback(
    (id: string, chat: string | null) => {
      setSlip(id);
      if (chat !== null) setSelected(chat);
      else show("chat");
    },
    [setSlip, setSelected, show],
  );
  const figures = useFigures(feed.subscribe, !channel);
  // The part of the Git pane that is shown, the branch being named there, and the commit open in the Git graph.
  const [gitTab, setGitTab] = useState<GitTab>("changes");
  const [asked, setAsked] = useState<Asked>(null);
  const [commit, setCommit] = useState("");
  // The file open in each chat's Changes (null: the human shut it), kept for the tab picked again.
  const [files, setFiles] = useState<Record<string, string | null>>({});
  const setFile = useCallback(
    (f: string | null) => setFiles((now) => ({ ...now, [selected]: f })),
    [selected],
  );
  const openChangedFile = useCallback(
    (f: string) => {
      setFile(f);
      setGitTab("changes");
      show(channel ? "changes" : "git");
    },
    [setFile, show, channel],
  );
  // The file last opened in the middle column, and at which line.
  const [spot, setSpot] = useState<Spot | null>(null);
  const { openFile: openTab, openFigure: figureTab, openWeb, openView, active } = tabs;
  const openFigure = useCallback(
    (url: string, title?: string) => {
      figureTab(url, title);
      showPane("chat");
    },
    [figureTab, showPane],
  );
  const openFile = useCallback(
    (at: Spot, loose = true) => {
      setSpot({ ...at }); // the same line again scrolls to it again
      openTab(at.file, loose);
      showPane("chat");
    },
    [openTab, showPane],
  );
  // Files are read and changed where the code is: not on a company server, nor in a browser beside the app.
  const hasFiles = personal && !channel;
  const [finding, setFinding] = useState(false); // the Files pane is asked for its field
  const find = useCallback(() => {
    if (!hasFiles) return;
    setFinding(true);
    showPane("files");
  }, [hasFiles, showPane]);
  const found = useCallback(() => setFinding(false), []);
  useCtrlKey("p", find);
  const closing = useRef(() => {});
  closing.current = () => {
    if (desktop && active !== CHAT) document.getElementById(`mclose-${active}`)?.click(); // it asks when something is not saved
  };
  useCtrlKey(
    "w",
    useCallback(() => closing.current(), []),
  ); // the desktop app's, as Ctrl+N
  const openPage = () =>
    openWeb(
      startAddress(
        localStorage.getItem(storeKey(repo)),
        p.status?.preview ?? null,
        location.origin,
        !!desktop,
      ),
    );
  const openGraph = useCallback(
    (id: string) => {
      setCommit(id);
      openView("graph");
      showPane("chat");
    },
    [openView, showPane],
  );
  const officeOn = active === "office" && panes.visible.has("chat");
  const toggleOffice = () => {
    if (officeOn) return setFront(CHAT);
    openView("office");
    showPane("chat");
  };
  // The Settings window: its tab, `null` = shut. A bare /search or /memory pings its popover.
  const [sheet, setSheet] = useState<Tab | null>(null);
  const [ping, setPing] = useState<{ to: "search" | "memory" } | null>(null);
  const gear = useRef<HTMLButtonElement>(null);
  const askStatus = useCallback(
    () => void call<StatusBody>("/api/status").then((r) => r.ok && setStatus(r.body)),
    [],
  );
  const closeSheet = useCallback(() => {
    setSheet(null);
    askStatus(); // someone may have signed in or out there
    gear.current?.focus(); // the window took the focus when it opened: it goes back to the button
  }, [askStatus]);
  // Tabs the server does not offer: the admin's and Routines (`admin`, `routines` of the one /api/status); Connections is `conns` null.
  const gone = useMemo(
    () => hiddenTabs(p.status?.admin ?? true, p.status?.routines ?? true),
    [p.status],
  );
  const [composerHasText, setComposerHasText] = useState(false); // there is text in the composer: a gate that opens leaves the focus there
  // A bare command opens its UI; where the UI is not on offer the bare line is sent, as before.
  const open = (ui: Opens, text: string) => {
    if (ui === "search" || (ui === "memory" && !channel)) setPing({ to: ui });
    else if (channel || ui === "memory" || gone.includes(ui) || (ui === "connections" && !conns))
      void send(text);
    else setSheet(ui);
  };
  const titles = useMemo(() => Object.fromEntries(chats.map((c) => [c.id, c.title])), [chats]);
  const stands = useMemo(() => standings(slips, features), [slips, features]);
  const connsWaiting = Object.values(conns ?? {}).reduce((n, s) => n + s.requests.length, 0);
  const name = humanName(status?.user ?? "", status?.email ?? "");
  /** The feature flow was switched: the gates, the features and what a new task may ask for come or go with it. */
  const flowsMoved = () => {
    void feed.refreshSlips();
    void feed.refreshFeatures();
    askStatus();
  };
  const turnTeamOn = async () => {
    const r = await post("/api/settings", { command: "/settings flows on" });
    if (!r.ok) feed.notify(selected, r.error);
    flowsMoved();
  };

  // a new task has the card to itself: there is nothing of its own to show beside it yet, only the project's files, history and figures
  const git = panes.visible.has("git");
  const drawn = panes.visible.has("canvas") && !!figures.figures?.length;
  const alone = view.fresh && !panes.narrow && !git && !drawn && !panes.visible.has("files");
  const tools = {
    on: panes.tools && !alone,
    toggle: () => (alone ? show("files") : panes.toggleTools()),
  };
  const canTool = !alone || hasFiles;
  const flipTools = useRef(() => {});
  flipTools.current = () => {
    if (canTool) tools.toggle();
  };
  useCtrlKey(
    "\\",
    useCallback(() => flipTools.current(), []),
  );
  const screen = useMemo(
    () => (alone ? { ...panes, view: chatOnly(panes.view) } : panes),
    [alone, panes],
  );

  /** Notes written in a pane go to the open chat; a narrow screen turns to it, where the answer comes. They wait for the
   *  running turn: read in the middle of it, their answer would be mixed with the one it is writing. */
  const sendNotes = (draft: Draft) => {
    sending.onFollowUp(draft, selected);
    setSelected(selected);
  };

  /** Notes on a figure go to the chat whose agent made it, and wait for its turn too. */
  const sendFigure = (draft: Draft, chat: string) => {
    sending.onFollowUp(draft, chat);
    setSelected(chat);
  };

  // The chat, as the middle column shows it: behind another tab it is not on screen.
  const seen = useMemo(() => {
    const visible = new Set(panes.visible);
    if (active !== CHAT) visible.delete("chat");
    return { ...panes, show, visible };
  }, [panes, show, active]);
  /** How much the agents may do unasked is put to the human before the first task, and again when they ask for it. */
  const [asking, setAsking] = useState(false);
  const mayAsk = personal && admin && !channel;
  const approval = status?.approval ?? null;
  const pickApproval = async (mode: Approval) => {
    const r = await post("/api/settings", { command: `/settings approval ${mode}` });
    if (!r.ok) return r.error;
    setStatus((now) => now && { ...now, approval: mode });
    setAsking(false);
    return "";
  };
  const talkPane = () => (
    <ChatPane
      feed={feed}
      nav={nav}
      panes={seen}
      view={view}
      dock={dock}
      sending={sending}
      admin={admin}
      composer={{
        pick,
        onPick: setPick,
        hasText: composerHasText,
        onTyping: setComposerHasText,
        onOpen: open,
        setup: p.status?.setup ?? null,
      }}
      start={{
        name,
        mode,
        onMode: personal ? setMode : null,
        place,
        onPlace: canCopy ? setPlace : null,
        teamOn: status?.flows ?? true,
        onTurnOn: admin ? () => void turnTeamOn() : null,
        signedOut: status?.logged_in === false && admin,
        onSignIn: channel ? null : () => setSheet("account"),
        approval,
        onAskLevel: mayAsk ? () => setAsking(true) : null,
      }}
      machine={hasFiles}
    />
  );
  const chat = () =>
    mayAsk && status && (asking || approval === null) ? (
      <AskLevel
        picked={approval}
        onPick={pickApproval}
        onBack={approval === null ? null : () => setAsking(false)}
      />
    ) : (
      talkPane()
    );
  // what the questions asked in a PDF need: their answers come there, so the PDF stays in front
  const talk = {
    msgs: feed.msgs,
    queue: feed.queues[selected],
    runs: view.turnRuns,
    slip: slips.some((s) => s.kind === "tool" && s.channel === selected),
    paused: !!feed.queues[selected]?.paused,
    ask: sending.askIn,
    next: () => void sending.onNext(),
    show: () => setFront(CHAT),
  };
  /** What a tab of the middle column holds. */
  const middle = (t: MiddleTab) => {
    if (t.kind === "view")
      return t.id === "office" ? (
        <OfficePane feed={feed} view={view} />
      ) : (
        <GitGraph
          subscribe={feed.subscribe}
          commit={commit}
          onCommit={setCommit}
          onBranch={(from, label) => {
            setAsked({ from, label });
            setGitTab("branches");
            show("git");
          }}
        />
      );
    if (t.kind === "file")
      return (
        <FileView
          key={tabs.buffer(t.file)}
          id={tabs.buffer(t.file)}
          chat={selected}
          file={t.file}
          at={spot?.file === t.file ? spot : null}
          subscribe={feed.subscribe}
          onChange={() => tabs.keep(t.id)}
          onOpen={openFile}
          onSend={sendNotes}
          talk={talk}
        />
      );
    if (t.kind === "figure")
      return (
        <FigureTab
          chat={selected}
          titles={titles}
          list={figures}
          open={t.url}
          onOpen={(url, title) => (url === "" ? tabs.close(FIGURE) : openFigure(url, title))}
          onSend={sendFigure}
        />
      );
    const onMoved = (to: { url?: string; title?: string }) => {
      if (to.url) localStorage.setItem(storeKey(repo), to.url); // where the next page starts
      tabs.moved(t.id, to);
    };
    return desktop ? (
      <BrowserPane id={t.id} url={t.url} onMoved={onMoved} onSend={sendNotes} />
    ) : (
      <PreviewPane url={t.url} onMoved={onMoved} />
    );
  };
  const changes = (rest: Rest | null) => (
    <ChangesPane
      chat={selected}
      noted={tabsKey(repo, selected)}
      subscribe={feed.subscribe}
      slips={slips}
      onOpenSlip={openSlip}
      file={files[selected]}
      onFile={setFile}
      onSend={sendNotes}
      rest={rest}
    />
  );
  // What each pane shows (a pane is built only while its tab is shown). The Team pane has the jobs and the checklist, so
  // the dock above the composer leaves them out while it is on screen.
  const body: Record<PaneId, () => ReactNode> = {
    chat: () =>
      channel ? (
        chat()
      ) : (
        <Middle
          tabs={tabs}
          dot={stands.get(selected)?.waiting ? "waits" : view.turnRuns ? "works" : null}
          onFind={hasFiles ? find : null}
          onPage={openPage}
          chat={chat()}
          view={middle}
        />
      ),
    work: () => <WorkPane feed={feed} nav={nav} view={view} admin={admin} openSlip={openSlip} />,
    changes: () => changes(null),
    files: () => (
      <FilesPane
        key={selected}
        chat={selected}
        subscribe={feed.subscribe}
        open={tabs.tabs.reduce((at, t) => (t.id === active && t.kind === "file" ? t.file : at), "")}
        onOpen={(file, loose) => openFile({ file }, loose)}
        typed={(file) => unsaved.get(tabs.buffer(file)) !== undefined}
        onRenamed={tabs.renamed}
        onDeleted={(file) => tabs.close(fileTab(file))}
        find={finding}
        onFound={found}
      />
    ),
    git: () => (
      <GitPane
        key={feed.me?.repo ?? ""}
        folder={hasFiles}
        subscribe={feed.subscribe}
        titles={titles}
        onTask={(chat) => setSelected(chat)}
        tab={gitTab}
        onTab={setGitTab}
        asked={asked}
        setAsked={setAsked}
        onGraph={openGraph}
        changes={changes}
      />
    ),
    canvas: () => (
      <CanvasPane
        chat={selected}
        titles={titles}
        list={figures}
        open={tabs.tabs.reduce(
          (at, t) => (t.id === active && t.kind === "figure" ? t.url : at),
          "",
        )}
        onOpen={openFigure}
        onSend={sendNotes}
      />
    ),
  };

  return (
    <RepoRoot value={chats.find((c) => c.id === selected)?.copy?.dir ?? feed.me?.repo ?? ""}>
      <OpenFigure value={channel ? null : openFigure}>
        <OpenChangedFile value={openChangedFile}>
          <OpenFile value={hasFiles ? openFile : null}>
            <div
              className="app"
              data-side={side.open || undefined}
              style={{ "--side": `${width}px` } as React.CSSProperties}
            >
              {/* outside the panes: the Chat pane is hidden and inert while it has no slot, which would silence it */}
              <p className="sr-only" role="status">
                {dock.slip
                  ? slipSays(dock.slip, features.find((f) => f.id === dock.slip?.channel)?.title)
                  : ""}
              </p>
              <TopBar
                panes={panes}
                side={side.open}
                onSide={side.toggle}
                back={nav.back}
                forward={nav.forward}
                office={channel ? null : { on: officeOn, toggle: toggleOffice }}
                tools={canTool ? tools : null}
                search={
                  <Search
                    chats={chats}
                    features={features}
                    open={nav.openHit}
                    ping={ping?.to === "search" ? ping : null}
                  />
                }
              >
                {!channel && <Memory ping={ping?.to === "memory" ? ping : null} />}
                <Bell
                  notes={feed.notes}
                  features={features}
                  slips={slips}
                  selected={selected}
                  onChat={setSelected}
                  onSlip={openSlip}
                  conns={conns}
                  setSheet={setSheet}
                  ended={turns.ended}
                  titles={titles}
                  ready={feed.ready}
                />
              </TopBar>
              <ProjectRail
                me={feed.me}
                waiting={slips.length}
                fresh={view.fresh}
                onNew={startTask}
                small={!side.open}
                adds={personal && !channel}
                onGit={
                  hasFiles
                    ? () => {
                        setGitTab("history");
                        git ? panes.toggleTools() : show("git");
                      }
                    : null
                }
                git={git}
              >
                <Sidebar
                  chats={chats}
                  selected={selected}
                  fresh={view.fresh}
                  standings={stands}
                  running={turns.running}
                  onSelect={openChat}
                  onDelete={deleteChat}
                />
              </ProjectRail>
              <Me
                name={name}
                user={p.status?.user ?? ""}
                rate={feed.rate}
                small={!side.open}
                channel={channel}
                apps={
                  conns && {
                    waiting: connsWaiting,
                    open: sheet === "connections",
                    onOpen: () => setSheet(sheet === "connections" ? null : "connections"),
                  }
                }
                gear={gear}
                updates={!!p.status?.updates}
                sheet={sheet !== null}
                onSettings={() => (sheet ? closeSheet() : setSheet("account"))}
              />
              {side.open && !panes.narrow && <SideGrip width={width} onWidth={setWidth} />}
              <PaneArea
                api={screen}
                body={body}
                waits={changeSlip(slips, selected) ? (channel ? "changes" : "git") : null}
              >
                {sheet && (
                  <Settings
                    tab={sheet}
                    setTab={setSheet}
                    close={closeSheet}
                    conns={conns}
                    gone={gone}
                    narrow={panes.narrow}
                  >
                    {(tab) => (
                      <SettingsPanel
                        tab={tab}
                        conns={conns}
                        reload={feed.loadConns}
                        onFlows={flowsMoved}
                        fetchInbox={() => {
                          void send("/inbox", INBOX); // as if typed in the Inbox chat
                          setSelected(INBOX);
                        }}
                        retroApply={(n) => void send(`/retro apply ${n}`)} // the open chat's developer does it
                      />
                    )}
                  </Settings>
                )}
              </PaneArea>
            </div>
          </OpenFile>
        </OpenChangedFile>
      </OpenFigure>
    </RepoRoot>
  );
}
