import { Fragment, memo } from "react";
import { type LineNote, type Row, spotOf } from "../change_view.ts";
import Icon from "./Icon.tsx";

/** Whether a line past the first `fold` has a note: then none may be folded away. */
export const notedPast = (
  fold: number,
  rows: readonly Row[],
  notes: readonly LineNote[],
  file: string,
) => {
  const spots = new Set(notes.filter((n) => n.file === file && !n.gone).map(spotOf));
  return spots.size > 0 && rows.slice(fold).some((r) => spots.has(spotOf(r)));
};

/** Lines of `file` (a diff's, or its own) that take notes: a click on a line (or Enter on its number, which the arrows walk)
 *  opens a note under it. `notes` are every note not sent, in order, so a note's number is the one its message will give it. */
export default function NotedLines(p: {
  file: string;
  rows: readonly Row[];
  notes: readonly LineNote[];
  onNote: (row: Row, at: number) => void;
  onText: (id: string, text: string) => void;
  onDrop: (id: string) => void;
  onSend: () => void;
}) {
  const noted = new Map<string, { note: LineNote; at: number }>();
  for (const [i, note] of p.notes.entries())
    if (note.file === p.file && !note.gone) noted.set(spotOf(note), { note, at: i + 1 });
  const first = p.rows.findIndex((r) => r.n > 0);
  return p.rows.map((row, i) => {
    const has = row.n > 0 ? noted.get(spotOf(row)) : undefined;
    return (
      // biome-ignore lint/suspicious/noArrayIndexKey: lines repeat; their place is their identity
      <Fragment key={i}>
        <Line row={row} at={i} first={i === first} pin={has?.at ?? 0} onNote={p.onNote} />
        {has && (
          <div className="ln-note">
            <textarea
              id={`note-${has.note.id}`}
              rows={1}
              // biome-ignore lint/a11y/noAutofocus: the human just made this note, to write in it
              autoFocus={has.note.text === ""}
              aria-label={`Note ${has.at}, on line ${row.n}`}
              placeholder="What should change here?"
              value={has.note.text}
              onChange={(e) => p.onText(has.note.id, e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter" && (e.ctrlKey || e.metaKey)) p.onSend();
                if (e.key === "Escape" && has.note.text.trim() === "") p.onDrop(has.note.id);
              }}
            />
            <button
              type="button"
              className="ib"
              title={`Delete note ${has.at}`}
              aria-label={`Delete note ${has.at}`}
              onClick={() => p.onDrop(has.note.id)}
            >
              <Icon name="x" />
            </button>
          </div>
        )}
      </Fragment>
    );
  });
}

/** One line: its number (its note's gold one, once it has a note) and its text. Kept out of the redraw a typed letter causes. */
const Line = memo(function Line(p: {
  row: Row;
  at: number; // its place in the list
  first: boolean;
  pin: number;
  onNote: (row: Row, at: number) => void;
}) {
  const { row, pin } = p;
  if (row.n === 0) return <div className="ln d-hunk">{row.t}</div>;
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions lint/a11y/useKeyWithClickEvents: the number is the button, for the keyboard too; the rest of the line only widens it for the mouse
    <div
      className={`ln d-${row.k}`}
      onClick={() => {
        if (getSelection()?.isCollapsed !== false) p.onNote(row, p.at); // text dragged over to copy it is no click
      }}
    >
      <button
        type="button"
        className={pin ? "lno pin" : "lno"}
        data-n={row.n}
        tabIndex={p.first ? 0 : -1} // Tab stops at the first line, the arrows go on
        onKeyDown={(e) => {
          const step = e.key === "ArrowDown" ? 1 : e.key === "ArrowUp" ? -1 : 0;
          if (!step) return;
          e.preventDefault();
          const root = e.currentTarget.closest(".cdiff");
          const all = Array.from(root?.querySelectorAll<HTMLElement>(".lno") ?? []);
          all[all.indexOf(e.currentTarget) + step]?.focus();
        }}
        aria-label={pin ? `Go to note ${pin}` : `Write a note on line ${row.n}`}
      >
        {pin || row.n}
      </button>
      {row.t}
    </div>
  );
});
