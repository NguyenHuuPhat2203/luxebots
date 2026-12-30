import { useMemo, useState } from "react";
import type { FigureNote, Spot } from "./canvas_view.ts";
import type { Picked, Pin } from "./chart.ts";

const draftsByFigure = new Map<string, FigureNote[]>();

export function moveDraft(fromKey: string, toKey: string, notes: FigureNote[]): void {
  draftsByFigure.set(toKey, notes);
  if (fromKey !== toKey) draftsByFigure.delete(fromKey);
}

export const saveDraft = (key: string, notes: FigureNote[]): void => {
  draftsByFigure.set(key, notes);
};

export type FigureNotes = {
  notes: FigureNote[];
  setNotes: (notes: FigureNote[]) => void;
  keep: (next: FigureNote[]) => void;
  add: (spot: Spot | null) => void;
  onPick: (pick: Picked) => void;
  pins: (Pin | null)[];
};

export function useFigureNotes(key: string): FigureNotes {
  const [notes, setNotes] = useState((): FigureNote[] => draftsByFigure.get(key) ?? []);
  const [notedKey, setNotedKey] = useState(key);
  if (notedKey !== key) {
    setNotedKey(key);
    setNotes(draftsByFigure.get(key) ?? []);
  }
  const keep = (next: FigureNote[]): void => {
    draftsByFigure.set(key, next);
    setNotes(next);
  };
  const add = (spot: Spot | null): void =>
    keep([...notes, { id: crypto.randomUUID(), at: spot, text: "" }]);
  const onPick = (pick: Picked): void => {
    const marked = notes.find((note) => note.pick?.words === pick.words);
    if (!marked) keep([...notes, { id: crypto.randomUUID(), at: null, pick, text: "" }]);
    else if (marked.text.trim() === "") keep(notes.filter((note) => note !== marked));
  };
  const pins = useMemo((): (Pin | null)[] => notes.map((note) => note.pick?.pin ?? null), [notes]);
  return { notes, setNotes, keep, add, onPick, pins };
}
