import { type KeyboardEvent, useId, useState } from "react";
import type { CommandRow } from "../../src/core/wire.ts";
import { type CommandBoxName, COMMAND_BOXES, OPENS, type Opens } from "./types.ts";

export const isBox = (command: string): command is CommandBoxName =>
  (COMMAND_BOXES as readonly string[]).includes(command);

type PaletteActions = {
  onOpen: (panel: Opens, text: string) => void;
  openBox: (box: CommandBoxName) => void;
  setText: (text: string) => void;
};

export type Palette = {
  id: string;
  word: string | null;
  hits: readonly CommandRow[];
  selectedIndex: number;
  reset: () => void;
  choose: (command: string) => void;
  key: (event: KeyboardEvent) => boolean;
};

function chooseCommand(command: string, actions: PaletteActions): void {
  if (Object.hasOwn(OPENS, command)) {
    actions.onOpen(OPENS[command], command);
    actions.setText("");
  } else if (isBox(command)) {
    actions.openBox(command);
    actions.setText("");
  } else actions.setText(command);
}

type PaletteKey = {
  event: KeyboardEvent;
  name: string;
  text: string;
  step: (offset: number) => void;
  choose: (command: string) => void;
  setText: (text: string) => void;
};

function actionOf({ event, name, text, step, choose, setText }: PaletteKey): (() => void) | null {
  if (event.key === "ArrowDown") return () => step(1);
  if (event.key === "ArrowUp") return () => step(-1);
  if (event.key === "Tab" && Object.hasOwn(OPENS, name)) return () => setText(`${name} `);
  const enters = event.key === "Enter" && !event.shiftKey && name !== text;
  return event.key === "Tab" || enters ? () => choose(name) : null;
}

export function usePalette(
  text: string,
  rows: readonly CommandRow[],
  actions: PaletteActions,
): Palette {
  const id = useId();
  const [cur, setCur] = useState(0);
  const word = text.startsWith("/") && !/\s/.test(text) ? text : null;
  const hits = word === null ? [] : rows.filter(([command]) => command.startsWith(word));
  const choose = (command: string): void => {
    setCur(0);
    chooseCommand(command, actions);
  };
  const step = (offset: number): void => setCur((cur + offset + hits.length) % hits.length);
  const key = (event: KeyboardEvent): boolean => {
    if (hits.length === 0) return false;
    const [name] = hits[cur];
    const action = actionOf({ event, name, text, step, choose, setText: actions.setText });
    if (!action) return false;
    event.preventDefault();
    action();
    return true;
  };
  return { id, word, hits, selectedIndex: cur, reset: () => setCur(0), choose, key };
}
