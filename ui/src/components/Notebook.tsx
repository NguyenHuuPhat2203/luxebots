import { memo, type ReactNode, useCallback, useMemo, useRef, useState } from "react";
import type { ChannelMessage } from "../../../src/core/wire.ts";
import { askText, type Intent } from "../ask_text.ts";
import { Path } from "../blocks/Frame.tsx";
import type { Draft } from "../composer.ts";
import { type Cell, type Output, readNotebook } from "../notebook.ts";
import { RecentMap } from "../recent_map.ts";
import { useFileText } from "../useFileText.ts";
import AskNotes from "./AskNotes.tsx";
import Chart from "./Chart.tsx";
import Markdown from "./Markdown.tsx";
import "../styles/data.css";

type CellNote = { id: string; cell: number; text: string };

const MAX_REMEMBERED_NOTEBOOKS: number = 50;
const MAX_QUOTED_SOURCE_CHARS: number = 80;
const unsentCellNotes: RecentMap<CellNote[]> = new RecentMap(MAX_REMEMBERED_NOTEBOOKS);

type NotebookProps = {
  chat: string;
  file: string;
  views: ReactNode;
  subscribe: (listener: (message: ChannelMessage) => void) => () => void;
  onSend: (draft: Draft) => void;
};

type CellNotes = {
  notes: CellNote[];
  saveNotes: (next: CellNote[]) => void;
  toggleCellNote: (cell: number) => void;
};

function useCellNotes(key: string): CellNotes {
  const [notes, setNotes] = useState(() => unsentCellNotes.get(key) ?? []);
  const latest = useRef(notes);
  latest.current = notes;
  const saveNotes = useCallback(
    (next: CellNote[]): void => {
      unsentCellNotes.set(key, next);
      latest.current = next;
      setNotes(next);
    },
    [key],
  );
  const toggleCellNote = useCallback(
    (cell: number): void => {
      const marked = latest.current.find((note) => note.cell === cell);
      if (marked) saveNotes(latest.current.filter((note) => note !== marked));
      else saveNotes([...latest.current, { id: crypto.randomUUID(), cell, text: "" }]);
    },
    [saveNotes],
  );
  return { notes, saveNotes, toggleCellNote };
}

function placeOfNote(note: CellNote, cells: readonly Cell[] | null): string {
  const firstLine = cells?.[note.cell - 1]?.source.trim().split("\n")[0] ?? "";
  const beginning = firstLine && `, which begins "${firstLine.slice(0, MAX_QUOTED_SOURCE_CHARS)}"`;
  return `cell ${note.cell}${beginning}`;
}

type CellNotesPanelProps = {
  file: string;
  cells: readonly Cell[];
  cellNotes: CellNotes;
  onSend: (draft: Draft) => void;
};

function CellNotesPanel({ file, cells, cellNotes, onSend }: CellNotesPanelProps): ReactNode {
  const { notes, saveNotes } = cellNotes;
  return (
    <AskNotes
      notes={notes.map((note) => ({
        id: note.id,
        label: `Cell ${note.cell}`,
        placed: true,
        text: note.text,
      }))}
      hint="Press Ask beside a cell to ask about it."
      explainsWithoutNotes
      onText={(id: string, text: string): void =>
        saveNotes(notes.map((note) => (note.id === id ? { ...note, text } : note)))
      }
      onDrop={(id: string): void => saveNotes(notes.filter((note) => note.id !== id))}
      onAdd={null}
      onAsk={(intent: Intent, ids: readonly string[]): void => {
        const marked = notes.filter((note) => ids.includes(note.id));
        saveNotes(notes.filter((note) => !ids.includes(note.id)));
        onSend({
          text: askText(
            intent,
            `the notebook ${file}`,
            marked.map((note) => ({ where: placeOfNote(note, cells), text: note.text })),
            marked.length > 0 ? "Cells are counted from 1, text cells too." : "",
          ),
          images: [],
        });
      }}
    />
  );
}

export default function Notebook(props: NotebookProps): ReactNode {
  const { chat, file, views, subscribe, onSend } = props;
  const { text, why } = useFileText(chat, file, subscribe);
  const cells = useMemo(() => (text === null ? null : readNotebook(text)), [text]);
  const cellNotes = useCellNotes(`${chat}|${file}`);
  const noteIndexByCell = new Map(cellNotes.notes.map((note, i) => [note.cell, i]));
  return (
    <section className="file-tab" aria-label={file}>
      <div className="file-bar">
        <p title={file}>
          <bdi>
            <Path path={file} />
          </bdi>
        </p>
        {views}
      </div>
      {cells === null ? (
        <p className="work-none file-none" role="status">
          {why || (text === null ? "Loading…" : "This file is not a notebook luxebots can read.")}
        </p>
      ) : (
        <>
          <div className="notebook">
            {cells.map((cell, index) => {
              const cellNumber = index + 1;
              return (
                <CellView
                  key={`cell ${cellNumber}`}
                  cell={cell}
                  cellNumber={cellNumber}
                  noteIndex={noteIndexByCell.get(cellNumber) ?? -1}
                  onMark={cellNotes.toggleCellNote}
                />
              );
            })}
            {cells.length === 0 && <p className="work-none">This notebook is empty.</p>}
          </div>
          <CellNotesPanel file={file} cells={cells} cellNotes={cellNotes} onSend={onSend} />
        </>
      )}
    </section>
  );
}

type CellViewProps = {
  cell: Cell;
  cellNumber: number;
  noteIndex: number;
  onMark: (cell: number) => void;
};

function CellCard(props: CellViewProps): ReactNode {
  const { cell, cellNumber, noteIndex, onMark } = props;
  return (
    <article
      className="notebook-cell"
      aria-label={`Cell ${cellNumber}`}
      data-marked={noteIndex >= 0 || undefined}
    >
      <div className="notebook-side">
        <span title={cell.run === null ? undefined : `Run number ${cell.run}`}>{cellNumber}</span>
        <button
          type="button"
          aria-pressed={noteIndex >= 0}
          onClick={(): void => onMark(cellNumber)}
        >
          Ask
        </button>
      </div>
      <div className="notebook-body">
        {cell.kind === "markdown" ? <Markdown text={cell.source} /> : <pre>{cell.source}</pre>}
        {cell.outputs.map((output, index) => {
          const outputKey = `output ${index}`;
          return <OutputView key={outputKey} output={output} cellNumber={cellNumber} />;
        })}
      </div>
    </article>
  );
}

const CellView = memo(CellCard);

type OutputViewProps = { output: Output; cellNumber: number };

function OutputView({ output, cellNumber }: OutputViewProps): ReactNode {
  if (output.kind === "image") return <img src={output.src} alt={`What cell ${cellNumber} drew`} />;
  if (output.kind === "chart")
    return (
      <div className="page-chart">
        <Chart title={`The chart of cell ${cellNumber}`} spec={output.spec} />
      </div>
    );
  return (
    <pre className={output.failed ? "notebook-output failed" : "notebook-output"}>
      {output.text}
    </pre>
  );
}
