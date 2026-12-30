import {
  type ChangeEvent,
  Fragment,
  type KeyboardEvent as ReactKeyboardEvent,
  memo,
  type ReactNode,
} from "react";
import { type LineNote, type Row, spotOf } from "../change_view.ts";
import Icon from "./Icon.tsx";

export const hasNoteBeyondFold = (
  fold: number,
  rows: readonly Row[],
  notes: readonly LineNote[],
  file: string,
): boolean => {
  const spots = new Set(notes.filter((note) => note.file === file && !note.gone).map(spotOf));
  return spots.size > 0 && rows.slice(fold).some((row) => spots.has(spotOf(row)));
};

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
  const firstLine = rows.findIndex((row) => row.n > 0);
  return rows.map((row, index) => {
    const found = row.n > 0 ? noted.get(spotOf(row)) : undefined;
    const rowKey = `row ${index}`;
    return (
      <Fragment key={rowKey}>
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
            line={row.n}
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
  const fieldProps = { autoFocus: note.text === "" };
  return (
    <div className="ln-note">
      <textarea
        id={`note-${note.id}`}
        rows={1}
        {...fieldProps}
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
        className="ib"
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
  const diff = event.currentTarget.closest(".cdiff");
  const numbers = Array.from(diff?.querySelectorAll<HTMLElement>(".lno") ?? []);
  numbers[numbers.indexOf(event.currentTarget) + step]?.focus();
}

function NumberedLine({ row, rowIndex, first, noteNumber, onNote }: LineProps): ReactNode {
  if (row.n === 0) return <div className="ln d-hunk">{row.text}</div>;
  const rowHandlers = {
    onClick: (): void => {
      if (getSelection()?.isCollapsed !== false) onNote(row, rowIndex);
    },
  };
  return (
    <div className={`ln d-${row.kind}`} {...rowHandlers}>
      <button
        type="button"
        className={noteNumber ? "lno pin" : "lno"}
        data-n={row.n}
        tabIndex={first ? 0 : -1}
        onKeyDown={walkLines}
        aria-label={noteNumber ? `Go to note ${noteNumber}` : `Write a note on line ${row.n}`}
      >
        {noteNumber || row.n}
      </button>
      {row.text}
    </div>
  );
}

const Line = memo(NumberedLine);
