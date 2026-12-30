import { useCallback, useMemo, useState } from "react";
import { type LineNote, type Row, spotOf } from "./change_view.ts";

const NO_NOTES: LineNote[] = [];

type NotesUpdate = (notes: LineNote[]) => LineNote[];

export type LineNotes = {
  notes: LineNote[];
  keep: (update: NotesUpdate) => void;
  add: (file: string, row: Row, position: number) => void;
  write: (id: string, text: string) => void;
  drop: (id: string) => void;
};

export function useLineNotes(store: Map<string, LineNote[]>, chat: string): LineNotes {
  const [, redraw] = useState(0);
  const keep = useCallback(
    (update: NotesUpdate): void => {
      store.set(chat, update(store.get(chat) ?? NO_NOTES));
      redraw((previous) => previous + 1);
    },
    [store, chat],
  );
  const add = useCallback(
    (file: string, row: Row, position: number): void => {
      const existing = (store.get(chat) ?? NO_NOTES).find(
        (note) => note.file === file && !note.gone && spotOf(note) === spotOf(row),
      );
      if (existing) {
        document.getElementById(`note-${existing.id}`)?.focus();
        return;
      }
      const { side, n: lineNumber, text: diffText } = row;
      const fresh = {
        id: crypto.randomUUID(),
        file,
        side,
        n: lineNumber,
        at: position,
        quote: diffText.slice(1),
        text: "",
      };
      keep((current) => [...current.filter((note) => note.text.trim() !== ""), fresh]);
    },
    [store, chat, keep],
  );
  const notes = store.get(chat) ?? NO_NOTES;
  return useMemo(
    () => ({
      notes,
      keep,
      add,
      write: (id: string, text: string): void =>
        keep((current) => current.map((note) => (note.id === id ? { ...note, text } : note))),
      drop: (id: string): void => keep((current) => current.filter((note) => note.id !== id)),
    }),
    [notes, keep, add],
  );
}
