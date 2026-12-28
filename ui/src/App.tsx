import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { StatusBody } from "../../src/core/wire.ts";
import { call, post } from "./api";
import { OpenChangedFile, OpenFigure, OpenFile, RepoRoot } from "./blocks/Frame";
import { standings } from "./chats";
import Bell from "./components/Bell.tsx";
import BrowserPane from "./components/BrowserPane.tsx";
import CanvasPane from "./components/CanvasPane.tsx";
import ChangesPane from "./components/ChangesPane.tsx";
import ChatPane from "./components/ChatPane.tsx";
import FilesPane from "./components/FilesPane.tsx";
import GitPane from "./components/GitPane.tsx";
import Me from "./components/Me.tsx";
import Memory from "./components/Memory.tsx";
import OfficePane from "./components/OfficePane.tsx";
import PaneArea from "./components/PaneArea.tsx";
import PreviewPane from "./components/PreviewPane.tsx";
import ProjectRail from "./components/ProjectRail.tsx";
import Search from "./components/Search.tsx";
import Settings from "./components/Settings.tsx";
import SettingsPanel from "./components/SettingsPanel.tsx";
import Sidebar from "./components/Sidebar.tsx";
import TopBar from "./components/TopBar.tsx";
import WorkPane from "./components/WorkPane.tsx";
import type { Draft } from "./compose";
import { desktop } from "./desktop";
import { humanName } from "./fmt";
import type { Spot } from "./files";
import { chatOnly, type PaneId } from "./panes";
import { slipSays } from "./slips";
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
import { useNav } from "./useNav";
import { useCtrlKey, usePanes } from "./usePanes";
import { useSending } from "./useSending";
import { useSide } from "./useSide";
import { useSlipDock } from "./useSlipDock";
import { useStoredText } from "./useStored";
import "./styles/shell.css";
import "./styles/canvas.css";
import "./styles/dock.css";

/** `status`: the one GET /api/status of the page load (main.tsx asked it), null when the server did not answer it.
 *  App holds the navigation (`useNav`: the open chat), the gate in front (`useSlipDock`), the Settings sheet, what the
 *  composer picks (model, effort, who a new task goes to), and lays out the screen: the bar, the projects and their tasks,
 *  and the panes; where those sit is `usePanes`, what the open chat shows is `useChatView`, what happens when a message is
 *  sent is `useSending`, how the chat scrolls is `Log`.
 *  In a browser beside the desktop app (`channel`) the page is one more chat channel: the tasks, the chat, its slips and
 *  the change they ask about; the other tools, the agents' memory and the settings are the app's. */
