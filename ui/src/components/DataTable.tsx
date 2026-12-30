import { type ReactNode, useMemo, useRef } from "react";
import type { ChannelMessage } from "../../../src/core/wire.ts";
import { askText, type Intent } from "../ask_text.ts";
import type { Draft } from "../composer.ts";
import { numericColumns, MAX_COLUMNS } from "../table_page.ts";
import { type CellNote, type CellNotes, useCellNotes } from "../useCellNotes.ts";
import { useColumnSummary } from "../useColumnSummary.ts";
import { useStoredText } from "../useStored.ts";
import { type ShownTable, type TablePage, useTablePage } from "../useTablePage.ts";
import AskNotes, { type NoteRow } from "./AskNotes.tsx";
import { TableBar } from "./TableBar.tsx";
import { TableFooter } from "./TableFooter.tsx";
import { type Pins, TableGrid } from "./TableGrid.tsx";
import "../styles/data.css";

type Columns = { shown: string[]; names: string[]; isRightAligned: boolean[] };

function columnsOf(table: ShownTable | null): Columns {
  const shown = table?.columns.slice(0, MAX_COLUMNS) ?? [];
  const names = shown.map(
    (column: string, index: number) => column.trim() || `column ${index + 1}`,
  );
  return { shown, names, isRightAligned: numericColumns(shown, table?.rows ?? []) };
}

function pinsByRowOf(notes: readonly CellNote[]): ReadonlyMap<number, Pins> {
  const rows = new Map<number, Map<string, number>>();
  notes.forEach((note: CellNote, index: number) => {
    const pins = rows.get(note.row) ?? new Map<string, number>();
    rows.set(note.row, pins);
    if (!pins.has(note.column)) pins.set(note.column, index);
  });
  return rows;
}

const spotOf = (note: CellNote): string =>
  `row ${note.row}, ${note.column}: ${note.value === "" ? "empty" : note.value}`;

const partNameOf = (file: string): "sheet" | "table" =>
  /\.xls[xm]$/i.test(file) ? "sheet" : "table";

type CellQuestionsProps = {
  file: string;
  sheetNames: readonly string[];
  shownSheet: string;
  cells: CellNotes;
  onSend: (draft: Draft) => void;
};

function CellQuestions({
  file,
  sheetNames,
  shownSheet,
  cells,
  onSend,
}: CellQuestionsProps): ReactNode {
  const { notes, keep } = cells;
  const rows: NoteRow[] = notes.map((note: CellNote) => ({
    id: note.id,
    label: spotOf(note),
    placed: true,
    text: note.text,
  }));
  const ask = (intent: Intent, ids: readonly string[]): void => {
    const asked = notes.filter((note: CellNote) => ids.includes(note.id));
    keep(notes.filter((note: CellNote) => !ids.includes(note.id)));
    const named = `the table ${file}`;
    const where = sheetNames.length > 1 ? `${named}, ${partNameOf(file)} "${shownSheet}"` : named;
    onSend({
      text: askText(
        intent,
        where,
        asked.map((note: CellNote) => ({ where: spotOf(note), text: note.text })),
        asked.length > 0 ? "Row 1 is the first one under the column names." : "",
      ),
      images: [],
    });
  };
  return (
    <AskNotes
      notes={rows}
      hint="Click a cell to ask about it."
      explainsWithoutNotes
      onText={(id: string, text: string): void =>
        keep(notes.map((note: CellNote) => (note.id === id ? { ...note, text } : note)))
      }
      onDrop={(id: string): void => keep(notes.filter((note: CellNote) => note.id !== id))}
      onAdd={null}
      onAsk={ask}
    />
  );
}

type TableContentProps = {
  file: string;
  page: TablePage;
  table: ShownTable;
  summary: ReturnType<typeof useColumnSummary>;
  isSummaryOn: boolean;
  onSend: (draft: Draft) => void;
};

function TableContent({
  file,
  page,
  table,
  summary,
  isSummaryOn,
  onSend,
}: TableContentProps): ReactNode {
  const boxRef = useRef<HTMLDivElement>(null);
  const columns = useMemo((): Columns => columnsOf(table), [table]);
  const cells = useCellNotes(page.draftKey);
  const pinsByRow = useMemo(
    (): ReadonlyMap<number, Pins> => pinsByRowOf(cells.notes),
    [cells.notes],
  );
  const goTo = (from: number): void => {
    page.showFrom(from);
    if (boxRef.current) boxRef.current.scrollTop = 0;
  };
  return (
    <>
      <TableGrid
        boxRef={boxRef}
        columns={columns.shown}
        columnNames={columns.names}
        rows={table.rows}
        firstRow={table.from}
        isRightAligned={columns.isRightAligned}
        summary={isSummaryOn ? { body: summary } : null}
        pinsByRow={pinsByRow}
        onMark={cells.mark}
      />
      <TableFooter table={table} from={page.from} onGo={goTo} />
      <CellQuestions
        file={file}
        sheetNames={page.sheetNames}
        shownSheet={table.sheet ?? page.sheet}
        cells={cells}
        onSend={onSend}
      />
    </>
  );
}

type DataTableProps = {
  chat: string;
  file: string;
  views: ReactNode;
  subscribe: (listener: (message: ChannelMessage) => void) => () => void;
  onSend: (draft: Draft) => void;
};

export default function DataTable({
  chat,
  file,
  views,
  subscribe,
  onSend,
}: DataTableProps): ReactNode {
  const page = useTablePage({ chat, file, subscribe });
  const [summaryChoice, setSummaryChoice] = useStoredText("column-summary", "on");
  const isSummaryOn = summaryChoice === "on";
  const summary = useColumnSummary({
    chat,
    file,
    sheet: page.sheet,
    isShown: isSummaryOn,
    subscribe,
  });
  const { table, refusal } = page;
  return (
    <section className="file-tab" aria-label={file}>
      <TableBar
        chat={chat}
        file={file}
        partName={partNameOf(file)}
        sheetNames={page.sheetNames}
        shownSheet={table?.sheet ?? page.sheet}
        onSheet={page.showSheet}
        onRefusal={page.setRefusal}
        isSummaryOn={isSummaryOn}
        onToggleSummary={(): void => setSummaryChoice(isSummaryOn ? "off" : "on")}
        views={views}
      />
      {refusal && table && (
        <p className="file-why" role="alert">
          {refusal}
        </p>
      )}
      {!table ? (
        <p className="work-none file-none" role="status">
          {refusal || "Loading…"}
        </p>
      ) : (
        <TableContent
          file={file}
          page={page}
          table={table}
          summary={summary}
          isSummaryOn={isSummaryOn}
          onSend={onSend}
        />
      )}
    </section>
  );
}
