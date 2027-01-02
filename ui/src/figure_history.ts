import type { FigureMark } from "../../src/core/wire.ts";
import type { ChartSpec } from "./chart.ts";

export type Edited = ChartSpec | string | FigureMark[];
export type FigureHistory = { now: Edited; undo: Edited[]; redo: Edited[]; group: string };
export type HistorySide = "undo" | "redo";

export const MAX_UNDO_STEPS = 100;

export type FigureChange = {
  previous: FigureHistory | undefined;
  saved: Edited;
  next: Edited;
  group: string;
};

export function withChange({ previous, saved, next, group }: FigureChange): FigureHistory {
  const goesOn = group !== "" && previous?.group === group;
  const undo = goesOn
    ? previous.undo
    : [...(previous?.undo ?? []), previous?.now ?? saved].slice(-MAX_UNDO_STEPS);
  return { now: next, undo, redo: [], group };
}

type Step = { history: FigureHistory; steps: Edited[]; from: HistorySide; onto: HistorySide };

export function afterStep({ history, steps, from, onto }: Step): FigureHistory {
  return {
    ...history,
    now: steps[steps.length - 1],
    [from]: steps.slice(0, -1),
    [onto]: [...history[onto], history.now],
    group: "",
  };
}
