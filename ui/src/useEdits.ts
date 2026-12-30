import { useCallback, useReducer } from "react";
import type { FigureMark } from "../../src/core/wire.ts";
import type { ChartSpec } from "./chart.ts";

/** What of a figure is changed by hand: a chart's values and looks, a diagram's words, what is drawn on a picture. */
export type Edited = ChartSpec | string | FigureMark[];
type Kept = { now: Edited; undo: Edited[]; redo: Edited[]; group: string };

/** What was changed in each figure and not saved, by its address: for the tab picked again, and (up to `MOST` letters) for the
 *  app opened again. */
const unsavedFigureEdits = new Map<string, Kept>();
const PREFIX = "edits:";
const MAX_SAVED_EDIT_CHARS = 1_000_000;
for (const key of Object.keys(localStorage)) {
  if (!key.startsWith(PREFIX)) continue;
  try {
    const now = JSON.parse(localStorage.getItem(key) ?? "") as Edited;
    unsavedFigureEdits.set(key.slice(PREFIX.length), { now, undo: [], redo: [], group: "" });
  } catch {}
  localStorage.removeItem(key);
}
addEventListener("pagehide", () => {
  for (const [id, k] of unsavedFigureEdits) {
    const text = JSON.stringify(k.now);
    try {
      if (text.length <= MAX_SAVED_EDIT_CHARS) localStorage.setItem(PREFIX + id, text);
    } catch {} // no room left there
  }
});

/** The figure at `id` as it is changed on the page: `base` is what is saved (null: not read yet). `put` with the `group` of the
 *  change before it goes on with that one (letters typed, a mark that moves), so one Undo takes both back. */
export function useEdits<T extends Edited>(id: string, base: T | null) {
  const [, drawn] = useReducer((n: number) => n + 1, 0);
  const k = base === null ? undefined : unsavedFigureEdits.get(id);
  const put = useCallback(
    (now: T, group = "") => {
      if (base === null) return;
      const was = unsavedFigureEdits.get(id);
      const on = group !== "" && was?.group === group;
      unsavedFigureEdits.set(id, {
        now,
        undo: on ? was.undo : [...(was?.undo ?? []), was?.now ?? base],
        redo: [],
        group,
      });
      drawn();
    },
    [id, base],
  );
  const dirty = k !== undefined && k.now !== base;
  const step = (from: "undo" | "redo", to: "undo" | "redo") => {
    // what was kept from the last time knows no steps: it goes back to what is saved
    const steps = k && k[from].length === 0 && from === "undo" && dirty ? [base as T] : k?.[from];
    if (!k || !steps?.length) return null;
    return () => {
      const now = steps[steps.length - 1];
      unsavedFigureEdits.set(id, {
        ...k,
        now,
        [from]: steps.slice(0, -1),
        [to]: [...k[to], k.now],
        group: "",
      });
      drawn();
    };
  };
  return {
    now: (k?.now ?? base) as T | null,
    dirty,
    put,
    undo: step("undo", "redo"),
    redo: step("redo", "undo"),
    /** it is saved, or not wanted */
    drop: () => {
      unsavedFigureEdits.delete(id);
      drawn();
    },
  };
}
export type Edits = ReturnType<typeof useEdits<Edited>>;
