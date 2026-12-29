import { PAUSE_TEXT, type Queue as QueueState } from "../dock.ts";
import Icon from "./Icon.tsx";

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
      <span className="queue-text">{text || "(no words, only files)"}</span>
      {images > 0 && (
        <span className="queue-images">
          <Icon name="paperclip" />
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
