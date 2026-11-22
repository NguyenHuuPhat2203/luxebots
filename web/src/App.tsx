import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import AgentCard from "./AgentCard";
import AskCard from "./AskCard";
import ChatList from "./ChatList";
import Composer, { type Pick, stored } from "./Composer";
import { LeadDag } from "./Dag";
import { subagents } from "./feed";
import FeatureRun, { featureRuns, type Run } from "./FeatureRun";
import Settings from "./Settings";
import { linkify, post } from "./shared";
import Sidebar from "./Sidebar";
import TeamStrip from "./TeamStrip";
import Transcript from "./Transcript";
import type { FeatureSummary, StatusBody } from "../../src/wire.ts";
import { FEEDS, hiddenTabs, INBOX, type Msg, type Opens, ROUTINES_PROBE, type Tab, type Trace } from "./types";
import { useFeed } from "./useFeed";
const Office = lazy(() => import("./office/Office")); // three.js loads as its own chunk, after the page

/** `status`: the one GET /api/status of the page load (main.tsx asked it), null when the server did not answer it. */
export default function App(p: { status: StatusBody | null }) {
  const { features, msgs, rate, me, chats, conns, subscribe, load, notify, loadConns } = useFeed(p.status);
  // The open chat: `""` default web chat, `web:<8hex>`, `vscode:<8hex>`. Survives reloads.
  const [selected, setSelected] = useState(() => localStorage.getItem("chat") ?? "");
  useEffect(() => localStorage.setItem("chat", selected), [selected]);
  const newChat = () =>
    setSelected(`web:${Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, "0")).join("")}`);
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
  // The Settings sheet over the stage: its tab, `null` = shut. A bare /search or /memory pings its popover.
  const [sheet, setSheet] = useState<Tab | null>(null);
  const [ping, setPing] = useState<{ to: "search" | "memory" } | null>(null);
  // Tabs the server does not offer: the admin's (`admin` of the one /api/status), Routines (404 on a company server, asked once); Connections is `conns` null.
  const [noRoutines, setNoRoutines] = useState(false);
  useEffect(() => {
    fetch(ROUTINES_PROBE).then((r) => (r.status === 403 || r.status === 404) && setNoRoutines(true)).catch(() => {});
  }, []);
  const gone = useMemo(() => hiddenTabs(p.status?.admin ?? true, noRoutines), [p.status, noRoutines]);
  // A bare command opens its UI; where the UI is not on offer the bare line is sent, as before.
  const open = (ui: Opens, text: string) => {
    if (ui === "search" || ui === "memory") setPing({ to: ui });
    else if (gone.includes(ui) || (ui === "connections" && !conns)) send(text, stored());
    else setSheet(ui);
  };
  const log = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  useEffect(() => load(selected), [selected, load]);

  // Gates: any feature waiting on a human pops its slip over the stage, whichever channel is open.
  const waiting = useMemo(() => features.filter((f) => f.waiting), [features]);
  useEffect(() => {
    for (const f of waiting) load(f.id);
  }, [waiting, load]);
  useEffect(() => {
    document.title = waiting.length ? `(${waiting.length}) luxebots` : "luxebots";
  }, [waiting.length]);
  const asks = waiting.flatMap((f) => {
    const w = f.waiting;
    const ask = w && msgs.findLast((m): m is Extract<Msg, { type: "ask" }> => m.type === "ask" && m.feature_id === f.id && m.gate === w.gate && m.task_id === w.task_id);
    return ask ? [{ f, ask }] : [];
  });
  const gate = asks.find((g) => g.f.id === front) ?? asks[0];
  // The open chat is the transcript (developer chat + command replies).
  const shown = msgs.filter((m) => m.feature_id === selected);
  const lastTrace = shown.findLast((m) => m.type === "trace");

  const { steps, results, tasks, top, activity } = subagents(shown);
  // Feature runs: features this chat owns load once; their agent traces become cards
  // placed chronologically (by row id) among the chat lines.
  const fids = useMemo(() => features.filter((f) => f.chat === selected).map((f) => f.id), [features, selected]);
  useEffect(() => fids.forEach(load), [fids, load]);
  const runs = featureRuns(msgs.filter((m): m is Trace => m.type === "trace" && fids.includes(m.feature_id)));
  const slips = new Set(msgs.flatMap((m) => (m.type === "ask" && fids.includes(m.feature_id) ? [m.text.split("\n\nMemory (kept if you approve):")[0]] : [])));
  const items: (Msg | Run)[] = [...top];
  for (const r of runs) {
    const at = items.findIndex((m) => !("rows" in m) && m.id !== undefined && m.id > r.at);
    items.splice(at < 0 ? items.length : at, 0, r);
  }
  // Current developer turn = everything after the last human line: its Agent calls fan out in parallel.
  const turnStart = shown.findLastIndex((m) => m.type === "human");
  const turnMsgs = shown.slice(turnStart + 1);
  const turnCalls = turnMsgs.filter((m): m is Trace => m.type === "trace" && m.kind === "tool_use" && m.tool === "Agent" && !!m.call && !m.parent);
  const turnResult = turnMsgs.findLast((m): m is Trace => m.type === "trace" && m.kind === "result" && !m.parent);
  const leadBusy =
    (lastTrace?.type === "trace" && lastTrace.role === "software-engineer" && lastTrace.kind === "delta") || Object.values(activity).includes("running");

  // biome-ignore lint/correctness/useExhaustiveDependencies: the transcript growing, or its last line changing, is the trigger; the effect reads neither
  useLayoutEffect(() => {
    const el = log.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [shown.length, shown[shown.length - 1]]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `items.length` is the trigger, the hit's line may only appear later; the effect reads only `jump`
  useEffect(() => {
    const el = jump && log.current?.querySelector<HTMLElement>(`:scope > [data-row="${jump.id}"]`);
    if (!el) return;
    stick.current = false;
    el.scrollIntoView({ block: "center" });
    el.classList.add("flash");
    setTimeout(() => el.classList.remove("flash"), 1600);
    setJump(null);
  }, [jump, items.length]);

  const decide = (fid: string, m: Extract<Msg, { type: "ask" }>) => async (approved: boolean, reason: string, output?: object) => {
    const r = await post(`/api/features/${fid}/decide`, { gate: m.gate, task_id: m.task_id, approved, reason: reason || undefined, output });
    if (!r.ok) local((await r.json()).error ?? `error ${r.status}`);
  };

  // Local-only feedback (never persisted): e.g. a 409 from the server.
  const local = (text: string) => notify(selected, text);

  // The one door: everything typed goes to the lobby (or, with "/", to the harness) and
  // the view jumps to the lobby so the reply is visible.
  const send = async (text: string, pick: Pick, chat = selected) => {
    stick.current = true;
    const r = await post("/api/lobby", { text, chat, ...pick });
    if (!r.ok) local((await r.json()).error ?? `error ${r.status}`);
  };

  return (
    <div className="app">
      <section className="stage">
        <Suspense fallback={null}><Office subscribe={subscribe} rate={rate} /></Suspense>
        <div className="hud">
          <TeamStrip activity={activity} leadBusy={leadBusy} />
          {turnCalls.length > 0 && <LeadDag calls={turnCalls} tasks={tasks} results={results} turn={turnResult} busy={leadBusy} />}
          {rate?.status === "rejected" && <span className="chip failed">Quota hit, waiting for the reset</span>}
        </div>
        {sheet && (
          <Settings
            tab={sheet}
            setTab={setSheet}
            close={() => setSheet(null)}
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
        <Sidebar rate={rate} me={me} subscribe={subscribe} features={features} selected={selected} onChat={setSelected} onGate={openGate} chats={chats} onHit={openHit} conns={conns} sheet={sheet} setSheet={setSheet} ping={ping} />
        <ChatList chats={chats} selected={selected} onSelect={setSelected} onNew={newChat} onSend={(t) => send(t, stored())} />
        {gate && (
          <div className="gate-dock">
            <AskCard key={gate.ask.id} fid={gate.f.id} gate={gate.ask.gate} text={gate.ask.text} data={gate.ask.data} live onDecide={decide(gate.f.id, gate.ask)} />
          </div>
        )}
        <div
          className="log"
          ref={log}
          onScroll={(e) => {
            const el = e.currentTarget;
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          }}
        >
          {items.map((m, i) =>
            "rows" in m ? (
              <FeatureRun key={m.key} run={m} slips={slips} />
            ) : m.type === "trace" && m.kind === "tool_use" && m.tool === "Agent" && m.call ? (
              <AgentCard key={m.id ?? m.call} call={m} steps={steps.get(m.call) ?? []} task={tasks.get(m.call)} result={results.get(m.call)} />
            ) : m.type === "trace" ? (
              <Transcript key={m.id ?? `live${i}`} m={m} />
            ) : m.type === "ask" ? (
              <AskCard key={m.id ?? i} gate={m.gate} text={m.text} data={m.data} live={false} onDecide={() => {}} />
            ) : m.type === "human" ? (
              <div key={m.id ?? i} className="line human" data-row={m.id}>▶ <b>you</b> {m.told && <span className="told">while it works</span>}{m.text}</div>
            ) : m.type === "notify" ? (
              <div key={m.id ?? i} className={FEEDS.includes(m.feature_id) ? "line note mail" : "line note"} data-row={m.id}>• {linkify(m.text)}</div>
            ) : null,
          )}
        </div>
        <Composer features={features.map((f) => f.id)} waiting={waiting.flatMap((f) => (f.waiting ? [{ id: f.id, ...f.waiting }] : []))} onSend={send} onOpen={open} />
      </aside>
    </div>
  );
}
