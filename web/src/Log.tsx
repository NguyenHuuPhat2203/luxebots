import { useEffect, useLayoutEffect, useRef, useState } from "react";
import AgentCard from "./AgentCard";
import type { ChatView } from "./feed";
import FeatureRun from "./FeatureRun";
import GateRecord from "./GateRecord";
import { linkify, type Subscribe } from "./shared";
import Transcript from "./Transcript";
import type { ChannelMsg } from "../../src/wire.ts";
import { FEEDS } from "./types";
import "./transcript.css";

/** What a screen reader is told of a new message: the developer's finished words and results, and notes. */
const spoken = (m: ChannelMsg) =>
  m.type === "notify"
    ? m.text
    : m.type === "trace" && !m.parent && (m.kind === "text" || m.kind === "result")
      ? `${m.role}: ${m.text}`
      : undefined;

/** The open chat's transcript, one element per item (App keys it by chat, so a chat switch starts it afresh). It keeps to the
 *  bottom while new lines arrive, unless the human scrolled up; a line the human just sent brings it back to the bottom.
 *  `jump` (a search hit's row id) scrolls to that line and flashes it once the line is on screen (collapsed cards have
 *  none), then calls `onJumped`. The live region says the messages of `chat` that `subscribe` brings (the stream, and
 *  this page's own notes): history never goes through it, so it is never read out. */
export default function Log(
  p: Pick<ChatView, "items" | "steps" | "tasks" | "results" | "slips"> & {
    chat: string;
    subscribe: Subscribe;
    jump: { id: number } | null;
    onJumped: () => void;
  },
) {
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
  const [said, setSaid] = useState({ text: "", n: 0 }); // `n` counts arrivals: the same text twice still changes what the region holds
  const { chat, subscribe } = p;
  useEffect(
    () =>
      subscribe((m) => {
        const text = m.feature_id === chat ? spoken(m) : undefined;
        if (text) setSaid((s) => ({ text: text.slice(0, 300), n: s.n + 1 }));
      }),
    [subscribe, chat],
  );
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
            <AgentCard
              key={m.id ?? m.call}
              call={m}
              steps={p.steps.get(m.call) ?? []}
              task={p.tasks.get(m.call)}
              result={p.results.get(m.call)}
            />
          ) : m.type === "trace" ? (
            <Transcript key={m.id ?? `live${i}`} m={m} />
          ) : m.type === "ask" ? (
            <GateRecord key={m.id ?? i} gate={m.gate} text={m.text} data={m.data} />
          ) : m.type === "human" ? (
            <div key={m.id ?? i} className="line human" data-row={m.id}>
              ▶ <b>you</b> {m.told && <span className="told">while it works</span>}
              {m.text}
            </div>
          ) : m.type === "notify" ? (
            <div
              key={m.id ?? i}
              className={FEEDS.includes(m.feature_id) ? "line note mail" : "line note"}
              data-row={m.id}
            >
              • {linkify(m.text)}
            </div>
          ) : null,
        )}
      </div>
      <p className="sr-only" role="status">
        {said.text}
        {said.n % 2 === 0 ? "" : "\u200b"}
      </p>
    </>
  );
}
