import { useCallback, useEffect, useRef, useState } from "react";
import {
  afterEnd,
  claim,
  dropRead,
  dropSteer,
  EMPTY_QUEUE,
  type Ended,
  enqueue,
  giveBack,
  loadQueues,
  PAUSE_TEXT,
  type Pic,
  pull,
  type Queue as QueueState,
  type Queued,
  reached,
  release,
  remove,
  restore,
  resume,
  saveQueue,
  sendNext,
  sendSteer,
  taking,
} from "./dock";
import Icon from "./Icon";
import type { Marks } from "./steer";

/** What a card is sent as. */
export type Out = {
  text: string;
  images: Pic[];
  chat: string;
  kind: "follow_up" | "steer";
  id: string;
};

/** The per-chat queues of messages typed while an agent worked. Every chat keeps its own, stored in `localStorage`
 *  (see `saveQueue`), so a queue sends on whichever chat's turn ends, open or not. `send` delivers a card (a follow-up
 *  here, a steer for `steer` and `promote`); `ended` says how each chat's last turn ended (`Turns.ended`), and a new end
 *  sends the chat's first follow-up or pauses its queue; `marks` says which steers the developer read, and their cards
 *  go. State changes go through `change`, which reads the latest queue from a ref, so two events in one frame never act on a
 *  stale one, and a follow-up is sent once (`claim` also keeps a second tab from sending it). */
export function useQueues(
  send: (out: Out) => Promise<boolean>, // whether the server took it
  ended: Readonly<Record<string, { ended: Ended; n: number }>>,
  marks: Marks,
) {
  const [queues, setQueues] = useState(() => loadQueues(localStorage));
  const ref = useRef(queues);
  const sender = useRef(send);
  sender.current = send;
  const change = useCallback(<T,>(chat: string, fn: (q: QueueState) => [QueueState, T]): T => {
    const [next, out] = fn(ref.current[chat] ?? EMPTY_QUEUE);
    ref.current = { ...ref.current, [chat]: next };
    setQueues(ref.current);
    saveQueue(localStorage, chat, next);
    return out;
  }, []);
  // A follow-up the server refuses goes back first, and its queue waits for the human (the page has said why).
  const fire = useCallback(
    (chat: string, item?: Queued) => {
      if (!item || !claim(localStorage, item.id)) return;
      sender.current({ ...item, chat, kind: "follow_up" }).then((ok) => {
        if (ok) return;
        release(localStorage, item.id);
        change(chat, (q) => [restore(q, item), 0]);
      });
    },
    [change],
  );
  const handled = useRef<Record<string, number>>({});
  useEffect(() => {
    for (const [chat, e] of Object.entries(ended)) {
      if ((handled.current[chat] ?? 0) >= e.n) continue;
      handled.current[chat] = e.n;
      fire(
        chat,
        change(chat, (q) => {
          const after = afterEnd(q, e.ended);
          return [after.queue, after.send ?? undefined];
        }),
      );
    }
  }, [ended, change, fire]);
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
    queues,
    /** What the open chat's queue holds now (not the render's copy): Stop reads it before it asks the server. */
    now: (chat: string) => ref.current[chat] ?? EMPTY_QUEUE,
    /** A follow-up goes last. */
    add: (chat: string, text: string, images: Pic[]) =>
      change(chat, (q) => [enqueue(q, { id: crypto.randomUUID(), text, images }), 0]),
    /** A steer was sent (the caller does it): its card shows until the developer reads it. */
    steer: (chat: string, item: Queued) => change(chat, (q) => [sendSteer(q, item), 0]),
    /** The follow-up becomes a steer, and the queue runs again; the caller sends it. */
    promote: (chat: string, id: string) =>
      change(chat, (q) => {
        const [item, rest] = pull(q, id);
        return [item ? sendSteer(resume(rest), item) : rest, item];
      }),
    /** A steer left: the server refused it, or it was taken back. */
    dropSteer: (chat: string, id: string) => change(chat, (q) => [dropSteer(q, id), 0]),
    /** A withdraw found the steer with the developer already. */
    reached: (chat: string, id: string) => change(chat, (q) => [reached(q, id), 0]),
    /** A withdraw of the steer is on its way (`on`), or it got no answer. */
    taking: (chat: string, id: string, on: boolean) => change(chat, (q) => [taking(q, id, on), 0]),
    /** The follow-up leaves the queue; it is returned to go back to the composer. */
    take: (chat: string, id: string) =>
      change(chat, (q) => {
        const [item, rest] = pull(q, id);
        return [rest, item];
      }),
    drop: (chat: string, id: string) => change(chat, (q) => [remove(q, id), 0]),
    /** Stop gave steers back: they and every follow-up leave the queue, and are returned for the composer. */
    giveBack: (chat: string, snap: QueueState, back: readonly { id: string; text: string }[]) =>
      change(chat, (q) => {
        const out = giveBack(q, snap, back);
        return [out.queue, out.drafts];
      }),
    /** The first follow-up goes now, or, while the chat's turn runs, waits for that turn's end; the queue runs again. */
    next: (chat: string, busy: boolean) =>
      fire(
        chat,
        change(chat, (q) => {
          const { queue, send } = sendNext(q, busy);
          return [queue, send ?? undefined];
        }),
      ),
    /** The human sent a line of their own: a paused queue runs again. */
    resume: (chat: string) => change(chat, (q) => [resume(q), 0]),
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
  busy: boolean; // the chat's turn runs: `Send next` then only runs the queue again
}) {
  const { follow, steer, paused } = p.queue;
  if (!follow.length && !steer.length) return null;
  const body = (m: Queued) => (
    <>
      <span className="queue-text">{m.text || "(images only)"}</span>
      {m.images.length > 0 && (
        <span className="queue-images">
          <Icon name="image" />
          {m.images.length}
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
              p.busy ? "Run the queue again: the next message goes when this turn ends" : undefined
            }
            onClick={p.onNext}
          >
            {p.busy ? "Resume" : "Send next"}
          </button>
        </p>
      )}
      <ul>
        {steer.map((m) => (
          <li key={m.id} className="steer">
            {body(m)}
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
            {body(m)}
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
