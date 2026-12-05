import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { entries as toEntries, rowIndex, spoken } from "../blocks";
import BlockView from "../blocks/BlockView";
import { ExpandProvider, useExpandApi } from "../blocks/Frame";
import { ReadGroupView } from "../blocks/read";
import ThoughtView from "../blocks/Thought";
import TaskView from "../blocks/task";
import { type ChatView, turnRunning } from "../feed";
import FeatureRun from "./FeatureRun";
import GateRecord from "./GateRecord";
import HumanLine, { type Forking } from "./HumanLine";
import Markdown from "./Markdown";
import Icon from "./Icon";
import Rail from "./Rail";
import { linkify, type Subscribe } from "../shared";
import Transcript, { Prose } from "./Transcript";
import { type Marks, steerNote } from "../steer";
import { FEEDS } from "../types";
import "../styles/transcript.css";

/** A note that reports a failure is drawn in the danger colour. */
const FAILURE = /\b(error|failed|failure|could not|cannot|denied|unauthori[sz]ed)\b/i;

type Props = Pick<ChatView, "items" | "steps" | "tasks" | "results" | "gateTexts"> & {
  chat: string;
  subscribe: Subscribe;
  jump: { id: number } | null;
  onJumped: () => void;
  running: boolean;
  marks: Marks; // which steers the developer read, which came back to the composer
  waiting: ReadonlySet<string>; // the ids of the steers this page sent and still waits for
  shown: boolean; // the Chat pane is on screen: Ctrl+O is the transcript's key only then
  forking: Forking | null; // a chat that can be forked: its messages offer "Fork from here" and "Edit & resend"
};

/** The open chat's transcript, one element per entry (App keys it by chat, so a chat switch starts it afresh): prose, the
 *  human's bubbles, one block per tool call (`entries`), cards. Ctrl+O opens every block or folds them again (`ExpandProvider`,
 *  there only while this is on screen). It keeps to the bottom while new lines arrive, unless the human scrolled up; a
 *  line the human just sent brings it back to the bottom. `jump` (a row id from a search hit or the jobs panel)
 *  scrolls to that line and flashes it once the line is on screen, then calls `onJumped`: a row inside a block lands on
 *  the block, which opens; a row inside a collapsed card has no element. A call is running while `running` (the chat's
 *  turn runs, as the server says) and the turn has no top-level `result`; a turn that ended without one (stopped,
 *  failed) shows its open calls as stopped. The live region says the messages of `chat` that `subscribe` brings (the
 *  stream, and this page's own notes): history never goes through it, so it is never read out. */
export default function Log(p: Props) {
  return (
    <ExpandProvider on={p.shown}>
      <LogBody {...p} />
    </ExpandProvider>
  );
}

