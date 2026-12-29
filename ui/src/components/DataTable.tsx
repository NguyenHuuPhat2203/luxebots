import { type ReactNode, useEffect, useRef, useState } from "react";
import type { ChannelMsg, ErdBody, TableBody } from "../../../src/core/wire.ts";
import { call } from "../api.ts";
import { askText } from "../ask.ts";
import { Path, useOpenFigure } from "../blocks/Frame.tsx";
import { Loader, touches } from "../changes.ts";
import type { Draft } from "../compose.ts";
import { numeric, PAGE, pageOf, WIDE } from "../table.ts";
import AskNotes, { type NoteRow } from "./AskNotes.tsx";
import Icon from "./Icon.tsx";
import "../styles/data.css";

/** A cell the human marked: its row (counted from 1), its column and what it held. */
type Note = { id: string; row: number; column: string; value: string; text: string };

/** What was marked in each table and not sent, and the page it stood on: kept for the tab picked again. */
const drafts = new Map<string, Note[]>();
const pages = new Map<string, number>();
/** The sheet (a database: the table) each file stood on. */
const sheets = new Map<string, string>();

const n = (v: number) => v.toLocaleString("en");

/** What a file that holds several tables calls one of them. */
const partOf = (file: string) => (/\.xls[xm]$/i.test(file) ? "sheet" : "table");

/** A CSV, TSV or Parquet file, a sheet of an Excel workbook or a table of a SQLite file, as a table, a page of rows at a time. A click marks a cell to ask about. The page is read again when the
 *  chat's agent writes. */
