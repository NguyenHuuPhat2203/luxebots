import { Fragment, type ReactNode, useCallback, useMemo, useRef } from "react";
import { entriesOf as toEntries, entryIndexByRowId, foldSteps } from "../blocks.ts";
import { ExpandProvider, useExpandApi } from "../blocks/expansion.tsx";
import { DEVELOPER } from "../chat_list.ts";
import { type TranscriptView, turnRunning } from "../feed.ts";
import { roleName } from "../format.ts";
import type { Subscribe } from "../shared.tsx";
import type { Marks } from "../steer_marks.ts";
import { humanTicks, planRows } from "../transcript_rows.ts";
import { useBottomStick, useJumpToRow } from "../useTranscriptScroll.ts";
import type { Forking } from "./HumanLine.tsx";
import LiveAnnouncer from "./LiveAnnouncer.tsx";
import MessageRail from "./MessageRail.tsx";
import { Speaker } from "./TraceLine.tsx";
import TranscriptRow, { type RowContext } from "./TranscriptRow.tsx";
import "../styles/transcript.css";

type TranscriptProps = Pick<
  TranscriptView,
  "items" | "steps" | "tasks" | "results" | "gateTexts"
> & {
  chat: string;
  developer: string;
  subscribe: Subscribe;
  jump: { id: number } | null;
  onJumped: () => void;
  running: boolean;
  marks: Marks;
  pendingSteerIds: ReadonlySet<string>;
  openSlipIds: ReadonlySet<string>;
  isPaneVisible: boolean;
  forking: Forking | null;
};

export default function Transcript(props: TranscriptProps): ReactNode {
  return (
    <ExpandProvider isListening={props.isPaneVisible}>
      <TranscriptBody {...props} />
    </ExpandProvider>
  );
}

function useStableForking(forking: Forking | null): Forking | null {
  const latest = useRef(forking);
  latest.current = forking;
  const canFork = forking !== null;
  return useMemo(
    () =>
      canFork
        ? {
            fork: (row: number): void => latest.current?.fork(row),
            resend: (row: number, text: string): void => latest.current?.resend(row, text),
          }
        : null,
    [canFork],
  );
}

function TranscriptBody({
  chat,
  developer,
  subscribe,
  items,
  steps,
  tasks,
  results,
  gateTexts,
  jump,
  onJumped,
  running,
  marks,
  pendingSteerIds,
  openSlipIds,
  forking,
}: TranscriptProps): ReactNode {
  const log = useRef<HTMLDivElement>(null);
  const { open } = useExpandApi();
  const shown = (role: string): string => (role === DEVELOPER ? developer : role);
  const isLive = running && turnRunning(items);
  const entries = useMemo(
    () => toEntries(items, isLive, { tasks, results }),
    [items, isLive, tasks, results],
  );
  const lines = useMemo(() => foldSteps(entries), [entries]);
  const rowsById = useMemo(() => entryIndexByRowId(entries), [entries]);
  const plan = useMemo(() => planRows(lines), [lines]);
  const humans = useMemo(() => humanTicks(entries), [entries]);
  const { release, onScroll } = useBottomStick(log, items);
  useJumpToRow({ log, jump, onJumped, lineCount: items.length, lines, rowsById, open, release });
  const goTo = useCallback(
    (id: number): void => {
      const element = log.current?.querySelector<HTMLElement>(`:scope > [data-row="${id}"]`);
      if (!element) return;
      release();
      element.scrollIntoView({ block: "start" });
    },
    [release],
  );
  const context: RowContext = {
    steps,
    gateTexts,
    openSlipIds,
    marks,
    pendingSteerIds,
    forking: useStableForking(forking),
    isLive,
  };
  return (
    <>
      <div className="log-wrap">
        <div className="log" ref={log} onScroll={onScroll}>
          {plan.rows.map(
            ({ key, line, heading, isLast }): ReactNode => (
              <Fragment key={key}>
                {heading && <Speaker role={shown(heading.role)} sentAt={heading.sentAt} />}
                <TranscriptRow line={line} isLast={isLast} context={context} />
              </Fragment>
            ),
          )}
          {isLive && plan.lastSpeaker && <TypingNote role={shown(plan.lastSpeaker)} />}
        </div>
        <MessageRail log={log} humans={humans} onGo={goTo} />
      </div>
      <LiveAnnouncer chat={chat} subscribe={subscribe} />
    </>
  );
}

function TypingNote({ role }: { role: string }): ReactNode {
  return (
    <p className="typing">
      <span aria-hidden>
        <i />
        <i />
        <i />
      </span>
      {roleName(role)} is working
    </p>
  );
}