export default function App(p: { status: StatusBody | null }) {
  const [status, setStatus] = useState(p.status);
  const channel = !desktop && (p.status?.app ?? false);
  const feed = useFeed(p.status);
  const { features, chats, slips, turns } = feed;
  const conns = channel ? null : feed.conns;
  const panes = usePanes(channel);
  const { show } = panes;
  const side = useSide(panes.narrow);
  const nav = useNav(show, p.status?.repo ?? "");
  const { selected, setSelected, newChat } = nav;
  const admin = p.status?.admin ?? true;
  const personal = p.status?.user === "";
  // What the composer picks: kept here, because every line App sends carries it.
  const [model, setModel] = useStoredText("model", "auto");
  const [effort, setEffort] = useStoredText("effort", "auto");
  const [picked, setMode] = useStoredText("mode", "one");
  const mode: Mode = picked === "team" ? "team" : "one";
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
  const { setFront } = dock;
  useEffect(() => {
    document.title = slips.length ? `(${slips.length}) luxebots` : "luxebots";
  }, [slips.length]);
  const { leave } = side;
  const openChat = (chat: string) => {
    setSelected(chat);
    leave();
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
      setFront(id);
      if (chat !== null) setSelected(chat);
      else show("chat");
    },
    [setFront, setSelected, show],
  );
  // The figure open on the Canvas, by its address ("": the list); another chat starts at its list.
  const [figure, setFigure] = useState("");
  const openFigure = useCallback(
    (url: string) => {
      setFigure(url);
      show("canvas");
    },
    [show],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: another chat on screen is the trigger
  useEffect(() => setFigure(""), [selected]);
  // The file open in each chat's Changes pane (null: the human shut it), kept for the tab picked again.
  const [files, setFiles] = useState<Record<string, string | null>>({});
  const setFile = useCallback(
    (f: string | null) => setFiles((now) => ({ ...now, [selected]: f })),
    [selected],
  );
  const openChangedFile = useCallback(
    (f: string) => {
      setFile(f);
      show("changes");
    },
    [setFile, show],
  );
  // The file open in each chat's Files pane (null: none), and the line it was opened at.
  const [spots, setSpots] = useState<Record<string, Spot | null>>({});
  const setSpot = useCallback(
    (at: Spot | null) => setSpots((now) => ({ ...now, [selected]: at })),
    [selected],
  );
  const openFile = useCallback(
    (at: Spot) => {
      setSpot({ ...at }); // the same line again scrolls to it again
      show("files");
    },
    [setSpot, show],
  );
  // The Settings sheet over the panes: its tab, `null` = shut. A bare /search or /memory pings its popover.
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
    gear.current?.focus(); // the sheet took the focus when it opened: it goes back to the button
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

  // a new task has the card to itself: there is nothing of its own to show beside it yet, only the project's history
  const git = panes.visible.has("git");
  const alone = view.fresh && !panes.narrow && !git;
  const screen = useMemo(
    () => (alone ? { ...panes, view: chatOnly(panes.view) } : panes),
    [alone, panes],
  );

  /** Notes written in a pane go to the open chat; a narrow screen turns to it, where the answer comes. */
  const sendNotes = (draft: Draft) => {
    sending.onSend(draft, selected);
    setSelected(selected);
  };

  // What each pane shows (a pane is built only while its tab is shown). The Team pane has the jobs and the checklist, so
  // the dock above the composer leaves them out while it is on screen.
  const body: Record<PaneId, () => ReactNode> = {
    chat: () => (
      <ChatPane
        feed={feed}
        nav={nav}
        panes={panes}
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
        }}
      />
    ),
    work: () => <WorkPane feed={feed} nav={nav} view={view} admin={admin} openSlip={openSlip} />,
    changes: () => (
      <ChangesPane
        chat={selected}
        subscribe={feed.subscribe}
        slips={slips}
        onOpenSlip={openSlip}
        file={files[selected]}
        onFile={setFile}
        onSend={sendNotes}
      />
    ),
    files: () => (
      <FilesPane
        key={selected}
        chat={selected}
        subscribe={feed.subscribe}
        at={spots[selected] ?? null}
        onOpen={setSpot}
        onSend={sendNotes}
      />
    ),
    git: () => (
      <GitPane
        key={feed.me?.repo ?? ""}
        subscribe={feed.subscribe}
        titles={titles}
        onTask={(chat) => setSelected(chat)}
      />
    ),
    canvas: () => (
      <CanvasPane
        chat={selected}
        titles={titles}
        subscribe={feed.subscribe}
        open={figure}
        onOpen={setFigure}
        onSend={(draft, chat) => {
          sending.onSend(draft, chat);
          setSelected(chat);
        }}
      />
    ),
    preview: () => {
      const at = { repo: feed.me?.repo ?? "", declared: p.status?.preview ?? null };
      if (!desktop) return <PreviewPane {...at} />;
      return <BrowserPane key={at.repo} {...at} chat={selected} onSend={sendNotes} />;
    },
    office: () => <OfficePane feed={feed} view={view} />,
  };

  return (
    <RepoRoot value={chats.find((c) => c.id === selected)?.copy?.dir ?? feed.me?.repo ?? ""}>
      <OpenFigure value={channel ? null : openFigure}>
        <OpenChangedFile value={openChangedFile}>
          <OpenFile value={personal && !channel ? openFile : null}>
            <div className="app" data-side={side.open || undefined}>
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
                  personal && !channel ? () => (git ? panes.toggleTools() : show("git")) : null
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
              <PaneArea api={screen} body={body}>
                {sheet && (
                  <Settings
                    tab={sheet}
                    setTab={setSheet}
                    close={closeSheet}
                    conns={conns}
                    gone={gone}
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
