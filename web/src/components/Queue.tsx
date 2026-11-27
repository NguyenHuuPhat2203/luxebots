import { useCallback, useEffect, useRef, useState } from "react";
import type { QueuedMsg, QueueView } from "../../../src/core/wire.ts";
import {
  dropOldQueues,
  dropRead,
  dropSteer,
  EMPTY_QUEUE,
  type Ended,
  endSteers,
  giveBack,
  PAUSE_TEXT,
  type Queue as QueueState,
  type Queued,
  reached,
  sendSteer,
  shownQueue,
  taking,
} from "../dock.ts";
import Icon from "./Icon.tsx";
import type { Marks } from "../steer.ts";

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
  const change = useCallback(<T,>(chat: string, fn: (q: QueueState) => [QueueState, T]): T => {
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
    /** A withdraw of the steer is on its way (`on`), or it got no answer. */
    taking: (chat: string, id: string, on: boolean) => change(chat, (q) => [taking(q, id, on), 0]),
    /** Stop gave messages back: the steers of `back` leave the queue, and every message is returned for the composer. */
    giveBack: (
      chat: string,
      snap: QueueState,
      back: readonly QueuedMsg[],
      follow: readonly QueuedMsg[],
    ) =>
      change(chat, (q) => {
        const out = giveBack(q, snap, back, follow);
        return [out.queue, out.drafts];
      }),
  };
}

/** The open chat's queued messages as cards above the composer: the steers waiting to be read, then the follow-ups. */
export default function Queue(p: {
  queue: QueueState;
  onPromote: (id: string) => void;
  onEdit: (id: string) => void; // a follow-up back to the composer
  onTakeBack: (id: string) => void; // a steer back to the composer, if the developer has not got it
  onDelete: (id: string) => void;
  onNext: () => void;
  turnRuns: boolean; // the chat's turn runs: `Send next` then only runs the queue again
}) {
  const { follow, steer, paused } = p.queue;
  if (!follow.length && !steer.length) return null;
  const body = (text: string, images: number) => (
    <>
      <span className="queue-text">{text || "(images only)"}</span>
      {images > 0 && (
        <span className="queue-images">
          <Icon name="image" />
          {images}
        </span>
      )}
    </>
  );
  return (
    <section className="queue" aria-label="Queued messages">
      {paused && (
        <p className="queue-paused" role="status">
          <span>{PAUSE_TEXT[paused]}</span>
          <button
            type="button"
            title={
              p.turnRuns
                ? "Run the queue again: the next message goes when this turn ends"
                : undefined
            }
            onClick={p.onNext}
          >
            {p.turnRuns ? "Resume" : "Send next"}
          </button>
        </p>
      )}
      <ul>
        {steer.map((m) => (
          <li key={m.id} className="steer">
            {body(m.text, m.images.length)}
            <span className="queue-tag">
              {m.reached ? "with the developer" : "waiting for the developer"}
            </span>
            <button
              type="button"
              className="ghost"
              aria-label="Take back"
              title={
                m.reached
                  ? "The developer has it: it can no longer be taken back"
                  : "Take it back into the composer (Alt+Up)"
              }
              disabled={m.reached || m.taking}
              onClick={() => p.onTakeBack(m.id)}
            >
              <Icon name="pencil" />
            </button>
          </li>
        ))}
        {follow.map((m) => (
          <li key={m.id}>
            {body(m.text, m.images)}
            <span className="queue-tag">after this turn</span>
            <button
              type="button"
              className="ghost"
              title="Send it into the running turn now"
              onClick={() => p.onPromote(m.id)}
            >
              Steer now
            </button>
            <button
              type="button"
              className="ghost"
              aria-label="Edit"
              title="Edit: back to the composer (Alt+Up)"
              onClick={() => p.onEdit(m.id)}
            >
              <Icon name="pencil" />
            </button>
            <button
              type="button"
              className="ghost"
              aria-label="Delete"
              title="Delete"
              onClick={() => p.onDelete(m.id)}
            >
              <Icon name="trash-2" />
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
