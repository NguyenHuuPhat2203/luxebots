import { useCallback, useState } from "react";
import { type LineNote, type Row, spotOf } from "./change_view.ts";

const NONE: LineNote[] = [];

/** The notes on lines written in `chat` and not sent, out of `store` (one pane's, by chat: it lives as long as the page, for
 *  the tab picked again). `add` opens one on a line, or goes to the one there; one left empty makes room for it. */
export function useLineNotes(store: Map<string, LineNote[]>, chat: string) {
  const [, redraw] = useState(0);
  const keep = useCallback(
    (next: (now: LineNote[]) => LineNote[]) => {
      store.set(chat, next(store.get(chat) ?? NONE));
      redraw((n) => n + 1);
    },
    [store, chat],
  );
  const add = useCallback(
    (file: string, row: Row, at: number) => {
      const has = (store.get(chat) ?? NONE).find(
        (n) => n.file === file && !n.gone && spotOf(n) === spotOf(row),
      );
      if (has) return document.getElementById(`note-${has.id}`)?.focus();
      const { side, n, t } = row;
      const fresh = { id: crypto.randomUUID(), file, side, n, at, quote: t.slice(1), text: "" };
      keep((now) => [...now.filter((x) => x.text.trim() !== ""), fresh]);
    },
    [store, chat, keep],
  );
  return {
    notes: store.get(chat) ?? NONE,
    keep,
    add,
    write: (id: string, text: string) =>
      keep((now) => now.map((n) => (n.id === id ? { ...n, text } : n))),
    drop: (id: string) => keep((now) => now.filter((n) => n.id !== id)),
  };
}