function LogBody(p: Props) {
  const log = useRef<HTMLDivElement>(null);
  const stick = useRef(true);
  const { items, jump, onJumped } = p;
  const { open } = useExpandApi();
  const live = p.running && turnRunning(items); // a turn the server ended without a `result` (stopped, failed) has no live call
  const { tasks, results } = p;
  const entries = useMemo(
    () => toEntries(items, live, { tasks, results }),
    [items, live, tasks, results],
  );
  const index = useMemo(() => rowIndex(entries), [entries]);
  const last = items[items.length - 1];
  // biome-ignore lint/correctness/useExhaustiveDependencies: the transcript growing, or its last line changing, is the trigger; the effect reads neither
  useLayoutEffect(() => {
    if (last && !("rows" in last) && last.type === "human") stick.current = true;
    const el = log.current;
    if (el && stick.current) el.scrollTop = el.scrollHeight;
  }, [items.length, last]);
  // the log's own height changes when the jobs panel above the composer appears or grows: stay at the end then too
  useEffect(() => {
    const el = log.current;
    if (!el) return;
    const watch = new ResizeObserver(() => {
      if (stick.current) el.scrollTop = el.scrollHeight;
    });
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  // biome-ignore lint/correctness/useExhaustiveDependencies: `items.length` is the trigger, the hit's line may only appear later; the effect reads only `jump` and the index
  useEffect(() => {
    const hit = jump && index.get(jump.id);
    const row = jump && (hit?.at ?? jump.id);
    const el =
      row !== undefined && log.current?.querySelector<HTMLElement>(`:scope > [data-row="${row}"]`);
    if (!el) return;
    if (hit) open(...hit.keys);
    stick.current = false;
    el.scrollIntoView({ block: "center" });
    el.classList.add("flash");
    setTimeout(() => el.classList.remove("flash"), 1600);
    onJumped();
  }, [jump, items.length]);
  const go = (id: number) => {
    const el = log.current?.querySelector<HTMLElement>(`:scope > [data-row="${id}"]`);
    if (!el) return;
    stick.current = false;
    el.scrollIntoView({ block: "start" });
  };
  const [said, setSaid] = useState({ text: "", n: 0 }); // `n` counts arrivals: the same text twice still changes what the region holds
  const { chat, subscribe } = p;
  useEffect(
    () =>
      subscribe((m) => {
        if (m.channel !== chat) return;
        const text = spoken(m);
        if (text) setSaid((s) => ({ text: text.slice(0, 300), n: s.n + 1 }));
      }),
    [subscribe, chat],
  );
  const humans = entries.flatMap((e) =>
    !("rows" in e) && e.type === "human" && e.id !== undefined
      ? [
          {
            id: e.id,
            text: e.text
              .trim()
              .split(/(?<=[.!?])\s|\n/)[0]
              .slice(0, 120),
          },
        ]
      : [],
  );
  let speaker = ""; // the role whose prose heads the stretch being drawn: only the first prose of a stretch shows the avatar
  return (
    <>
      <div className="log-wrap">
        <div
          className="log"
          ref={log}
          onScroll={(e) => {
            const el = e.currentTarget;
            stick.current = el.scrollHeight - el.scrollTop - el.clientHeight < 80;
          }}
        >
          {entries.map((m, i) => {
            if ("rows" in m) {
              speaker = "";
              return <FeatureRun key={m.key} run={m} gateTexts={p.gateTexts} />;
            }
            if (m.type === "block") return <BlockView key={m.key} b={m} />;
            if (m.type === "reads") {
              return (
                <div key={m.key} className="blk-wrap" data-row={m.blocks[0].row.id}>
                  <ReadGroupView blocks={m.blocks} />
                </div>
              );
            }
            if (m.type === "tasks") {
              return (
                <div key={m.key} className="blk-wrap" data-row={m.blocks[0].row.id}>
                  <TaskView id={m.key} blocks={m.blocks} steps={p.steps} live={live} />
                </div>
              );
            }
            if (m.type === "thought") return <ThoughtView key={m.key} t={m} />;
            if (m.type === "trace") {
              if (m.kind === "text" || (m.kind === "delta" && !m.tool)) {
                const head = speaker !== m.role;
                speaker = m.role;
                return <Prose key={m.id ?? `live${i}`} m={m} head={head} />;
              }
              return <Transcript key={m.id ?? `live${i}`} m={m} />;
            }
            speaker = "";
            if (m.type === "ask") {
              return (
                <GateRecord
                  key={m.id ?? i}
                  id={m.id}
                  kind={m.kind}
                  gate={m.gate}
                  text={m.text}
                  data={m.data}
                />
              );
            }
            if (m.type === "human") {
              const pics = m.images ? (m.images === 1 ? "1 image" : `${m.images} images`) : "";
              return (
                <HumanLine
                  key={m.id ?? i}
                  m={m}
                  pics={pics}
                  note={m.told ? steerNote(m, p.marks, p.waiting) : null}
                  forking={p.forking}
                />
              );
            }
            if (m.type === "fork") {
              return (
                <div key={m.id ?? i} className="line sys" data-row={m.id}>
                  <Icon name="git-branch" />
                  <span>{m.title}</span>
                </div>
              );
            }
            if (m.type === "notify" && m.aside) {
              return (
                <div key={m.id ?? i} className="aside" data-row={m.id}>
                  <div className="aside-tag">side question: not in the conversation</div>
                  <Markdown text={m.text} />
                </div>
              );
            }
            if (m.type === "notify") {
              const bad = FAILURE.test(m.text) || m.watchdog === "blocker";
              return (
                <div
                  key={m.id ?? i}
                  className={`line sys${FEEDS.includes(m.channel) ? " mail" : ""}${bad ? " err" : ""}`}
                  data-row={m.id}
                >
                  <Icon name={bad ? "triangle-alert" : "circle-dot"} />
                  <span>{linkify(m.text)}</span>
                </div>
              );
            }
            return null;
          })}
        </div>
        <Rail log={log} humans={humans} onGo={go} />
      </div>
      <p className="sr-only" role="status">
        {said.text}
        {said.n % 2 === 0 ? "" : "\u200b"}
      </p>
    </>
  );
}
