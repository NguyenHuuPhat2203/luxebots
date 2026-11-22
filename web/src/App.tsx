import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import AskCard from "./AskCard";
import Bell from "./Bell";
import ChatList from "./ChatList";
import Composer, { type Pick, stored } from "./Composer";
import { LeadDag } from "./Dag";
import { chatView, ownedFeatures } from "./feed";
import Icon from "./Icon";
import Log from "./Log";
import Memory from "./Memory";
import Search from "./Search";
import Settings from "./Settings";
import { post } from "./shared";
import Sidebar from "./Sidebar";
import TeamStrip from "./TeamStrip";
import type { FeatureSummary, StatusBody } from "../../src/wire.ts";
import { hiddenTabs, INBOX, type Msg, type Opens, ROUTINES_PROBE, type Tab } from "./types";
import { useFeed } from "./useFeed";
const Office = lazy(() => import("./office/Office")); // three.js loads as its own chunk, after the page

/** `status`: the one GET /api/status of the page load (main.tsx asked it), null when the server did not answer it.
 *  App holds the navigation (the open chat, the gate in front, the Settings sheet), the actions (send, decide) and the layout;
 *  what the open chat shows is `chatView`, how it scrolls is `Log`. */
export default function App(p: { status: StatusBody | null }) {
  const { features, msgs, notes, rate, me, chats, conns, subscribe, load, notify, loadConns } =
    useFeed(p.status);
  // The open chat: `""` default web chat, `web:<8hex>`, `vscode:<8hex>`. Survives reloads.
  const [selected, setSelected] = useState(() => localStorage.getItem("chat") ?? "");
  useEffect(() => localStorage.setItem("chat", selected), [selected]);
  const newChat = () =>
    setSelected(
      `web:${Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, "0")).join("")}`,
    );
  // The gate picked in the bell: its slip comes to the front, in the chat that owns it.
  const [front, setFront] = useState("");
  const openGate = useCallback((f: FeatureSummary) => {
    setFront(f.id);
    if (f.chat !== null) setSelected(f.chat);
  }, []);
  // A search hit: its chat opens; once its line is on screen (collapsed cards have none) it scrolls into view and flashes.
  const [jump, setJump] = useState<{ id: number } | null>(null);
  const openHit = useCallback((chat: string, id: number) => {
    setSelected(chat);
    setJump({ id });
  }, []);
  const clearJump = useCallback(() => setJump(null), []);
  // The Settings sheet over the stage: its tab, `null` = shut. A bare /search or /memory pings its popover.
  const [sheet, setSheet] = useState<Tab | null>(null);
  const [ping, setPing] = useState<{ to: "search" | "memory" } | null>(null);
  const gear = useRef<HTMLButtonElement>(null);
  const closeSheet = useCallback(() => {
    setSheet(null);
    gear.current?.focus(); // the sheet took the focus when it opened: it goes back to the button
  }, []);
  // Tabs the server does not offer: the admin's (`admin` of the one /api/status), Routines (404 on a company server, asked once); Connections is `conns` null.
  const [noRoutines, setNoRoutines] = useState(false);
  useEffect(() => {
    fetch(ROUTINES_PROBE)
      .then((r) => (r.status === 403 || r.status === 404) && setNoRoutines(true))
      .catch(() => {});
  }, []);
  const gone = useMemo(
    () => hiddenTabs(p.status?.admin ?? true, noRoutines),
    [p.status, noRoutines],
  );
  // A bare command opens its UI; where the UI is not on offer the bare line is sent, as before.
  const open = (ui: Opens, text: string) => {
    if (ui === "search" || ui === "memory") setPing({ to: ui });
    else if (gone.includes(ui) || (ui === "connections" && !conns)) send(text, stored());
    else setSheet(ui);
  };

  useEffect(() => load(selected), [selected, load]);

  // Gates: any feature waiting on a human pops its slip over the stage, whichever channel is open.
  const waiting = useMemo(() => features.filter((f) => f.waiting), [features]);
  useEffect(() => {
    for (const f of waiting) load(f.id);
  }, [waiting, load]);
  useEffect(() => {
    document.title = waiting.length ? `(${waiting.length}) luxebots` : "luxebots";
  }, [waiting.length]);
  // Feature runs: features this chat owns load once; their agent traces become cards placed chronologically among the chat lines.
  const fids = useMemo(() => ownedFeatures(features, selected), [features, selected]);
  useEffect(() => fids.forEach(load), [fids, load]);

  const { asks, items, slips, steps, results, tasks, activity, turnCalls, turnResult, leadBusy } =
    useMemo(() => chatView(msgs, features, selected), [msgs, features, selected]);
  const gate = asks.find((g) => g.f.id === front) ?? asks[0];

  /** Null when the server took the decision, else its reason: the slip shows it, and so does a line in the open chat. */
  const decide =
    (fid: string, m: Extract<Msg, { type: "ask" }>) =>
    async (approved: boolean, reason: string, output?: object) => {
      const r = await post(`/api/features/${fid}/decide`, {
        gate: m.gate,
        task_id: m.task_id,
        approved,
        reason: reason || undefined,
        output,
      });
      if (r.ok) return null;
      local(r.error);
      return r.error;
    };

  // Local-only feedback (never persisted): e.g. a 409 from the server.
  const local = (text: string) => notify(selected, text);

  // The one door: everything typed goes to the lobby (or, with "/", to the harness).
  const send = async (text: string, pick: Pick, chat = selected) => {
    const r = await post("/api/lobby", { text, chat, ...pick });
    if (!r.ok) local(r.error);
  };

  const connsWaiting = Object.values(conns ?? {}).reduce((n, s) => n + s.requests.length, 0);

  return (
    <div className="app">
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
        {sheet && (
          <Settings
            tab={sheet}
            setTab={setSheet}
            close={closeSheet}
            conns={conns}
            gone={gone}
            reloadConns={loadConns}
            fetchInbox={() => {
              send("/inbox", stored(), INBOX); // as if typed in the Inbox chat
              setSelected(INBOX);
            }}
            apply={(n) => send(`/steer apply ${n}`, stored())} // the open chat's developer does it
          />
        )}
      </section>
      <aside className="panel">
        <Sidebar rate={rate} me={me}>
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
                title="Connect the chat apps and the Outlook inbox"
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
            selected={selected}
            onChat={setSelected}
            onGate={openGate}
            conns={conns}
            setSheet={setSheet}
          />
        </Sidebar>
        <ChatList
          chats={chats}
          selected={selected}
          onSelect={setSelected}
          onNew={newChat}
          onSend={(t) => send(t, stored())}
        />
        {gate && (
          <div className="gate-dock">
            <AskCard
              key={gate.ask.id}
              fid={gate.f.id}
              gate={gate.ask.gate}
              text={gate.ask.text}
              data={gate.ask.data}
              onDecide={decide(gate.f.id, gate.ask)}
            />
          </div>
        )}
        <p className="sr-only" role="status">
          {gate ? `${gate.f.title || gate.f.id}: the ${gate.ask.gate} gate is waiting for you` : ""}
        </p>
        <Log
          key={selected}
          chat={selected}
          subscribe={subscribe}
          items={items}
          steps={steps}
          tasks={tasks}
          results={results}
          slips={slips}
          jump={jump}
          onJumped={clearJump}
        />
        <Composer
          features={features.map((f) => f.id)}
          waiting={waiting.flatMap((f) => (f.waiting ? [{ id: f.id, ...f.waiting }] : []))}
          onSend={send}
          onOpen={open}
        />
      </aside>
    </div>
  );
}
