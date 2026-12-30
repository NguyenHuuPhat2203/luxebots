import { useCallback, useState } from "react";

export type CellNote = { id: string; row: number; column: string; value: string; text: string };

const NO_NOTES: CellNote[] = [];
const draftsByTable = new Map<string, CellNote[]>();

export type CellNotes = {
  notes: CellNote[];
  keep: (next: CellNote[]) => void;
  mark: (row: number, column: string, value: string) => void;
};

export function useCellNotes(draftKey: string): CellNotes {
  const [, setRevision] = useState(0);
  const keep = useCallback(
    (next: CellNote[]): void => {
      draftsByTable.set(draftKey, next);
      setRevision((revision: number): number => revision + 1);
    },
    [draftKey],
  );
  const mark = useCallback(
    (row: number, column: string, value: string): void => {
      const notes = draftsByTable.get(draftKey) ?? NO_NOTES;
      const marked = notes.find((note) => note.row === row && note.column === column);
      if (!marked) keep([...notes, { id: crypto.randomUUID(), row, column, value, text: "" }]);
      else if (marked.text.trim() === "") keep(notes.filter((note) => note !== marked));
      else document.getElementById(`note-${marked.id}`)?.focus();
    },
    [draftKey, keep],
  );
  return { notes: draftsByTable.get(draftKey) ?? NO_NOTES, keep, mark };
}
