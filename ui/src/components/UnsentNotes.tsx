import type { LineNote } from "../change_view.ts";
import Icon from "./Icon.tsx";

/** Under a pane while notes on lines wait: those whose line is no more (`where` it was), and what to do with all of them. */
export default function UnsentNotes(p: {
  where: string;
  lost: readonly LineNote[];
  written: number;
  onDrop: (id: string) => void;
  /** every note goes */
  onDiscard: () => void;
  onSend: () => void;
}) {
  return (
    <div className="ch-unsent">
      {p.lost.length > 0 && (
        <>
          <p>These lines are no longer in {p.where}. Their notes can still be sent.</p>
          <ul>
            {p.lost.map((n) => (
              <li key={n.id}>
                <span>
                  <small>
                    {n.file}, line {n.n}
                  </small>
                  {n.text}
                </span>
                <button
                  type="button"
                  className="ib"
                  title="Delete this note"
                  aria-label={`Delete the note on line ${n.n} of ${n.file}`}
                  onClick={() => p.onDrop(n.id)}
                >
                  <Icon name="x" />
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      <div className="cv-send">
        <b>{p.written === 1 ? "1 note to send" : `${p.written} notes to send`}</b>
        <button
          type="button"
          onClick={() => {
            if (p.written === 0 || confirm("Throw these notes away?")) p.onDiscard();
          }}
        >
          Discard
        </button>
        <button
          type="button"
          className="primary"
          disabled={p.written === 0}
          title="Ctrl+Enter in a note"
          onClick={p.onSend}
        >
          Send to the agent
        </button>
      </div>
    </div>
  );
}
