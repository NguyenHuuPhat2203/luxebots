import { useCallback, useEffect, useRef, useState } from "react";
import {
  afterEnd,
  claim,
  EMPTY_QUEUE,
  type Ended,
  enqueue,
  loadQueues,
  PAUSE_TEXT,
  type Pic,
  pull,
  type Queue as QueueState,
  type Queued,
  release,
  remove,
  restore,
  resume,
  saveQueue,
  sendNext,
} from "./dock";
import Icon from "./Icon";

/** The per-chat queues of messages typed while an agent worked. Every chat keeps its own, stored in `localStorage`
 *  (see `saveQueue`), so a queue sends on whichever chat's turn ends, open or not. `send` delivers a card as a
 *  line typed in `chat`; `ended` says how each chat's last turn ended (`Turns.ended`), and a new end sends the chat's
 *  first card or pauses its queue. State changes go through `change`, which reads the latest queue from a ref, so two
 *  events in one frame never act on a stale one, and a card is sent once (`claim` also keeps a second tab from sending it). */
export function useQueues(
  send: (text: string, images: Pic[], chat: string) => Promise<boolean>, // whether the server took it
  ended: Readonly<Record<string, { ended: Ended; n: number }>>,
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
  // A card the server refuses goes back first, and its queue waits for the human (the page has said why).
  const fire = useCallback(
    (chat: string, item?: Queued) => {
      if (!item || !claim(localStorage, item.id)) return;
      sender.current(item.text, item.images, chat).then((ok) => {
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
  return {
    queues,
    /** A message typed while the chat's agent works goes last. */
    add: (chat: string, text: string, images: Pic[]) =>
      change(chat, (q) => [enqueue(q, { id: crypto.randomUUID(), text, images }), 0]),
    /** The card goes now (into the running turn, or as a turn if none runs); the queue runs again. */
    steer: (chat: string, id: string) =>
      fire(
        chat,
        change(chat, (q) => {
          const [item, rest] = pull(q, id);
          return [resume(rest), item];
        }),
      ),
    /** The card leaves the queue; its text is returned for the composer. */
    edit: (chat: string, id: string) =>
      change(chat, (q) => {
        const [item, rest] = pull(q, id);
        return [rest, item?.text ?? ""];
      }),
    drop: (chat: string, id: string) => change(chat, (q) => [remove(q, id), 0]),
    /** The first card goes now, or, while the chat's turn runs, waits for that turn's end; the queue runs again. */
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

/** The open chat's queued messages as cards above the composer. */
export default function Queue(p: {
  queue: QueueState;
  onSteer: (id: string) => void;
  onEdit: (id: string) => void;
  onDelete: (id: string) => void;
  onNext: () => void;
  busy: boolean; // the chat's turn runs: `Send next` then only runs the queue again
}) {
  const { items, paused } = p.queue;
  if (!items.length) return null;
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
        {items.map((m) => (
          <li key={m.id}>
            <span className="queue-text">{m.text || "(images only)"}</span>
            {m.images.length > 0 && (
              <span className="queue-images">
                <Icon name="image" />
                {m.images.length}
              </span>
            )}
            <button
              type="button"
              className="ghost"
              disabled={m.images.length > 0}
              title={
                m.images.length
                  ? "A message with images cannot steer a turn: it runs as the next one"
                  : "Send it into the running turn now"
              }
              onClick={() => p.onSteer(m.id)}
            >
              Steer now
            </button>
            <button
              type="button"
              className="ghost"
              aria-label="Edit"
              title={
                m.images.length
                  ? "A message with images cannot be edited: delete it and send it again"
                  : "Edit: back to the composer"
              }
              disabled={m.images.length > 0}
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
