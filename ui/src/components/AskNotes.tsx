import type { ChangeEvent, ReactNode } from "react";
import type { Intent } from "../ask_text.ts";
import Icon from "./Icon.tsx";

export type NoteRow = { id: string; label: string; placed: boolean; text: string };

type AskNotesProps = {
  notes: readonly NoteRow[];
  hint: string;
  failed?: string;
  busy?: boolean;
  explainsWithoutNotes: boolean;
  onText: (id: string, text: string) => void;
  onDrop: (id: string) => void;
  onAdd: (() => void) | null;
  onAsk: (intent: Intent, ids: readonly string[]) => void;
};

export default function AskNotes({
  notes,
  hint,
  failed,
  busy = false,
  explainsWithoutNotes,
  onText,
  onDrop,
  onAdd,
  onAsk,
}: AskNotesProps): ReactNode {
  return (
    <div className="canvas-notes">
      {notes.length === 0 ? (
        <p>{hint}</p>
      ) : (
        <ol>
          {notes.map((note, i) => (
            <NoteItem key={note.id} note={note} pin={i + 1} onText={onText} onDrop={onDrop} />
          ))}
        </ol>
      )}
      {failed && <p role="alert">{failed}</p>}
      <SendRow
        notes={notes}
        isBusy={busy}
        explainsWithoutNotes={explainsWithoutNotes}
        onAdd={onAdd}
        onAsk={onAsk}
      />
    </div>
  );
}

type NoteItemProps = {
  note: NoteRow;
  pin: number;
  onText: (id: string, text: string) => void;
  onDrop: (id: string) => void;
};

function focusIfEmpty(element: HTMLTextAreaElement | null): void {
  if (element?.value === "") element.focus();
}

function NoteItem({ note, pin, onText, onDrop }: NoteItemProps): ReactNode {
  return (
    <li>
      <b className="canvas-pin">{pin}</b>
      <div>
        {note.label && <small title={note.label}>{note.label}</small>}
        <textarea
          id={`note-${note.id}`}
          rows={1}
          ref={focusIfEmpty}
          aria-label={`Note ${pin}${note.label && `, on ${note.label}`}`}
          placeholder="Your question or change"
          value={note.text}
          onChange={(event: ChangeEvent<HTMLTextAreaElement>): void =>
            onText(note.id, event.target.value)
          }
        />
      </div>
      <button
        type="button"
        className="icon-button"
        title={`Delete note ${pin}`}
        aria-label={`Delete note ${pin}`}
        onClick={() => onDrop(note.id)}
      >
        <Icon name="x" />
      </button>
    </li>
  );
}

type SendRowProps = {
  notes: readonly NoteRow[];
  isBusy: boolean;
  explainsWithoutNotes: boolean;
  onAdd: (() => void) | null;
  onAsk: (intent: Intent, ids: readonly string[]) => void;
};

function SendRow({ notes, isBusy, explainsWithoutNotes, onAdd, onAsk }: SendRowProps): ReactNode {
  const written = notes.filter((note) => note.text.trim() !== "");
  const placedOrWritten = notes.filter((note) => note.placed || note.text.trim() !== "");
  const askWith = (intent: Intent, chosen: readonly NoteRow[]) => (): void =>
    onAsk(
      intent,
      chosen.map((note) => note.id),
    );
  return (
    <div className="canvas-send">
      {onAdd && (
        <button type="button" onClick={onAdd}>
          Add a note
        </button>
      )}
      <button
        type="button"
        title="Ask the agent what this shows, and why"
        disabled={isBusy || (!explainsWithoutNotes && placedOrWritten.length === 0)}
        onClick={askWith("explain", placedOrWritten)}
      >
        Explain
      </button>
      <button
        type="button"
        title="Something looks wrong: the agent finds out whether the data, the calculation or the drawing is"
        disabled={isBusy || (onAdd === null && placedOrWritten.length === 0)}
        onClick={
          placedOrWritten.length === 0 ? (onAdd ?? undefined) : askWith("problem", placedOrWritten)
        }
      >
        Report a problem
      </button>
      {notes.length > 0 && (
        <button
          type="button"
          className="primary"
          title="Send the notes as what to change"
          disabled={isBusy || written.length === 0}
          onClick={askWith("change", written)}
        >
          Send to the agent
        </button>
      )}
    </div>
  );
}
