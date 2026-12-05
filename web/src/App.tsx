import {
  lazy,
  type ReactNode,
  Suspense,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import Account from "./components/Account.tsx";
import SlipCard from "./components/SlipCard.tsx";
import Bell from "./components/Bell.tsx";
import { RepoRoot } from "./blocks/Frame";
import { changeSlip } from "./changes";
import ChangesPane from "./components/ChangesPane.tsx";
import ChatHead from "./components/ChatHead.tsx";
import ChatsPane from "./components/ChatsPane.tsx";
import { forkable, waitingSlips } from "./chats";
import Composer, { type Draft } from "./components/Composer.tsx";
import Connections from "./components/Connections.tsx";
import { LeadDag } from "./components/Dag.tsx";
import {
  contextOf,
  gather,
  lastQueued,
  latestTodos,
  type Pic,
  type Queued,
  queuedOf,
  repoName,
  sentLines,
  showProgress,
} from "./dock";
import { chatView, ownedFeatures } from "./feed";
import Icon from "./components/Icon.tsx";
import Log from "./components/Log.tsx";
import Memory from "./components/Memory.tsx";
import Models from "./components/Models.tsx";
import Routines from "./components/Routines.tsx";
import Scorecard from "./components/Scorecard.tsx";
import Search from "./components/Search.tsx";
import Settings from "./components/Settings.tsx";
import { lobbyBody, post, type Sending } from "./api";
import {
  type Answer,
  answerBody,
  frontOf,
  headFeature,
  keepFront,
  shown,
  slipId,
  slipSays,
} from "./slips";
import Queue, { useQueues } from "./components/Queue.tsx";
import { useSlipKeys } from "./useSlipKeys";
import Jobs from "./components/Jobs.tsx";
import { type Act, agentsOf, type JobRow, jobRows } from "./jobrows";
import PaneArea, { usePanes } from "./components/PaneArea.tsx";
import PreviewPane from "./components/PreviewPane.tsx";
import type { PaneId } from "./panes";
import TopBar from "./components/TopBar.tsx";
import Work from "./components/Work.tsx";
import StatusLine from "./components/StatusLine.tsx";
import TeamStrip from "./components/TeamStrip.tsx";
import TodoPanel from "./components/TodoPanel.tsx";
import type {
  ForkBody,
  QueuedMsg,
  SlipMsg,
  StatusBody,
  StopBody,
  WithdrawBody,
} from "../../src/core/wire.ts";
import { hiddenTabs, INBOX, type ModelPick, type Opens, type Tab } from "./types";
import { useFeed } from "./useFeed";
import "./styles/dock.css";

const Office = lazy(() => import("./office/Office")); // three.js loads as its own chunk, after the page

/** `status`: the one GET /api/status of the page load (main.tsx asked it), null when the server did not answer it.
 *  App holds the navigation (the open chat, the gate in front, the Settings sheet), the actions (send, decide) and what
 *  each pane shows (`body`; where the panes sit is `usePanes`);
 *  what the open chat shows is `chatView`, how it scrolls is `Log`. */
export default function App(p: { status: StatusBody | null }) {
  const {
    features,
    msgs,
    notes,
    rate,
    me,
    chats,
    conns,
    checkJobs,
    queues,
    turns,
    startTurn,
    abortTurn,
    subscribe,
    load,
    notify,
    loadConns,
    slips,
    ready,
    refreshSlips,
    refreshFeatures,
    marks,
    markBack,
  } = useFeed(p.status);
  const panes = usePanes();
  const { show, visible } = panes;
  // The open chat: `""` default web chat, `web:<8hex>`, `vscode:<8hex>`. Survives reloads. Picking one brings the Chat
  // pane to the front (on a narrow screen it is one tab among the panes).
  const [selected, pickChat] = useState(() => localStorage.getItem("chat") ?? "");
  useEffect(() => localStorage.setItem("chat", selected), [selected]);
  const setSelected = useCallback(
    (chat: string) => {
      pickChat(chat);
      show("chat");
    },
    [show],
  );
  const newChat = () =>
    setSelected(
      `web:${Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, "0")).join("")}`,
    );
  // The slip picked in the bell (a `slipId`): it comes to the front, in the chat that owns it.
  const [front, setFront] = useState("");
  const openSlip = useCallback(
    (id: string, chat: string | null) => {
      setFront(id);
      if (chat !== null) setSelected(chat);
      else show("chat");
    },
    [setSelected, show],
  );
  // A search hit, or a row of the jobs and the agents: the line scrolls into view and flashes once it is on screen (collapsed cards have none).
  const [jump, setJump] = useState<{ id: number } | null>(null);
  const jumpTo = useCallback(
    (id: number) => {
      setJump({ id });
      show("chat");
    },
    [show],
  );
  const openHit = useCallback(
    (chat: string, id: number) => {
      setSelected(chat);
      setJump({ id });
    },
    [setSelected],
  );
  const clearJump = useCallback(() => setJump(null), []);
  // The Settings sheet over the panes: its tab, `null` = shut.
  // A bare /search or /memory pings its popover.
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
  // The model and effort of the composer's two selects: kept here, because every line App sends carries them.
  const [pick, setPick] = useState<ModelPick>(() => ({
    model: localStorage.getItem("model") ?? "auto",
    effort: localStorage.getItem("effort") ?? "auto",
  }));
  useEffect(() => {
    localStorage.setItem("model", pick.model);
    localStorage.setItem("effort", pick.effort);
  }, [pick]);
  const [composerHasText, setComposerHasText] = useState(false); // there is text in the composer: a gate that opens leaves the focus there
  // A bare command opens its UI; where the UI is not on offer the bare line is sent, as before.
  const open = (ui: Opens, text: string) => {
    if (ui === "search" || ui === "memory") setPing({ to: ui });
    else if (gone.includes(ui) || (ui === "connections" && !conns)) send(text);
    else setSheet(ui);
  };

  useEffect(() => load(selected), [selected, load]);
  // The slips come from the server's list, asked again when the chat changes (the stream may have missed one).
  // biome-ignore lint/correctness/useExhaustiveDependencies: the effect runs when the chat changes, whatever it reads
  useEffect(() => void refreshSlips(), [selected, refreshSlips]);

  // Slips: whatever waits on the human is pinned at the top of the chat (a feature's gate whichever chat is open, a
  // change or a tool call in its own chat); the bell lists them all. Features waiting at a gate still tell the composer.
  const waiting = useMemo(() => features.filter((f) => f.waiting), [features]);
  const prFeatures = useMemo(
    () =>
      features.filter((f) => f.pr != null || f.state === "shipping" || f.state === "ship_failed"),
    [features],
  );
  const retryPR = useCallback(
    async (fid: string) => {
      const r = await post<{ reply?: string }>("/api/git", { command: `/git retry ${fid}` });
      if (!r.ok) notify(selected, r.error);
      else if (r.body.reply) notify(selected, r.body.reply);
    },
    [notify, selected],
  );
  /** Stop, Steer or Revive one agent of the Agents table: null when the server took it (its note is a line in the chat), else why not. */
  const actOn = useCallback(
    async (row: JobRow, act: Act, text: string) => {
      if (!row.act) return "nothing to act on";
      const r = await post<{ note?: string }>(`/api/agents/${act}`, { ...row.act, text });
      if (!r.ok) return r.error;
      if (r.body.note) notify(selected, r.body.note);
      return null;
    },
    [notify, selected],
  );
  useEffect(() => {
    document.title = slips.length ? `(${slips.length}) luxebots` : "luxebots";
  }, [slips.length]);
  // Feature runs: features this chat owns load once; their agent traces become cards placed chronologically among the chat lines.
  const fids = useMemo(() => ownedFeatures(features, selected), [features, selected]);
  useEffect(() => fids.forEach(load), [fids, load]);

  const { items, gateTexts, steps, results, tasks, activity, turnCalls, turnResult, leadBusy } =
    useMemo(() => chatView(msgs, features, selected), [msgs, features, selected]);
  const docked = useMemo(() => shown(slips, selected), [slips, selected]);
  // The card the human is answering (typing a reject reason, or an answer on its way) keeps the dock: a tool call that
  // comes up meanwhile waits behind it, so its typed text and focus stay (`frontOf`).
  const [answering, setAnswering] = useState("");
  const reportAnswering = useCallback(
    (id: string, on: boolean) => setAnswering((c) => (on ? id : c === id ? "" : c)),
    [],
  );
  const slip = frontOf(docked, front, answering);
  // The bell's pick is for one slip: once that is answered or gone it is dropped, so a later slip is not held back.
  useEffect(() => setFront((f) => keepFront(slips, f)), [slips]);
  // The dock: what runs now, the agent's checklist, the lines sent (Up and Down in the composer).
  const turnRuns = turns.running.has(selected);
  const rows = useMemo(
    () =>
      jobRows({
        view: { items, steps, tasks, results, turnResult },
        features,
        checks: checkJobs,
        chat: selected,
        turnRuns,
      }),
    [items, steps, tasks, results, turnResult, features, checkJobs, selected, turnRuns],
  );
  const agentCount = useMemo(() => agentsOf(rows).filter((r) => r.kind !== "lead").length, [rows]);
  const todos = useMemo(() => latestTodos(msgs, selected), [msgs, selected]);
  const history = useMemo(() => sentLines(msgs, selected), [msgs, selected]);
  const titles = useMemo(() => Object.fromEntries(chats.map((c) => [c.id, c.title])), [chats]);

  /** Null when the server took the answer, else its reason: the slip shows it, and so does a line in the open chat. A 409
   *  says the slip is not there any more (answered elsewhere): the list is asked again. A taken answer's note (what a
   *  Reject put back, a gate's next step) is a line in the chat too, as the chat apps print it. */
  const answer = (m: SlipMsg) => async (a: Answer) => {
    const r = await post<{ note?: string }>("/api/slips/answer", answerBody(m, a));
    if (r.ok) {
      if (r.body.note) local(r.body.note);
      return null;
    }
    if (r.status === 409) refreshSlips();
    local(r.error);
    return r.error;
  };

  // Local-only feedback (never persisted): e.g. a 409 from the server.
  const local = (text: string) => notify(selected, text);

  // The one door: everything typed goes to the lobby (or, with "/", to the harness). A line that is no command starts a
  // turn when none runs, so the chat is busy from now on, before the server says so (`startTurn`); a refusal takes it back.
  // `sending` says how a line reaches a chat whose developer works (a steer, a follow-up) and the id it is known by.
  const deliver = async (text: string, images: Pic[], chat: string, sending: Sending = {}) => {
    const began = !text.startsWith("/") && startTurn(chat);
    const r = await post("/api/lobby", lobbyBody(text, chat, pick, images, sending));
    if (!r.ok) {
      if (began) abortTurn(chat);
      notify(chat, r.error);
    }
    return r.ok; // whether the server took it
  };
  const send = (text: string, chat = selected) => deliver(text, [], chat);

  // The open chat's turn runs: Enter steers it (a `/` command still goes at once), Ctrl+Enter or Ctrl+Q queues a
  // follow-up that the server keeps and sends when the turn ends (one per turn; `useQueues` only tells it which turns
  // ended), Alt+Up or Shift+Up takes the last queued message back, Esc stops the chat's turns and brings every queued
  // message back. What comes back lands in the composer, before whatever is typed there.
  const queue = useQueues(queues, turns.ended, marks);
  const [refill, setRefill] = useState<{ text: string; images: Pic[]; n: number } | null>(null);
  const give = (drafts: readonly Queued[]) => {
    if (drafts.length) setRefill((r) => ({ ...gather(drafts), n: (r?.n ?? 0) + 1 }));
  };
  // A steer's request, by its id: taking it back waits for it to land (a withdraw that runs first would find nothing).
  const inflight = useRef(new Map<string, Promise<boolean>>());
  const postSteer = (chat: string, m: Queued) => {
    const sent = deliver(m.text, m.images, chat, { kind: "steer", id: m.id });
    inflight.current.set(m.id, sent);
    void sent.then((ok) => {
      inflight.current.delete(m.id);
      if (ok) return;
      queue.dropSteer(chat, m.id); // refused: the page has said why, and the text goes back to the composer
      give([m]);
    });
  };
  const steer = (chat: string, m: Queued) => {
    queue.steer(chat, m);
    postSteer(chat, m);
  };
  const onSend = (d: Draft) => {
    if (!d.text.trim() && d.images.length === 0) return;
    if (d.text.startsWith("/") || !turnRuns) void deliver(d.text, d.images, selected);
    else steer(selected, { id: crypto.randomUUID(), text: d.text, images: d.images });
  };
  // The server keeps the follow-up: it goes into the queue while a turn runs, and starts one when none does.
  const onFollowUp = (d: Draft) => {
    if (!d.text.trim() && d.images.length === 0) return;
    if (turnRuns && !d.text.startsWith("/")) {
      const m = { id: crypto.randomUUID(), text: d.text, images: d.images };
      // refused (not logged in, an image too big): `deliver` has said why, and the text goes back to the composer
      void deliver(m.text, m.images, selected, { kind: "follow_up", id: m.id }).then((ok) => {
        if (!ok) give([m]);
      });
    } else onSend(d);
  };
  /** A new chat from the human's message at log row `row` of the open chat; it opens, with the message in its composer, or
   *  (`resend`) with these words sent in it at once. A refusal (a message of an older build) is a line in the open chat. */
  const forkFrom = async (row: number, resend: string | null) => {
    const r = await post<ForkBody>("/api/chats/fork", { channel: selected, message: row });
    if (!r.ok) return local(r.error);
    setSelected(r.body.channel);
    if (resend === null) setRefill((f) => ({ text: r.body.text, images: [], n: (f?.n ?? 0) + 1 }));
    else void deliver(resend, [], r.body.channel);
  };
  /** A follow-up, whole, out of the server's queue (Edit, Delete, Alt+Up, Steer now): null when it left already (it was
   *  sent, or another tab took it). */
  const takeCard = async (chat: string, id: string): Promise<Queued | null> => {
    const r = await post<{ item: QueuedMsg | null }>("/api/queue/take", { chat, id });
    if (!r.ok) {
      notify(chat, r.error);
      return null;
    }
    return r.body.item && queuedOf(r.body.item);
  };
  /** A steer back into the composer, if the developer has not got it (a withdraw wins only then). A second press while
   *  the withdraw is on its way does nothing (`taking`). */
  const takeBack = async (chat: string, m: Queued) => {
    const card = queue.now(chat).steer.find((s) => s.id === m.id);
    if (!card || card.taking) return;
    queue.taking(chat, m.id, true);
    if ((await inflight.current.get(m.id)) === false) return; // refused: it came back already
    const r = await post<WithdrawBody>("/api/lobby/withdraw", { chat, id: m.id });
    if (!r.ok) {
      queue.taking(chat, m.id, false);
      return notify(chat, r.error);
    }
    if (r.body.removed) {
      queue.dropSteer(chat, m.id);
      markBack([m.id]);
      give([m]);
    } else {
      queue.reached(chat, m.id);
      notify(chat, "That message is already with the developer: it can no longer be taken back.");
    }
  };
  const onDequeue = () => {
    const last = lastQueued(queue.now(selected));
    if (!last) return;
    if (last.kind === "steer") return void takeBack(selected, last.item);
    void takeCard(selected, last.id).then((m) => {
      if (m) give([m]);
    });
  };
  /** Send next: the server runs the chat's queue again, and sends its first card when no turn runs. */
  const onNext = async () => {
    const r = await post("/api/queue/next", { chat: selected });
    if (!r.ok) local(r.error);
  };
  const onStop = async () => {
    const chat = selected;
    const snap = queue.now(chat); // before the server answers: the steers' images are only here
    const r = await post<StopBody>("/api/lobby/stop", { chat });
    if (!r.ok) return local(r.error);
    markBack(r.body.back.map((b) => b.id));
    give(queue.giveBack(chat, snap, r.body.back, r.body.follow_ups));
  };
  // A tool call waits in the open chat: Ctrl+Enter approves it, Esc denies it (`useSlipKeys`), also while a card being
  // answered keeps the dock (the composer's note says it waits).
  const { slip: composerSlip, approve } = useSlipKeys(
    docked.find((a) => a.kind === "tool"),
    answer,
  );

  /** The open tab of the Settings sheet, with what only App can give it. */
  const panel = (tab: Tab) => {
    switch (tab) {
      case "account":
        return <Account />;
      case "models":
        return (
          <Models
            onFlows={() => {
              refreshSlips(); // gates come or go with the flow: the slips and the features are asked again
              refreshFeatures();
            }}
          />
        );
      case "connections":
        return (
          conns && (
            <Connections
              conns={conns}
              reload={loadConns}
              fetchInbox={() => {
                send("/inbox", INBOX); // as if typed in the Inbox chat
                setSelected(INBOX);
              }}
            />
          )
        );
      case "routines":
        return <Routines />;
      case "scorecard":
        return <Scorecard apply={(n) => send(`/retro apply ${n}`)} />; // the open chat's developer does it
    }
  };

  const connsWaiting = Object.values(conns ?? {}).reduce((n, s) => n + s.requests.length, 0);
  const slipsWaiting = useMemo(
    () => waitingSlips(slips, features, chats),
    [slips, features, chats],
  );
  const progress = todos && showProgress(todos, turnRuns) ? todos : null;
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
        onNew={newChat}
      />
    ),
    chat: () => (
      <>
        <ChatHead
          chats={chats}
          selected={selected}
          list={visible.has("chats")}
          admin={p.status?.admin ?? true}
          onSelect={setSelected}
          onNew={newChat}
          onSend={send}
        />
        {slip && (
          <div className="gate-dock">
            <SlipCard
              key={`${slipId(slip)}|${slip.kind === "gate" ? slip.id : ""}`}
              fid={headFeature(slip, fids)}
              slip={slip}
              composerHasText={composerHasText}
              onAnswering={reportAnswering}
              onAnswer={answer(slip)}
            />
          </div>
        )}
        <Log
          key={selected}
          chat={selected}
          subscribe={subscribe}
          items={items}
          steps={steps}
          tasks={tasks}
          results={results}
          gateTexts={gateTexts}
          jump={jump}
          onJumped={clearJump}
          running={turnRuns}
          marks={marks}
          waiting={new Set(queue.of(selected).steer.map((s) => s.id))}
          shown={visible.has("chat")}
          forking={
            forkable(selected)
              ? {
                  fork: (row) => void forkFrom(row, null),
                  resend: (row, text) => void forkFrom(row, text),
                }
              : null
          }
        />
        <div className="dock">
          {!visible.has("work") && (
            <Jobs rows={rows} onJump={jumpTo} onAgents={() => show("work")} />
          )}
          {!visible.has("work") && progress && <TodoPanel todos={progress} />}
          <Queue
            queue={queue.of(selected)}
            onPromote={(id) =>
              void takeCard(selected, id).then((m) => {
                if (m) steer(selected, m);
              })
            }
            onEdit={(id) =>
              void takeCard(selected, id).then((m) => {
                if (m) give([m]);
              })
            }
            onTakeBack={(id) => {
              const m = queue.now(selected).steer.find((s) => s.id === id);
              if (m) void takeBack(selected, m);
            }}
            onDelete={(id) => void takeCard(selected, id)}
            onNext={onNext}
            turnRuns={turnRuns}
          />
        </div>
        <Composer
          features={features.map((f) => f.id)}
          waiting={waiting.flatMap((f) => (f.waiting ? [{ id: f.id, ...f.waiting }] : []))}
          pick={pick}
          onPick={setPick}
          turnRuns={turnRuns}
          history={history}
          refill={refill}
          queued={lastQueued(queue.of(selected)) !== null}
          slip={composerSlip}
          onSend={onSend}
          onFollowUp={onFollowUp}
          onDequeue={onDequeue}
          onApprove={(ok) => void approve(ok)}
          onStop={onStop}
          onOpen={open}
          onTyping={setComposerHasText}
        />
        <StatusLine
          repo={me ? repoName(me.repo) : ""}
          context={contextOf(msgs, selected)}
          cost={chats.find((c) => c.id === selected)?.cost_usd ?? 0}
          rate={rate}
          agents={agentCount}
          onAgents={() => show("work")}
        />
      </>
    ),
    work: () => (
      <Work
        waiting={slipsWaiting}
        onOpen={(n) => openSlip(n.id, n.chat)}
        prs={prFeatures}
        onRetryPR={(fid) => void retryPR(fid)}
        todos={progress}
        rows={rows}
        onJump={jumpTo}
        onAct={p.status?.admin === false ? undefined : actOn}
      />
    ),
    changes: () => {
      const slip = changeSlip(slips, selected);
      return (
        <ChangesPane
          chat={selected}
          subscribe={subscribe}
          onOpenSlip={slip ? () => openSlip(slipId(slip), selected) : null}
        />
      );
    },
    preview: () => <PreviewPane repo={me?.repo ?? ""} declared={p.status?.preview ?? null} />,
    office: () => (
      <section className="stage">
        <Suspense fallback={null}>
          <Office subscribe={subscribe} rate={rate} />
        </Suspense>
        <div className="hud">
          <TeamStrip activity={activity} leadBusy={leadBusy} />
          {turnCalls.length > 0 && (
            <LeadDag
              calls={turnCalls}
              tasks={tasks}
              results={results}
              turn={turnResult}
              busy={leadBusy}
            />
          )}
          {rate?.status === "rejected" && (
            <span className="chip failed">Quota hit, waiting for the reset</span>
          )}
        </div>
      </section>
    ),
  };

  return (
    <RepoRoot value={me?.repo ?? ""}>
      <div className="app">
        {/* outside the panes: the Chat pane is hidden and inert while it has no slot, which would silence it */}
        <p className="sr-only" role="status">
          {slip ? slipSays(slip, features.find((f) => f.id === slip.channel)?.title) : ""}
        </p>
        <TopBar me={me} panes={panes}>
          <Search
            chats={chats}
            features={features}
            open={openHit}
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
              title="Settings"
              aria-label="Settings"
              aria-expanded={sheet !== null}
              onClick={() => setSheet(sheet ? null : "account")}
            >
              <Icon name="settings" />
            </button>
          </div>
          <Bell
            notes={notes}
            features={features}
            slips={slips}
            selected={selected}
            onChat={setSelected}
            onSlip={openSlip}
            conns={conns}
            setSheet={setSheet}
            ended={turns.ended}
            titles={titles}
            ready={ready}
          />
        </TopBar>
        <PaneArea api={panes} body={body}>
          {sheet && (
            <Settings tab={sheet} setTab={setSheet} close={closeSheet} conns={conns} gone={gone}>
              {panel}
            </Settings>
          )}
        </PaneArea>
      </div>
    </RepoRoot>
  );
}
