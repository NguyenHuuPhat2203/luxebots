import type { Intent } from "../ask_text.ts";
import Icon from "./Icon.tsx";

/** A mark the human made and what they wrote about it. `label`: what it is on ("" when its number says it); `placed`: it is
 *  on something, so it can be asked about without a word. */
export type NoteRow = { id: string; label: string; placed: boolean; text: string };

/** The notes under a figure, a table or a notebook, and what to do with them: have them explained, have what is wrong
 *  found, or send them as changes to make. `whole`: with no notes the thing itself can be explained. */
export default function AskNotes(p: {
  notes: readonly NoteRow[];
  hint: string;
  failed?: string;
  busy?: boolean;
  whole: boolean;
  onText: (id: string, text: string) => void;
  onDrop: (id: string) => void;
  onAdd: (() => void) | null;
  onAsk: (intent: Intent, ids: readonly string[]) => void;
}) {
  const { notes, busy = false } = p;
  const written = notes.filter((n) => n.text.trim() !== "");
  const said = notes.filter((n) => n.placed || n.text.trim() !== "");
  const ask = (intent: Intent, of: readonly NoteRow[]) => () =>
    p.onAsk(
      intent,
      of.map((n) => n.id),
    );
  return (
    <div className="cv-notes">
      {notes.length === 0 ? (
        <p>{p.hint}</p>
      ) : (
        <ol>
          {notes.map((n, i) => (
            <li key={n.id}>
              <b className="cv-pin">{i + 1}</b>
              <div>
                {n.label && <small title={n.label}>{n.label}</small>}
                <textarea
                  id={`note-${n.id}`}
                  rows={1}
                  // biome-ignore lint/a11y/noAutofocus: the human just made this note, to write in it
                  autoFocus={n.text === ""}
                  aria-label={`Note ${i + 1}${n.label && `, on ${n.label}`}`}
                  placeholder="Your question or change"
                  value={n.text}
                  onChange={(e) => p.onText(n.id, e.target.value)}
                />
              </div>
              <button
                type="button"
                className="ib"
                title={`Delete note ${i + 1}`}
                aria-label={`Delete note ${i + 1}`}
                onClick={() => p.onDrop(n.id)}
              >
                <Icon name="x" />
              </button>
            </li>
          ))}
        </ol>
      )}
      {p.failed && <p role="alert">{p.failed}</p>}
      <div className="cv-send">
        {p.onAdd && (
          <button type="button" onClick={p.onAdd}>
            Add a note
          </button>
        )}
        <button
          type="button"
          title="Ask the agent what this shows, and why"
          disabled={busy || (!p.whole && said.length === 0)}
          onClick={ask("explain", said)}
        >
          Explain
        </button>
        <button
          type="button"
          title="Something looks wrong: the agent finds out whether the data, the calculation or the drawing is"
          disabled={busy || (p.onAdd === null && said.length === 0)}
          onClick={said.length === 0 ? (p.onAdd ?? undefined) : ask("problem", said)}
        >
          Report a problem
        </button>
        {notes.length > 0 && (
          <button
            type="button"
            className="primary"
            title="Send the notes as what to change"
            disabled={busy || written.length === 0}
            onClick={ask("change", written)}
          >
            Send to the agent
          </button>
        )}
      </div>
    </div>
  );
}
