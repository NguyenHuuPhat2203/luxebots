import { useEffect, useLayoutEffect, useRef, useState } from "react";
import AgentCard from "./AgentCard";
import type { ChatView, Item } from "./feed";
import FeatureRun from "./FeatureRun";
import GateRecord from "./GateRecord";
import { linkify } from "./shared";
import Transcript from "./Transcript";
import { FEEDS } from "./types";

/** What a screen reader is told of a new line: the developer's finished words and results, and notes. */
const spoken = (m: Item) =>
  "rows" in m ? undefined : m.type === "notify" ? m.text : m.type === "trace" && (m.kind === "text" || m.kind === "result") ? `${m.role}: ${m.text}` : undefined;
/** How long after a chat opens its lines count as history (they load a moment after it). */
const HISTORY_MS = 1500;

/** The open chat's transcript, one element per item (App keys it by chat, so a chat switch starts it afresh). It keeps to the
 *  bottom while new lines arrive, unless the human scrolled up; a line the human just sent brings it back to the bottom.
 *  `jump` (a search hit's row id) scrolls to that line and flashes it once the line is on screen (collapsed cards have
 *  none), then calls `onJumped`. The live region says only lines that arrive while the chat is open: what was on screen at
 *  the start, and the history that loads just after it, is not read out. */
export default function Log(p: Pick<ChatView, "items" | "steps" | "tasks" | "results" | "slips"> & { jump: { id: number } | null; onJumped: () => void }) {
  const log = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const { items, jump, onJumped } = p;
  const last = items[items.length - 1];
  // biome-ignore lint/correctness/useExhaustiveDependencies: the transcript growing, or its last line changing, is the trigger; the effect reads neither
  useLayoutEffect(() => {
    if (last && !("rows" in last) && last.type === "human") stick.current = true;
    const el = log.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [items.length, last]);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `items.length` is the trigger, the hit's line may only appear later; the effect reads only `jump`
  useEffect(() => {
    const el = jump && log.current?.querySelector<HTMLElement>(`:scope > [data-row="${jump.id}"]`);
    if (!el) return;
    stick.current = false;
    el.scrollIntoView({ block: "center" });
    el.classList.add("flash");
    setTimeout(() => el.classList.remove("flash"), 1600);
    onJumped();
  }, [jump, items.length]);
  const [said, setSaid] = useState("");
  const opened = useRef(Date.now());
  const heard = useRef(new Set<Item>());
  useEffect(() => {
    const m = items.findLast(spoken);
    if (!m || heard.current.has(m)) return;
    heard.current.add(m);
    if (Date.now() - opened.current > HISTORY_MS) setSaid(spoken(m)?.slice(0, 300) ?? ""); // ponytail: a history slower than this is read out once
  }, [items]);
  return (
    <>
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
            <FeatureRun key={m.key} run={m} slips={p.slips} />
          ) : m.type === "trace" && m.kind === "tool_use" && m.tool === "Agent" && m.call ? (
            <AgentCard key={m.id ?? m.call} call={m} steps={p.steps.get(m.call) ?? []} task={p.tasks.get(m.call)} result={p.results.get(m.call)} />
          ) : m.type === "trace" ? (
            <Transcript key={m.id ?? `live${i}`} m={m} />
          ) : m.type === "ask" ? (
            <GateRecord key={m.id ?? i} gate={m.gate} text={m.text} data={m.data} />
          ) : m.type === "human" ? (
            <div key={m.id ?? i} className="line human" data-row={m.id}>▶ <b>you</b> {m.told && <span className="told">while it works</span>}{m.text}</div>
          ) : m.type === "notify" ? (
            <div key={m.id ?? i} className={FEEDS.includes(m.feature_id) ? "line note mail" : "line note"} data-row={m.id}>• {linkify(m.text)}</div>
          ) : null,
        )}
      </div>
      <p className="sr-only" role="status">{said}</p>
    </>
  );
}
