import { Fragment, memo, useState } from "react";
import type { ChangeDiffBody } from "../../../src/core/wire.ts";
import { clipDiff, moreHead } from "../blocks.ts";
import { type LineNote, type Row, spotOf } from "../changes.ts";
import Icon from "./Icon.tsx";

const DIFF = 40; // diff lines before the fold, in at most 8 hunks, as in the transcript

/** What the diff of the open file is: its body and its lines, or why there is none. */
export type Shown = { file: string; body: ChangeDiffBody | null; rows: Row[]; why: string };

/** One file's diff. A click on a line (or Enter on its number, which the arrows walk) opens a note under it; `notes` are
 *  every note not sent, in order, so a note's number is the one its message will give it. */
export default function ChangeDiff(p: {
  shown: Shown;
  notes: readonly LineNote[];
  onNote: (row: Row, at: number) => void;
  onText: (id: string, text: string) => void;
  onDrop: (id: string) => void;
  onSend: () => void;
}) {
  const [more, setMore] = useState(false);
  const { body, rows, file, why } = p.shown;
  if (body === null) return <p className="work-none">{why}</p>;
  if (body.binary) return <p className="work-none">A binary file: there is no text to show.</p>;
  const endings = body.endings && <p className="work-none">{body.endings}</p>;
  if (rows.length === 0) return endings || <p className="work-none">No line of text changed.</p>;
  const noted = new Map<string, { note: LineNote; at: number }>();
  for (const [i, note] of p.notes.entries())
    if (note.file === file && !note.gone) noted.set(spotOf(note), { note, at: i + 1 });
  const fold = clipDiff(rows, DIFF).shown.length;
  const all = more || rows.slice(fold).some((r) => noted.has(spotOf(r))); // a note is never folded away
  const lines = all ? rows : rows.slice(0, fold);
  return (
    <div className="cdiff">
      {endings}
      {lines.map((row, i) => {
        const has = row.n > 0 ? noted.get(spotOf(row)) : undefined;
        return (
          // biome-ignore lint/suspicious/noArrayIndexKey: lines of a diff repeat; their place is their identity
          <Fragment key={i}>
            <Line row={row} at={i} pin={has?.at ?? 0} onNote={p.onNote} />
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
      })}
      {lines.length < rows.length && (
        <button type="button" className="cmore" onClick={() => setMore(true)}>
          {moreHead(rows.length - lines.length)}
        </button>
      )}
      {body.truncated && (
        <p className="work-none">
          The diff is cut here: the file has more lines than the pane shows.
        </p>
      )}
    </div>
  );
}

/** One line: its number (its note's gold one, once it has a note) and its text. Kept out of the redraw a typed letter causes. */
const Line = memo(function Line(p: {
  row: Row;
  at: number; // its place in the diff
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
        tabIndex={p.at === 1 ? 0 : -1} // Tab stops at the first line, the arrows go on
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
