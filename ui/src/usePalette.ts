import { type KeyboardEvent, useId, useState } from "react";
import type { CommandRow } from "../../src/core/wire.ts";
import { COMMAND_BOXES, type Box, OPENS, type Opens } from "./types.ts";

/** Whether `c` is a command whose arguments open a step-by-step box. */
export const isBox = (c: string): c is Box => (COMMAND_BOXES as readonly string[]).includes(c);

/** What choosing a command does besides typing it: open its UI, open its step-by-step box, or put it in the input. */
type Acts = {
  onOpen: (ui: Opens, text: string) => void;
  openBox: (box: Box) => void;
  setText: (text: string) => void;
};

/** The command palette: open while `text` is a lone `/word` (no space yet), filtered by prefix. `choose` runs a command (a
 *  bare one with a UI opens it, a choice opens its box, any other is typed); `key` takes the arrows, Tab and Enter and says
 *  whether it handled the key. */
export function usePalette(text: string, rows: readonly CommandRow[], acts: Acts) {
  const id = useId();
  const [cur, setCur] = useState(0);
  const word = text.startsWith("/") && !/\s/.test(text) ? text : null;
  const hits = word === null ? [] : rows.filter(([c]) => c.startsWith(word));
  const choose = (c: string) => {
    setCur(0);
    if (Object.hasOwn(OPENS, c)) {
      acts.onOpen(OPENS[c], c);
      acts.setText("");
    } else if (isBox(c)) {
      acts.openBox(c);
      acts.setText("");
    } else acts.setText(c);
  };
  const key = (e: KeyboardEvent): boolean => {
    if (hits.length === 0) return false;
    const [name] = hits[cur];
    const go = (done: () => void) => {
      e.preventDefault();
      done();
      return true;
    };
    if (e.key === "ArrowDown") return go(() => setCur((cur + 1) % hits.length));
    if (e.key === "ArrowUp") return go(() => setCur((cur + hits.length - 1) % hits.length));
    // Tab: type arguments; Enter opens the UI
    if (e.key === "Tab" && Object.hasOwn(OPENS, name)) return go(() => acts.setText(`${name} `));
    if (e.key === "Tab" || (e.key === "Enter" && !e.shiftKey && name !== text))
      return go(() => choose(name));
    return false;
  };
  return { id, word, hits, cur, reset: () => setCur(0), choose, key };
}
