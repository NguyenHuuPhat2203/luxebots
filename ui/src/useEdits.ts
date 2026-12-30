import { useCallback, useReducer } from "react";
import {
  afterStep,
  type Edited,
  type FigureHistory,
  type HistorySide,
  withChange,
} from "./figure_history.ts";

export type { Edited };

const unsavedFigureEdits = new Map<string, FigureHistory>();
const STORAGE_PREFIX = "edits:";
const MAX_SAVED_EDIT_CHARS = 1_000_000;

function restoredEdit(key: string): Edited | null {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "") as Edited;
  } catch (error) {
    console.warn(`an unsaved figure edit under ${key} could not be read`, error);
    return null;
  }
}

function keepIfRoom(key: string, text: string): void {
  try {
    localStorage.setItem(key, text);
  } catch (error) {
    console.warn(`no room to keep the unsaved figure edit under ${key}`, error);
  }
}

function keepUnsavedEdits(): void {
  for (const [id, history] of unsavedFigureEdits) {
    const text = JSON.stringify(history.now);
    if (text.length <= MAX_SAVED_EDIT_CHARS) keepIfRoom(STORAGE_PREFIX + id, text);
  }
}

export function restoreFigureEdits(): void {
  for (const key of Object.keys(localStorage)) {
    if (!key.startsWith(STORAGE_PREFIX)) continue;
    const now = restoredEdit(key);
    if (now !== null)
      unsavedFigureEdits.set(key.slice(STORAGE_PREFIX.length), {
        now,
        undo: [],
        redo: [],
        group: "",
      });
    localStorage.removeItem(key);
  }
  addEventListener("pagehide", keepUnsavedEdits);
}

export type Edits<T extends Edited = Edited> = {
  now: T | null;
  dirty: boolean;
  put: (now: T, group?: string) => void;
  undo: (() => void) | null;
  redo: (() => void) | null;
  drop: () => void;
};

type Stepper = { id: string; saved: Edited | null; redraw: () => void };

function stepOf(
  { id, saved, redraw }: Stepper,
  from: HistorySide,
  onto: HistorySide,
): (() => void) | null {
  const history = saved === null ? undefined : unsavedFigureEdits.get(id);
  if (!history) return null;
  const restoredOnly = history[from].length === 0 && from === "undo" && history.now !== saved;
  const steps = restoredOnly ? [saved as Edited] : history[from];
  if (steps.length === 0) return null;
  return (): void => {
    unsavedFigureEdits.set(id, afterStep({ history, steps, from, onto }));
    redraw();
  };
}

export function useEdits<T extends Edited>(id: string, saved: T | null): Edits<T> {
  const [, redraw] = useReducer((count: number) => count + 1, 0);
  const history = saved === null ? undefined : unsavedFigureEdits.get(id);
  const put = useCallback(
    (next: T, group = ""): void => {
      if (saved === null) return;
      const previous = unsavedFigureEdits.get(id);
      unsavedFigureEdits.set(id, withChange({ previous, saved, next, group }));
      redraw();
    },
    [id, saved],
  );
  const stepper: Stepper = { id, saved, redraw };
  return {
    now: (history?.now ?? saved) as T | null,
    dirty: history !== undefined && history.now !== saved,
    put,
    undo: stepOf(stepper, "undo", "redo"),
    redo: stepOf(stepper, "redo", "undo"),
    drop: (): void => {
      unsavedFigureEdits.delete(id);
      redraw();
    },
  };
}
