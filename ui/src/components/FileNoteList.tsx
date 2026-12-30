import type { ChangeEvent, KeyboardEvent, ReactNode } from "react";
import type { LineNote } from "../change_view.ts";
import type { Spot } from "../file_tree.ts";
import Icon from "./Icon.tsx";
import { focusIfEmpty } from "../rendering.ts";

type NoteActions = {
  onOpen: (spot: Spot) => void;
  write: (id: string, text: string) => void;
  drop: (id: string) => void;
  send: () => void;
};

type NoteItemProps = NoteActions & { note: LineNote; number: number; file: string };

function NoteItem({ note, number, file, onOpen, write, drop, send }: NoteItemProps): ReactNode {
  return (
    <li>
      <b className="canvas-pin">{number}</b>
      <div>
        <button
          type="button"
          className="file-spot"
          disabled={note.gone}
          title={note.quote.trim()}
          onClick={(): void => onOpen({ file: note.file, line: note.lineNumber })}
        >
          {note.file}, line {note.lineNumber}
          {note.gone && " (this line is gone, the note can still be sent)"}
        </button>
        <textarea
          id={`note-${note.id}`}
          rows={1}
          ref={note.file === file ? focusIfEmpty : undefined}
          aria-label={`Note ${number}, on line ${note.lineNumber} of ${note.file}`}
          placeholder="What should change here?"
          value={note.text}
          onChange={(event: ChangeEvent<HTMLTextAreaElement>): void =>
            write(note.id, event.target.value)
          }
          onKeyDown={(event: KeyboardEvent): void => {
            if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) send();
            if (event.key === "Escape" && note.text.trim() === "") drop(note.id);
          }}
        />
      </div>
      <button
        type="button"
        className="icon-button"
        title={`Delete note ${number}`}
        aria-label={`Delete note ${number}`}
        onClick={(): void => drop(note.id)}
      >
        <Icon name="x" />
      </button>
    </li>
  );
}

type FileNoteListProps = NoteActions & {
  notes: readonly LineNote[];
  file: string;
  isSendable: boolean;
};

export function FileNoteList({
  notes,
  file,
  isSendable,
  ...actions
}: FileNoteListProps): ReactNode {
  return (
    <div className="canvas-notes file-notes">
      <ol>
        {notes.map((note: LineNote, index: number) => (
          <NoteItem key={note.id} note={note} number={index + 1} file={file} {...actions} />
        ))}
      </ol>
      <div className="canvas-send">
        <button
          type="button"
          className="primary"
          disabled={!isSendable}
          title="Ctrl+Enter in a note"
          onClick={actions.send}
        >
          Send to the agent
        </button>
      </div>
    </div>
  );
}
