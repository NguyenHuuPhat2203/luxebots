import { type ReactNode, useEffect, useRef, useState } from "react";
import type {
  ChannelMessage,
  ColumnSummary,
  ErdBody,
  SummaryBody,
  TableBody,
} from "../../../src/core/wire.ts";
import { request } from "../api.ts";
import { askText } from "../ask_text.ts";
import { Path, useOpenFigure } from "../blocks/Frame.tsx";
import { Loader, touches } from "../change_view.ts";
import type { Draft } from "../composer.ts";
import { numeric, PAGE, pageOf, WIDE } from "../table_page.ts";
import { useStoredText } from "../useStored.ts";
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

/** What a column holds, over the whole table. What deserves a look is marked: empty cells, and what is no number among numbers. */
function Holds({ c, rows }: { c: ColumnSummary; rows: number }) {
  const { kind } = c;
  const share = (c.empty / Math.max(rows, 1)) * 100;
  return (
    <dl>
      <div>
        <dt>{KINDS[kind]}</dt>
      </div>
      <div className={c.empty > 0 ? "look" : undefined}>
        <dt>Empty</dt>
        <dd>
          {c.empty === 0 ? "0" : `${n(c.empty)} (${share < 0.1 ? "<0.1" : share.toFixed(1)}%)`}
        </dd>
      </div>
      {c.odd > 0 && (
        <div className="look">
          <dt>{kind === "date" ? "Not a date" : "Not a number"}</dt>
          <dd>{n(c.odd)}</dd>
        </div>
      )}
      {kind !== "empty" && (
        <div>
          <dt>Different</dt>
          <dd>
            {c.more && "over "}
            {n(c.distinct)}
          </dd>
        </div>
      )}
      {(kind === "number" || kind === "date") && (
        <>
          <div>
            <dt>Lowest</dt>
            <dd title={c.low}>{c.low}</dd>
          </div>
          <div>
            <dt>Highest</dt>
            <dd title={c.high}>{c.high}</dd>
          </div>
        </>
      )}
      {c.top && (
        <div>
          <dt>Most common</dt>
          <dd title={c.top}>{c.top}</dd>
        </div>
      )}
    </dl>
  );
}
const KINDS: Record<ColumnSummary["kind"], string> = {
  number: "Number",
  date: "Date",
  text: "Text",
  empty: "Nothing in it",
};

/** What a file that holds several tables calls one of them. */
const partOf = (file: string) => (/\.xls[xm]$/i.test(file) ? "sheet" : "table");

/** A CSV, TSV or Parquet file, a sheet of an Excel workbook or a table of a SQLite file, as a table, a page of rows at a time. A click marks a cell to ask about. The page is read again when the
 *  chat's agent writes. */
export default function DataTable(p: {
  chat: string;
  file: string;
  /** the switch to the file's text; null: it has none */
  views: ReactNode;
  subscribe: (fn: (m: ChannelMessage) => void) => () => void;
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
        const r = await request<TableBody>(`/api/code/table?${q}`);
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
  const [summed, setSummed] = useStoredText("column-summary", "on");
  const [summary, setSummary] = useState<SummaryBody | { why: string } | null>(null);
  useEffect(() => {
    if (summed !== "on") return;
    const left = new AbortController(); // the server stops counting for a table nobody looks at
    setSummary(null);
    const l = new Loader<SummaryBody | { why: string }>(
      async () => {
        const q = new URLSearchParams({ chat, file, sheet });
        const r = await request<SummaryBody | { why: string }>(`/api/code/summary?${q}`, {
          signal: left.signal,
        });
        return r.ok ? r.body : { why: r.error };
      },
      (now) => !left.signal.aborted && setSummary(now),
      (why) => setSummary({ why }),
    );
    l.poke();
    const off = subscribe((m) => {
      if (touches(m, chat)) l.poke();
    });
    return () => {
      off();
      l.stop();
      left.abort();
    };
  }, [chat, file, sheet, subscribe, summed]);
  const figure = useOpenFigure();
  const [drawing, setDrawing] = useState(false);
  const draw = async () => {
    setDrawing(true);
    const r = await request<ErdBody>(`/api/code/erd?${new URLSearchParams({ chat, file })}`, {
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
        <button
          type="button"
          aria-pressed={summed === "on"}
          title="What each column holds, counted over all rows by the app itself"
          onClick={() => setSummed(summed === "on" ? "off" : "on")}
        >
          Column summary
        </button>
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
              {summed === "on" && (
                <tbody className="dt-sum">
                  <tr>
                    <th className="dt-n" scope="row">
                      <span className="sr-only">Summary</span>
                    </th>
                    {summary && "columns" in summary ? (
                      columns.map((_, i) => (
                        // biome-ignore lint/suspicious/noArrayIndexKey: a column's place is what it is
                        <td key={i}>
                          {summary.columns[i] && (
                            <Holds c={summary.columns[i]} rows={summary.rows} />
                          )}
                        </td>
                      ))
                    ) : (
                      <td colSpan={Math.max(columns.length, 1)}>
                        <p role="status">
                          {summary ? `No summary: ${summary.why}` : "Counting every row…"}
                        </p>
                      </td>
                    )}
                  </tr>
                </tbody>
              )}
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
