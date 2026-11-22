import { Suspense, lazy, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import AgentCard from "./AgentCard";
import FeatureRun, { featureRuns, type Run } from "./FeatureRun";
import AskCard from "./AskCard";
import ChatList from "./ChatList";
import Composer, { stored, type Pick } from "./Composer";
import { LeadDag } from "./Dag";
import Settings from "./Settings";
import { linkify } from "./shared";
import Sidebar, { type Me } from "./Sidebar";
import Transcript from "./Transcript";
import TeamStrip, { type Activity } from "./TeamStrip";
const Office = lazy(() => import("./office/Office")); // three.js loads as its own chunk, after the page
import { FEEDS, INBOX, PROBE, type Chat, type Connections, type Feature, type Msg, type Opens, type RateLimit, type Tab, type Trace } from "./types";

const post = (url: string, body: unknown) =>
  fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

/** Subagent task statuses that end a run (TaskUpdated/TaskNotification). */
const TERMINAL: Record<string, true> = { completed: true, failed: true, killed: true, stopped: true };

/** Append a batch to the transcript. Streaming model:
 *  - `delta` with `input.start` opens a live line (a tool call streams its JSON into it);
 *  - other `delta`s append to the last live line of the same feature/role/parent;
 *  - `text` replaces the live text line, `tool_use` replaces the live line with the same `call`;
 *  - `task` (subagent progress) replaces the previous task line with the same `call`. */
function merge(prev: Msg[], batch: Msg[]): Msg[] {
  const out = prev.slice();
  const same = (o: Msg, m: Trace) =>
    o.type === "trace" && o.feature_id === m.feature_id && o.role === m.role && (o.parent ?? null) === (m.parent ?? null);
  const findLast = (pred: (o: Trace) => boolean, withinTurn = false) => {
    for (let i = out.length - 1; i >= 0; i--) {
      const o = out[i];
      if (withinTurn && o.type === "human") return -1;
      if (o.type === "trace" && pred(o)) return i;
    }
    return -1;
  };
  for (const m of batch) {
    if (m.type === "trace") {
      const flag = m.kind === "delta" ? (m.input as { start?: boolean; json?: boolean } | null | undefined) : null;
      let i = -1;
      // a tool call's JSON pieces (input.json) extend its block (which has `tool`); text pieces extend a text block
      if (m.kind === "delta" && !flag?.start) i = findLast((o) => o.kind === "delta" && !!o.tool === !!flag?.json && same(o, m));
      else if (m.kind === "text") i = findLast((o) => o.kind === "delta" && !o.tool && same(o, m));
      else if (m.kind === "tool_use") i = findLast((o) => o.kind === "delta" && o.call === m.call && same(o, m));
      else if (m.kind === "task") i = findLast((o) => o.kind === "task" && o.call === m.call);
      // Background subagents make the CLI emit several (cumulative) results per turn: keep one.
      else if (m.kind === "result" && m.input) i = findLast((o) => o.kind === "result" && same(o, m), true);
      if (i >= 0) {
        const o = out[i] as Trace;
        out[i] = m.kind === "delta" ? { ...o, text: o.text + m.text } : m;
        continue;
      }
    }
    out.push(m);
  }
  return out;
}

export default function App() {
  const [features, setFeatures] = useState<Feature[]>([]);
  const [msgs, setMsgs] = useState<Msg[]>([]);
  const [rate, setRate] = useState<RateLimit | null>(null);
  const [me, setMe] = useState<Me | null>(null);
  const loaded = useRef(new Set<string>());
  const [chats, setChats] = useState<Chat[]>([]);
  // The open chat: `""` default web chat, `web:<8hex>`, `vscode:<8hex>`. Survives reloads.
  const [selected, setSelected] = useState(() => localStorage.getItem("chat") ?? "");
  useEffect(() => localStorage.setItem("chat", selected), [selected]);
  const refreshChats = useCallback(async () => {
    const r = await fetch("/api/chats");
    if (r.ok) setChats(await r.json());
  }, []);
  const newChat = () =>
    setSelected("web:" + Array.from(crypto.getRandomValues(new Uint8Array(4)), (b) => b.toString(16).padStart(2, "0")).join(""));
  // The gate picked in the bell: its slip comes to the front, in the chat that owns it.
  const [front, setFront] = useState("");
  const openGate = useCallback((f: Feature) => {
    setFront(f.id);
    if (f.chat !== null) setSelected(f.chat);
  }, []);
  // A search hit: its chat opens; once its line is on screen (collapsed cards have none) it scrolls into view and flashes.
  const [jump, setJump] = useState<{ id: number } | null>(null);
  const openHit = useCallback((chat: string, id: number) => {
    setSelected(chat);
    setJump({ id });
  }, []);
  // The chat apps (personal install only: `null` when the server has none, which hides the button).
  const [conns, setConns] = useState<Connections | null>(null);
  // The Settings sheet over the stage: its tab, `null` = shut. A bare /search or /memory pings its popover.
  const [sheet, setSheet] = useState<Tab | null>(null);
  const openConns = useCallback((open: boolean) => open && setSheet("connections"), []);
  const [ping, setPing] = useState<{ to: "search" | "memory" } | null>(null);
  // Tabs the server does not offer (403: not an admin, 404: company server), asked once; Connections is `conns` null.
  const [gone, setGone] = useState<readonly Tab[]>([]);
  useEffect(() => {
    for (const [tab, url] of Object.entries(PROBE) as [Tab, string][])
      fetch(url).then((r) => (r.status === 403 || r.status === 404) && setGone((g) => [...g, tab])).catch(() => {});
  }, []);
  // A bare command opens its UI; where the UI is not on offer the bare line is sent, as before.
  const open = (ui: Opens, text: string) => {
    if (ui === "search" || ui === "memory") setPing({ to: ui });
    else if (gone.includes(ui) || (ui === "connections" && !conns)) send(text, stored());
    else setSheet(ui);
  };
  const loadConns = useCallback(async () => {
    try {
      const r = await fetch("/api/connections");
      if (r.ok) setConns(await r.json());
      else if (r.status === 404) setConns(null);
    } catch {} // server down: keep what we have; the next poll or stream message asks again
  }, []);
  const log = useRef<HTMLDivElement>(null);
  const stick = useRef(true);

  const refresh = useCallback(async () => {
    const r = await fetch("/api/features");
    if (r.ok) setFeatures(await r.json());
  }, []);
  useEffect(() => {
    fetch("/api/status").then(async (r) => {
      if (!r.ok) return;
      const s = await r.json();
      setRate(s.rate_limit);
      setMe({ repo: s.repo, repos: s.repos, user: s.user });
    });
  }, []);
  // Raw SSE feed for views that need every event as-is (the office animates tool calls that
  // the transcript merges in place).
  const listeners = useRef(new Set<(m: Msg) => void>());
  const subscribe = useCallback((fn: (m: Msg) => void) => {
    listeners.current.add(fn);
    return () => void listeners.current.delete(fn);
  }, []);

  useEffect(() => {
    refresh();
    refreshChats();
    loadConns();
    let chatTimer = 0;
    const es = new EventSource("/api/stream"); // auto-reconnects natively
    // Deltas arrive many times per second: coalesce into one state update per frame.
    let pending: Msg[] = [];
    let raf = 0;
    const flush = () => {
      raf = 0;
      const batch = pending;
      pending = [];
      // `project`: the server now shows another repo (picker or an editor turn): start over.
      if (batch.some((m) => m.type === "project")) location.reload();
      // `reset` (/clear, /delete): forget that channel's lines; history reloads on next select.
      const resets = new Set(batch.filter((m) => m.type === "reset").map((m) => m.feature_id));
      for (const id of resets) loaded.current.delete(id);
      // `state` / `decision` only drive refresh() and the office; they are not transcript lines
      setMsgs((p) => merge(resets.size ? p.filter((m) => !resets.has(m.feature_id)) : p, batch.filter((m) => m.type !== "reset" && m.type !== "state" && m.type !== "decision")));
      const rl = batch.findLast((m) => m.type === "trace" && m.kind === "rate_limit");
      if (rl && rl.type === "trace") setRate(rl.input as RateLimit);
      if (batch.some((m) => m.type !== "trace" || m.kind === "result")) refresh();
    };
    es.onmessage = (e) => {
      const raw = JSON.parse(e.data);
      // `connections`: a request or a user changed; it is no line of any transcript
      if (raw.type === "connections") return void loadConns();
      const m: Msg = raw;
      for (const fn of listeners.current) fn(m);
      const mail = m.type === "notify" && FEEDS.includes(m.feature_id);
      if (mail || m.type === "human" || (m.type === "trace" && m.kind === "result")) {
        clearTimeout(chatTimer);
        chatTimer = window.setTimeout(refreshChats, 500);
      }
      pending.push(m);
      if (!raf) raf = requestAnimationFrame(flush);
    };
    return () => {
      es.close();
      cancelAnimationFrame(raf);
      clearTimeout(chatTimer);
    };
  }, [refresh, refreshChats, loadConns]);

  // History: fetched once per channel from the server log, deduped by row id against live SSE.
  const load = useCallback((key: string) => {
    if (loaded.current.has(key)) return;
    loaded.current.add(key);
    fetch(`/api/log?channel=${encodeURIComponent(key)}`).then(async (r) => {
      const hist: Msg[] = await r.json();
      setMsgs((p) => {
        const seen = new Set(p.map((m) => m.id).filter(Boolean));
        return [...hist.filter((m) => !seen.has(m.id)), ...p];
      });
    });
  }, []);
  useEffect(() => load(selected), [selected, load]);

  // Gates: any feature waiting on a human pops its slip over the stage, whichever channel is open.
  const waiting = useMemo(() => features.filter((f) => f.waiting), [features]);
  useEffect(() => waiting.forEach((f) => load(f.id)), [waiting.map((f) => f.id).join(","), load]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => void (document.title = waiting.length ? `(${waiting.length}) luxebots` : "luxebots"), [waiting.length]);
  const asks = waiting
    .map((f) => ({ f, ask: msgs.findLast((m): m is Extract<Msg, { type: "ask" }> => m.type === "ask" && m.feature_id === f.id && m.gate === f.waiting!.gate && m.task_id === f.waiting!.task_id) }))
    .filter((g) => g.ask);
  const gate = asks.find((g) => g.f.id === front) ?? asks[0];
  // The open chat is the transcript (developer chat + command replies).
  const shown = msgs.filter((m) => m.feature_id === selected);
  const lastTrace = shown.findLast((m) => m.type === "trace");

  // Subagent runs: steps with `parent` nest under the Agent call with that id; the call's
  // tool_result ends it; `task` lines carry CLI progress. Everything else is top-level.
  const steps = new Map<string, Trace[]>();
  const results = new Map<string, Trace>();
  const tasks = new Map<string, Trace>();
  const agentCalls = new Map<string, string>(); // call id → subagent name
  for (const m of shown) {
    if (m.type !== "trace") continue;
    if (m.kind === "tool_use" && m.tool === "Agent" && m.call)
      agentCalls.set(m.call, (m.input as { subagent_type?: string } | undefined)?.subagent_type ?? "agent");
    if (m.parent) steps.set(m.parent, [...(steps.get(m.parent) ?? []), m]);
    else if (m.kind === "tool_result" && m.call && agentCalls.has(m.call)) results.set(m.call, m);
    else if (m.kind === "task" && m.call) tasks.set(m.call, m);
  }
  const top = shown.filter(
    (m) => !(m.type === "trace" && (m.parent || m.kind === "task" || (m.kind === "tool_result" && m.call && agentCalls.has(m.call)))),
  );
  // Feature runs: features this chat owns load once; their agent traces become cards
  // placed chronologically (by row id) among the chat lines.
  const fids = features.filter((f) => f.chat === selected).map((f) => f.id);
  useEffect(() => fids.forEach(load), [fids.join(","), load]); // eslint-disable-line react-hooks/exhaustive-deps
  const runs = featureRuns(msgs.filter((m): m is Trace => m.type === "trace" && fids.includes(m.feature_id)));
  const slips = new Set(msgs.flatMap((m) => (m.type === "ask" && fids.includes(m.feature_id) ? [m.text.split("\n\nMemory (kept if you approve):")[0]] : [])));
  const items: (Msg | Run)[] = [...top];
  for (const r of runs) {
    const at = items.findIndex((m) => !("rows" in m) && m.id !== undefined && m.id > r.at);
    items.splice(at < 0 ? items.length : at, 0, r);
  }
  const activity: Activity = {};
  for (const [call, name] of agentCalls) {
    const r = results.get(call);
    const st = (tasks.get(call)?.input as { status?: string } | undefined)?.status ?? "";
    const done = TERMINAL[st] || (!!r && (r.input as { async?: boolean } | null)?.async !== true);
    if (!done) activity[name] = "running";
    else if (activity[name] !== "running") activity[name] = "done";
  }
  // Current developer turn = everything after the last human line: its Agent calls fan out in parallel.
  const turnStart = shown.findLastIndex((m) => m.type === "human");
  const turnMsgs = shown.slice(turnStart + 1);
  const turnCalls = turnMsgs.filter((m): m is Trace => m.type === "trace" && m.kind === "tool_use" && m.tool === "Agent" && !!m.call && !m.parent);
  const turnResult = turnMsgs.findLast((m): m is Trace => m.type === "trace" && m.kind === "result" && !m.parent);
  const leadBusy =
    (lastTrace?.type === "trace" && lastTrace.role === "software-engineer" && lastTrace.kind === "delta") || Object.values(activity).includes("running");

  useLayoutEffect(() => {
    const el = log.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [shown.length, shown[shown.length - 1]]);
  useEffect(() => {
    const el = jump && log.current?.querySelector<HTMLElement>(`:scope > [data-row="${jump.id}"]`);
    if (!el) return;
    stick.current = false;
    el.scrollIntoView({ block: "center" });
    el.classList.add("flash");
    setTimeout(() => el.classList.remove("flash"), 1600);
    setJump(null);
  }, [jump, items.length]); // eslint-disable-line react-hooks/exhaustive-deps

  const decide = (fid: string, m: Extract<Msg, { type: "ask" }>) => async (approved: boolean, reason: string, output?: object) => {
    const r = await post(`/api/features/${fid}/decide`, { gate: m.gate, task_id: m.task_id, approved, reason: reason || undefined, output });
    if (!r.ok) local((await r.json()).error ?? `error ${r.status}`);
  };

  // Local-only feedback (never persisted): e.g. a 409 from the server.
  const local = (text: string) => setMsgs((p) => [...p, { type: "notify", feature_id: selected, text }]);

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
        <Sidebar rate={rate} me={me} subscribe={subscribe} features={features} selected={selected} onChat={setSelected} onGate={openGate} chats={chats} onHit={openHit} conns={conns} sheet={sheet} setSheet={setSheet} onConns={openConns} ping={ping} />
        <ChatList chats={chats} selected={selected} onSelect={setSelected} onNew={newChat} onSend={(t) => send(t, stored())} />
        {gate && (
          <div className="gate-dock">
            <AskCard key={gate.ask!.id} fid={gate.f.id} gate={gate.ask!.gate} text={gate.ask!.text} data={gate.ask!.data} live onDecide={decide(gate.f.id, gate.ask!)} />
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
              <Transcript key={m.id ?? "live" + i} m={m} />
            ) : m.type === "ask" ? (
              <AskCard key={m.id ?? i} gate={m.gate} text={m.text} data={m.data} live={false} onDecide={() => {}} />
            ) : m.type === "human" ? (
              <div key={m.id ?? i} className="line human" data-row={m.id}>▶ <b>you</b> {m.told && <span className="told">while it works</span>}{m.text}</div>
            ) : m.type === "notify" ? (
              <div key={m.id ?? i} className={FEEDS.includes(m.feature_id) ? "line note mail" : "line note"} data-row={m.id}>• {linkify(m.text)}</div>
            ) : null,
          )}
        </div>
        <Composer features={features.map((f) => f.id)} waiting={waiting.map((f) => ({ id: f.id, ...f.waiting! }))} onSend={send} onOpen={open} />
      </aside>
    </div>
  );
}
