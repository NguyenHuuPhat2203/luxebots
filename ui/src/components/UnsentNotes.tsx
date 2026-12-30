import type { ReactNode } from "react";
import type { LineNote } from "../change_view.ts";
import Icon from "./Icon.tsx";

type LostNotesProps = {
  where: string;
  notes: readonly LineNote[];
  onDrop: (id: string) => void;
};

function LostNotes({ where, notes, onDrop }: LostNotesProps): ReactNode {
  return (
    <>
      <p>These lines are no longer in {where}. Their notes can still be sent.</p>
      <ul>
        {notes.map(
          (note): ReactNode => (
            <li key={note.id}>
              <span>
                <small>
                  {note.file}, line {note.lineNumber}
                </small>
                {note.text}
              </span>
              <button
                type="button"
                className="icon-button"
                title="Delete this note"
                aria-label={`Delete the note on line ${note.lineNumber} of ${note.file}`}
                onClick={(): void => onDrop(note.id)}
              >
                <Icon name="x" />
              </button>
            </li>
          ),
        )}
      </ul>
    </>
  );
}

type UnsentNotesProps = {
  where: string;
  lost: readonly LineNote[];
  written: number;
  onDrop: (id: string) => void;
  onDiscard: () => void;
  onSend: () => void;
};

export default function UnsentNotes({
  where,
  lost,
  written,
  onDrop,
  onDiscard,
  onSend,
}: UnsentNotesProps): ReactNode {
  const discard = (): void => {
    if (written === 0 || confirm("Throw these notes away?")) onDiscard();
  };
  return (
    <div className="changes-unsent">
      {lost.length > 0 && <LostNotes where={where} notes={lost} onDrop={onDrop} />}
      <div className="canvas-send">
        <b>{written === 1 ? "1 note to send" : `${written} notes to send`}</b>
        <button type="button" onClick={discard}>
          Discard
        </button>
        <button
          type="button"
          className="primary"
          disabled={written === 0}
          title="Ctrl+Enter in a note"
          onClick={onSend}
        >
          Send to the agent
        </button>
      </div>
    </div>
  );
}
