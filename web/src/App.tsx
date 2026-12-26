import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { RepoRoot } from "./blocks/Frame";
import Bell from "./components/Bell.tsx";
import ChangesPane from "./components/ChangesPane.tsx";
import ChatPane from "./components/ChatPane.tsx";
import ChatsPane from "./components/ChatsPane.tsx";
import Icon from "./components/Icon.tsx";
import Memory from "./components/Memory.tsx";
import OfficePane from "./components/OfficePane.tsx";
import PaneArea from "./components/PaneArea.tsx";
import { usePanes } from "./usePanes";
import PreviewPane from "./components/PreviewPane.tsx";
import Search from "./components/Search.tsx";
import Settings from "./components/Settings.tsx";
import SettingsPanel from "./components/SettingsPanel.tsx";
import TopBar from "./components/TopBar.tsx";
import WorkPane from "./components/WorkPane.tsx";
import type { PaneId } from "./panes";
import { slipSays } from "./slips";
import { hiddenTabs, INBOX, type ModelPick, type Opens, type Tab } from "./types";
import { useChatView } from "./useChatView";
import { useFeed } from "./useFeed";
import { useNav } from "./useNav";
import { useSending } from "./useSending";
import { useSlipDock } from "./useSlipDock";
import { useStoredText } from "./useStored";
import type { StatusBody } from "../../src/core/wire.ts";
import "./styles/dock.css";

/** `status`: the one GET /api/status of the page load (main.tsx asked it), null when the server did not answer it.
 *  App holds the navigation (`useNav`: the open chat), the gate in front (`useSlipDock`), the Settings sheet, what the
 *  composer's two selects pick, and lays out what each pane shows; where the panes sit is `usePanes`, what the open chat
 *  shows is `useChatView`, what happens when a message is sent is `useSending`, how the chat scrolls is `Log`. */
export default function App(p: { status: StatusBody | null }) {
  const feed = useFeed(p.status);
  const { features, chats, conns, slips, turns } = feed;
  const panes = usePanes();
  const { show } = panes;
  const nav = useNav(show);
  const { selected, setSelected } = nav;
  const admin = p.status?.admin ?? true;
  // The model and effort of the composer's two selects: kept here, because every line App sends carries them.
  const [model, setModel] = useStoredText("model", "auto");
  const [effort, setEffort] = useStoredText("effort", "auto");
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
  const sending = useSending({ feed, selected, pick, turnRuns: view.turnRuns, setSelected });
  const { send } = sending;
  const { setFront } = dock;
  useEffect(() => {
    document.title = slips.length ? `(${slips.length}) luxebots` : "luxebots";
  }, [slips.length]);

  // The slip picked in the bell comes to the front, in the chat that owns it.
  const openSlip = useCallback(
    (id: string, chat: string | null) => {
      setFront(id);
      if (chat !== null) setSelected(chat);
      else show("chat");
    },
    [setFront, setSelected, show],
  );
  // The Settings sheet over the panes: its tab, `null` = shut. A bare /search or /memory pings its popover.
  const [sheet, setSheet] = useState<Tab | null>(null);
  const [ping, setPing] = useState<{ to: "search" | "memory" } | null>(null);
  const gear = useRef<HTMLButtonElement>(null);
  const closeSheet = useCallback(() => {
    setSheet(null);
    gear.current?.focus(); // the sheet took the focus when it opened: it goes back to the button
  }, []);
  // Tabs the server does not offer: the admin's and Routines (`admin`, `routines` of the one /api/status); Connections is `conns` null.
  const gone = useMemo(
    () => hiddenTabs(p.status?.admin ?? true, p.status?.routines ?? true),
    [p.status],
  );
  const [composerHasText, setComposerHasText] = useState(false); // there is text in the composer: a gate that opens leaves the focus there
  // A bare command opens its UI; where the UI is not on offer the bare line is sent, as before.
  const open = (ui: Opens, text: string) => {
    if (ui === "search" || ui === "memory") setPing({ to: ui });
    else if (gone.includes(ui) || (ui === "connections" && !conns)) void send(text);
    else setSheet(ui);
  };
  const titles = useMemo(() => Object.fromEntries(chats.map((c) => [c.id, c.title])), [chats]);
  const connsWaiting = Object.values(conns ?? {}).reduce((n, s) => n + s.requests.length, 0);

  // What each pane shows (a pane is built only while its tab is shown). The Work pane has the jobs and the checklist, so
  // the dock above the composer leaves them out while it is on screen.
  const body: Record<PaneId, () => ReactNode> = {
    chats: () => (
      <ChatsPane
        chats={chats}
        selected={selected}
        slips={slips}
        features={features}
        running={turns.running}
        onSelect={setSelected}
        onNew={nav.newChat}
      />
    ),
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
      />
    ),
    work: () => <WorkPane feed={feed} nav={nav} view={view} admin={admin} openSlip={openSlip} />,
    changes: () => (
      <ChangesPane chat={selected} subscribe={feed.subscribe} slips={slips} onOpenSlip={openSlip} />
    ),
    preview: () => <PreviewPane repo={feed.me?.repo ?? ""} declared={p.status?.preview ?? null} />,
    office: () => <OfficePane feed={feed} view={view} />,
  };

  return (
    <RepoRoot value={feed.me?.repo ?? ""}>
      <div className="app">
        {/* outside the panes: the Chat pane is hidden and inert while it has no slot, which would silence it */}
        <p className="sr-only" role="status">
          {dock.slip
            ? slipSays(dock.slip, features.find((f) => f.id === dock.slip?.channel)?.title)
            : ""}
        </p>
        <TopBar me={feed.me} panes={panes}>
          <Search
            chats={chats}
            features={features}
            open={nav.openHit}
            ping={ping?.to === "search" ? ping : null}
          />
          <Memory ping={ping?.to === "memory" ? ping : null} />
          {conns && (
            <div className="pop">
              <button
                type="button"
                title="Connect the chat apps and the inbox"
                aria-label={connsWaiting ? `Connections, ${connsWaiting} waiting` : "Connections"}
                aria-expanded={sheet === "connections"}
                onClick={() => setSheet(sheet === "connections" ? null : "connections")}
              >
                <Icon name="plug" />
                {connsWaiting > 0 && <b>{connsWaiting > 9 ? "9+" : connsWaiting}</b>}
              </button>
            </div>
          )}
          <div className="pop">
            <button
              type="button"
              ref={gear}
              title={p.status?.updates ? "Settings: an update is out" : "Settings"}
              aria-label={p.status?.updates ? "Settings, an update is out" : "Settings"}
              aria-expanded={sheet !== null}
              onClick={() => setSheet(sheet ? null : "account")}
            >
              <Icon name="settings" />
              {p.status?.updates && <b>1</b>}
            </button>
          </div>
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
        <PaneArea api={panes} body={body}>
          {sheet && (
            <Settings tab={sheet} setTab={setSheet} close={closeSheet} conns={conns} gone={gone}>
              {(tab) => (
                <SettingsPanel
                  tab={tab}
                  conns={conns}
                  reload={feed.loadConns}
                  onFlows={() => {
                    void feed.refreshSlips(); // gates come or go with the flow: the slips and the features are asked again
                    void feed.refreshFeatures();
                  }}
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
    </RepoRoot>
  );
}