export default function DataTable(p: {
  chat: string;
  file: string;
  /** the switch to the file's text; null: it has none */
  views: ReactNode;
  subscribe: (fn: (m: ChannelMsg) => void) => () => void;
  onSend: (draft: Draft) => void;
}) {
  const { chat, file, subscribe } = p;
  const book = `${chat}|${file}`;
  const [sheet, setSheet] = useState(() => sheets.get(book) ?? "");
  const key = `${book}|${sheet}`;
  const [from, setFrom] = useState(() => pages.get(key) ?? 0);
  const [table, setTable] = useState<Exclude<TableBody, { why: string }> | null>(null);
  const [names, setNames] = useState<string[]>([]);
  const [why, setWhy] = useState("");
  const [notes, setNotes] = useState(() => drafts.get(key) ?? []);
  const box = useRef<HTMLDivElement>(null);
  const keep = (next: Note[]) => {
    drafts.set(key, next);
    setNotes(next);
  };
  useEffect(() => {
    pages.set(key, from);
    const l = new Loader<TableBody>(
      async () => {
        const q = new URLSearchParams({
          chat,
          file,
          from: String(from),
          count: String(PAGE),
          sheet,
        });
        const r = await call<TableBody>(`/api/code/table?${q}`);
        return r.ok ? r.body : { why: r.error };
      },
      (now) => {
        setWhy(now.why ?? "");
        if (now.why !== undefined) return;
        setTable(now);
        setNames(now.sheets ?? []);
        if (from > 0 && from >= now.total) setFrom(pageOf(now.total, now.total)); // it got shorter
      },
      setWhy,
    );
    l.poke();
    const off = subscribe((m) => {
      if (touches(m, chat)) l.poke();
    });
    return () => {
      off();
      l.stop();
    };
  }, [chat, file, from, key, sheet, subscribe]);
  const turn = (to: string) => {
    const next = `${book}|${to}`;
    sheets.set(book, to);
    setSheet(to);
    setTable(null);
    setFrom(pages.get(next) ?? 0);
    setNotes(drafts.get(next) ?? []);
  };
  const go = (to: number) => {
    setFrom(to);
    if (box.current) box.current.scrollTop = 0;
  };
  const figure = useOpenFigure();
  const [drawing, setDrawing] = useState(false);
  const draw = async () => {
    setDrawing(true);
    const r = await call<ErdBody>(`/api/code/erd?${new URLSearchParams({ chat, file })}`, {
      method: "POST",
    });
    setDrawing(false);
    setWhy(r.ok ? "" : r.error);
    if (r.ok) figure?.(r.body.url);
  };
  const total = table?.total ?? 0;
  const columns = table?.columns.slice(0, WIDE) ?? [];
  const right = numeric(columns, table?.rows ?? []);
  const nameOf = (i: number) => table?.columns[i]?.trim() || `column ${i + 1}`;
  const mark = (row: number, i: number, value: string) => {
    const has = notes.find((x) => x.row === row && x.column === nameOf(i));
    if (!has)
      keep([...notes, { id: crypto.randomUUID(), row, column: nameOf(i), value, text: "" }]);
    else if (has.text.trim() === "") keep(notes.filter((x) => x !== has));
    else document.getElementById(`note-${has.id}`)?.focus();
  };
  const spot = (x: Note) => `row ${x.row}, ${x.column}: ${x.value === "" ? "empty" : x.value}`;
  const shown = table?.sheet ?? sheet;
  const rows: NoteRow[] = notes.map((x) => ({
    id: x.id,
    label: spot(x),
    placed: true,
    text: x.text,
  }));
  return (
    <section className="file-tab" aria-label={file}>
      <div className="fl-bar">
        <p title={file}>
          <bdi>
            <Path path={file} />
          </bdi>
        </p>
        {names.length > 1 && (
          <select
            aria-label={partOf(file) === "sheet" ? "Sheet" : "Table"}
            value={shown}
            onChange={(e) => turn(e.target.value)}
          >
            {names.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        )}
        {partOf(file) === "table" && names.length > 0 && figure && (
          <button
            type="button"
            title="Draw the tables and how they belong together, on the Canvas"
            disabled={drawing}
            onClick={() => void draw()}
          >
            {drawing ? "Drawing…" : "Draw ERD"}
          </button>
        )}
        {p.views}
      </div>
      {why && table && (
        <p className="fl-why" role="alert">
          {why}
        </p>
      )}
      {!table ? (
        <p className="work-none fl-none" role="status">
          {why || "Loading…"}
        </p>
      ) : (
        <>
          <div className="dt-box" ref={box}>
            <table className="dt">
              <thead>
                <tr>
                  <th className="dt-n" scope="col">
                    <span className="sr-only">Row</span>
                  </th>
                  {columns.map((c, i) => (
                    // biome-ignore lint/suspicious/noArrayIndexKey: two columns may have one name
                    <th key={i} scope="col" className={right[i] ? "dt-r" : undefined}>
                      {c}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {table.rows.map((r, j) => {
                  const row = table.from + j + 1;
                  return (
                    <tr key={row}>
                      <th className="dt-n" scope="row">
                        {n(row)}
                      </th>
                      {columns.map((_, i) => {
                        const value = r[i] ?? "";
                        const at = notes.findIndex((x) => x.row === row && x.column === nameOf(i));
                        return (
                          // biome-ignore lint/suspicious/noArrayIndexKey: a cell's place is what it is
                          <td key={i} className={right[i] ? "dt-r" : undefined}>
                            <button
                              type="button"
                              title={value.length > 40 ? value : undefined}
                              aria-pressed={at >= 0}
                              onClick={() => mark(row, i, value)}
                            >
                              {at >= 0 && <b className="cv-pin">{at + 1}</b>}
                              {value === "" ? <i>empty</i> : value}
                            </button>
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          <div className="dt-foot">
            <span>
              {total === 0
                ? "No rows"
                : `Rows ${n(table.from + 1)} to ${n(table.from + table.rows.length)} of ${n(total)}`}
              {`, ${n(table.columns.length)} columns`}
              {table.columns.length > WIDE && `, the first ${WIDE} shown`}
            </span>
            {total > PAGE && (
              <>
                <label>
                  Go to row
                  <input
                    type="number"
                    min={1}
                    max={total}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") go(pageOf(Number(e.currentTarget.value), total));
                    }}
                  />
                </label>
                <button
                  type="button"
                  className="ib"
                  title="The rows before"
                  aria-label="The rows before"
                  disabled={from === 0}
                  onClick={() => go(from - PAGE)}
                >
                  <Icon name="chevron-left" />
                </button>
                <button
                  type="button"
                  className="ib"
                  title="The rows after"
                  aria-label="The rows after"
                  disabled={from + PAGE >= total}
                  onClick={() => go(from + PAGE)}
                >
                  <Icon name="chevron-right" />
                </button>
              </>
            )}
          </div>
          <AskNotes
            notes={rows}
            hint="Click a cell to ask about it."
            whole
            onText={(id, text) => keep(notes.map((x) => (x.id === id ? { ...x, text } : x)))}
            onDrop={(id) => keep(notes.filter((x) => x.id !== id))}
            onAdd={null}
            onAsk={(intent, ids) => {
              const marks = notes.filter((x) => ids.includes(x.id));
              keep(notes.filter((x) => !ids.includes(x.id)));
              p.onSend({
                text: askText(
                  intent,
                  names.length > 1
                    ? `the table ${file}, ${partOf(file)} "${shown}"`
                    : `the table ${file}`,
                  marks.map((x) => ({ where: spot(x), text: x.text })),
                  marks.length > 0 ? "Row 1 is the first one under the column names." : "",
                ),
                images: [],
              });
            }}
          />
        </>
      )}
    </section>
  );
}
