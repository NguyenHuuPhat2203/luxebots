import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { QueuedMessage, QueueView } from "../../src/core/wire.ts";
import {
  dropOldQueues,
  dropRead,
  dropSteer,
  EMPTY_QUEUE,
  type Ended,
  endSteers,
  giveBack,
  type Queue as QueueState,
  type Queued,
  markSteerReached,
  markWithdrawFailed,
  sendSteer,
  shownQueue,
  markWithdrawing,
} from "./dock.ts";
import type { QueueOperations } from "./send_protocol.ts";
import type { Marks } from "./steer_marks.ts";

export type EndedTurns = Readonly<Record<string, { ended: Ended; sequence: number }>>;

type Change = <T>(chat: string, edit: (queue: QueueState) => { queue: QueueState; out: T }) => T;

export type Queues = QueueOperations & {
  stateOf: (chat: string) => QueueState;
};

const unchanged = (queue: QueueState): { queue: QueueState; out: undefined } => ({
  queue,
  out: undefined,
});

function useSteerEndings(ended: EndedTurns, change: Change): void {
  const handled = useRef<Record<string, number>>({});
  useEffect(() => {
    for (const [chat, turnEnd] of Object.entries(ended)) {
      if ((handled.current[chat] ?? 0) >= turnEnd.sequence) continue;
      handled.current[chat] = turnEnd.sequence;
      change(chat, (queue) => unchanged(endSteers(queue, turnEnd.ended)));
    }
  }, [ended, change]);
}

function useReadSteers(
  marks: Marks,
  queues: { current: Record<string, QueueState> },
  change: Change,
): void {
  useEffect(() => {
    const isRead = (id: string): boolean => marks[id] === "read";
    for (const [chat, queue] of Object.entries(queues.current)) {
      if (queue.steer.some((steer) => isRead(steer.id)))
        change(chat, (latest) => unchanged(dropRead(latest, isRead)));
    }
  }, [marks, queues, change]);
}

type QueueActions = Omit<Queues, "stateOf" | "now">;

function queueActions(change: Change): QueueActions {
  const apply = (chat: string, edit: (queue: QueueState) => QueueState): void => {
    change(chat, (queue) => unchanged(edit(queue)));
  };
  return {
    steer: (chat: string, item: Queued) => apply(chat, (queue) => sendSteer(queue, item)),
    dropSteer: (chat: string, id: string) => apply(chat, (queue) => dropSteer(queue, id)),
    reached: (chat: string, id: string) => apply(chat, (queue) => markSteerReached(queue, id)),
    taking: (chat: string, id: string) => apply(chat, (queue) => markWithdrawing(queue, id)),
    released: (chat: string, id: string) => apply(chat, (queue) => markWithdrawFailed(queue, id)),
    giveBack: (
      chat: string,
      snapshot: QueueState,
      back: readonly QueuedMessage[],
      follow: readonly QueuedMessage[],
    ) =>
      change(chat, (queue) => {
        const given = giveBack(queue, snapshot, back, follow);
        return { queue: given.queue, out: given.drafts };
      }),
  };
}

export function useQueues(
  views: Readonly<Record<string, QueueView>>,
  ended: EndedTurns,
  marks: Marks,
): Queues {
  const [local, setLocal] = useState<Record<string, QueueState>>({});
  const latestLocal = useRef(local);
  const latestViews = useRef(views);
  latestViews.current = views;
  const change = useCallback<Change>((chat, edit) => {
    const { queue, out } = edit(latestLocal.current[chat] ?? EMPTY_QUEUE);
    latestLocal.current = { ...latestLocal.current, [chat]: queue };
    setLocal(latestLocal.current);
    return out;
  }, []);
  useEffect(() => dropOldQueues(localStorage), []);
  useSteerEndings(ended, change);
  useReadSteers(marks, latestLocal, change);
  const actions = useMemo(() => queueActions(change), [change]);
  const now = useCallback(
    (chat: string) => shownQueue(latestLocal.current[chat], latestViews.current[chat]),
    [],
  );
  const queueOf = useCallback(
    (chat: string) => shownQueue(local[chat], views[chat]),
    [local, views],
  );
  return useMemo(() => ({ ...actions, stateOf: queueOf, now }), [actions, queueOf, now]);
}
