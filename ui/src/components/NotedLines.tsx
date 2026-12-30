import {
  type ChangeEvent,
  Fragment,
  type KeyboardEvent as ReactKeyboardEvent,
  memo,
  type ReactNode,
} from "react";
import { type LineNote, type Row, spotOf } from "../change_view.ts";
import Icon from "./Icon.tsx";
import { focusIfEmpty } from "../rendering.ts";

type NotedLinesProps = {
  file: string;
  rows: readonly Row[];
  notes: readonly LineNote[];
  onNote: (row: Row, rowIndex: number) => void;
  onText: (id: string, text: string) => void;
  onDrop: (id: string) => void;
  onSend: () => void;
};

type NumberedNote = { note: LineNote; noteNumber: number };

function notesByLine(notes: readonly LineNote[], file: string): Map<string, NumberedNote> {
  const found = new Map<string, NumberedNote>();
  for (const [i, note] of notes.entries())
    if (note.file === file && !note.gone) found.set(spotOf(note), { note, noteNumber: i + 1 });
  return found;
}

export default function NotedLines(props: NotedLinesProps): ReactNode {
  const { file, rows, notes, onNote, onText, onDrop, onSend } = props;
  const noted = notesByLine(notes, file);
  const firstLine = rows.findIndex((row) => row.lineNumber > 0);
  return rows.map((row, index) => {
    const found = row.lineNumber > 0 ? noted.get(spotOf(row)) : undefined;
    return (
      <Fragment key={index}>
        <Line
          row={row}
          rowIndex={index}
          first={index === firstLine}
          noteNumber={found?.noteNumber ?? 0}
          onNote={onNote}
        />
        {found && (
          <NoteEditor
            numbered={found}
            line={row.lineNumber}
            onText={onText}
            onDrop={onDrop}
            onSend={onSend}
          />
        )}
      </Fragment>
    );
  });
}

type NoteEditorProps = Pick<NotedLinesProps, "onText" | "onDrop" | "onSend"> & {
  numbered: NumberedNote;
  line: number;
};

function NoteEditor({ numbered, line, onText, onDrop, onSend }: NoteEditorProps): ReactNode {
  const { note, noteNumber } = numbered;
  return (
    <div className="line-note">
      <textarea
        id={`note-${note.id}`}
        rows={1}
        ref={focusIfEmpty}
        aria-label={`Note ${noteNumber}, on line ${line}`}
        placeholder="What should change here?"
        value={note.text}
        onChange={(event: ChangeEvent<HTMLTextAreaElement>): void =>
          onText(note.id, event.target.value)
        }
        onKeyDown={(event: ReactKeyboardEvent): void => {
          if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) onSend();
          if (event.key === "Escape" && note.text.trim() === "") onDrop(note.id);
        }}
      />
      <button
        type="button"
        className="icon-button"
        title={`Delete note ${noteNumber}`}
        aria-label={`Delete note ${noteNumber}`}
        onClick={(): void => onDrop(note.id)}
      >
        <Icon name="x" />
      </button>
    </div>
  );
}

type LineProps = {
  row: Row;
  rowIndex: number;
  first: boolean;
  noteNumber: number;
  onNote: (row: Row, rowIndex: number) => void;
};

function stepOfArrow(key: string): number {
  if (key === "ArrowDown") return 1;
  return key === "ArrowUp" ? -1 : 0;
}

function walkLines(event: ReactKeyboardEvent<HTMLButtonElement>): void {
  const step = stepOfArrow(event.key);
  if (!step) return;
  event.preventDefault();
  const diff = event.currentTarget.closest(".diff");
  const numbers = Array.from(diff?.querySelectorAll<HTMLElement>(".line-number") ?? []);
  numbers[numbers.indexOf(event.currentTarget) + step]?.focus();
}

function NumberedLine({ row, rowIndex, first, noteNumber, onNote }: LineProps): ReactNode {
  if (row.lineNumber === 0) return <div className="code-line diff-hunk">{row.text}</div>;
  return (
    <div
      className={`code-line diff-${row.kind}`}
      onClick={(): void => {
        if (getSelection()?.isCollapsed !== false) onNote(row, rowIndex);
      }}
    >
      <button
        type="button"
        className={noteNumber ? "line-number pin" : "line-number"}
        data-n={row.lineNumber}
        tabIndex={first ? 0 : -1}
        onKeyDown={walkLines}
        aria-label={
          noteNumber ? `Go to note ${noteNumber}` : `Write a note on line ${row.lineNumber}`
        }
      >
        {noteNumber || row.lineNumber}
      </button>
      {row.text}
    </div>
  );
}

const Line = memo(NumberedLine);
