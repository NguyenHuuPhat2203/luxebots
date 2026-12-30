import { useCallback, useEffect, useRef, useState } from "react";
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
  reached,
  released,
  sendSteer,
  shownQueue,
  taking,
} from "./dock.ts";
import type { Marks } from "./steer_marks.ts";

/** The queues of messages typed while an agent worked. The follow-ups are the server's (`views`: one per chat, the same in
 *  every tab; it sends each when a turn ends and pauses on a stop, a failure or a restart). The steers are this tab's: each
 *  chat keeps the ones on their way into the running turn, until `marks` says the developer read them or the turn
 *  ended (`ended`, `Turns.ended`) otherwise than `done` (stopped, failed, or unseen across a reconnect). State changes go
 *  through `change`, which reads the latest queue from a
 *  ref, so two events in one frame never act on a stale one. */
export function useQueues(
  views: Readonly<Record<string, QueueView>>,
  ended: Readonly<Record<string, { ended: Ended; n: number }>>,
  marks: Marks,
) {
  const [local, setLocal] = useState<Record<string, QueueState>>({});
  const ref = useRef(local);
  const seen = useRef(views);
  seen.current = views;
  const change = useCallback(<T>(chat: string, fn: (q: QueueState) => [QueueState, T]): T => {
    const [next, out] = fn(ref.current[chat] ?? EMPTY_QUEUE);
    ref.current = { ...ref.current, [chat]: next };
    setLocal(ref.current);
    return out;
  }, []);
  useEffect(() => dropOldQueues(localStorage), []); // cards an older page queued here are never sent now
  const handled = useRef<Record<string, number>>({});
  useEffect(() => {
    for (const [chat, e] of Object.entries(ended)) {
      if ((handled.current[chat] ?? 0) >= e.n) continue;
      handled.current[chat] = e.n;
      change(chat, (q) => [endSteers(q, e.ended), 0]);
    }
  }, [ended, change]);
  // The developer read a steer: its card goes.
  useEffect(() => {
    for (const chat of Object.keys(ref.current)) {
      const q = ref.current[chat];
      if (q.steer.some((s) => marks[s.id] === "read")) {
        change(chat, (cur) => [dropRead(cur, (id) => marks[id] === "read"), 0]);
      }
    }
  }, [marks, change]);
  return {
    /** What the chat's dock shows. */
    of: (chat: string) => shownQueue(local[chat], views[chat]),
    /** What the chat's queue holds now (not the render's copy): Stop reads it before it asks the server. */
    now: (chat: string) => shownQueue(ref.current[chat], seen.current[chat]),
    /** A steer was sent (the caller does it): its card shows until the developer reads it. */
    steer: (chat: string, item: Queued) => change(chat, (q) => [sendSteer(q, item), 0]),
    /** A steer left: the server refused it, or it was taken back. */
    dropSteer: (chat: string, id: string) => change(chat, (q) => [dropSteer(q, id), 0]),
    /** A withdraw found the steer with the developer already. */
    reached: (chat: string, id: string) => change(chat, (q) => [reached(q, id), 0]),
    /** A withdraw of the steer is on its way. */
    taking: (chat: string, id: string) => change(chat, (q) => [taking(q, id), 0]),
    /** The withdraw got no answer: it can be tried again. */
    released: (chat: string, id: string) => change(chat, (q) => [released(q, id), 0]),
    /** Stop gave messages back: the steers of `back` leave the queue, and every message is returned for the composer. */
    giveBack: (
      chat: string,
      snap: QueueState,
      back: readonly QueuedMessage[],
      follow: readonly QueuedMessage[],
    ) =>
      change(chat, (q) => {
        const out = giveBack(q, snap, back, follow);
        return [out.queue, out.drafts];
      }),
  };
}
