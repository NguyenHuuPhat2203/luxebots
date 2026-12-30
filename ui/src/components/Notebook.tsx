import { type ReactNode, useMemo, useState } from "react";
import type { ChannelMessage } from "../../../src/core/wire.ts";
import { askText } from "../ask_text.ts";
import { Path } from "../blocks/Frame.tsx";
import type { Draft } from "../composer.ts";
import { type Cell, type Output, readNotebook } from "../notebook.ts";
import { useFileText } from "../useFileText.ts";
import AskNotes from "./AskNotes.tsx";
import Chart from "./Chart.tsx";
import Markdown from "./Markdown.tsx";
import "../styles/data.css";

/** A cell the human marked, counted from 1. */
type Note = { id: string; cell: number; text: string };

/** What was marked in each notebook and not sent: kept for the tab picked again. */
const drafts = new Map<string, Note[]>();

/** A Jupyter notebook to read: its text, its code and what the last run left. Nothing runs here. A cell can be marked to ask
 *  about it. */
export default function Notebook(p: {
  chat: string;
  file: string;
  /** the switch to the file's text */
  views: ReactNode;
  subscribe: (fn: (m: ChannelMessage) => void) => () => void;
  onSend: (draft: Draft) => void;
}) {
  const { chat, file } = p;
  const key = `${chat}|${file}`;
  const { text, why } = useFileText(chat, file, p.subscribe);
  const cells = useMemo(() => (text === null ? null : readNotebook(text)), [text]);
  const [notes, setNotes] = useState(() => drafts.get(key) ?? []);
  const keep = (next: Note[]) => {
    drafts.set(key, next);
    setNotes(next);
  };
  const mark = (cell: number) => {
    const has = notes.find((x) => x.cell === cell);
    if (has) keep(notes.filter((x) => x !== has));
    else keep([...notes, { id: crypto.randomUUID(), cell, text: "" }]);
  };
  const where = (x: Note) => {
    const first = cells?.[x.cell - 1]?.source.trim().split("\n")[0] ?? "";
    return `cell ${x.cell}${first && `, which begins "${first.slice(0, 80)}"`}`;
  };
  return (
    <section className="file-tab" aria-label={file}>
      <div className="fl-bar">
        <p title={file}>
          <bdi>
            <Path path={file} />
          </bdi>
        </p>
        {p.views}
      </div>
      {cells === null ? (
        <p className="work-none fl-none" role="status">
          {why || (text === null ? "Loading…" : "This file is not a notebook luxebots can read.")}
        </p>
      ) : (
        <>
          <div className="nb">
            {cells.map((c, i) => (
              <CellView
                // biome-ignore lint/suspicious/noArrayIndexKey: a cell has no other name in older notebooks
                key={i}
                c={c}
                n={i + 1}
                at={notes.findIndex((x) => x.cell === i + 1)}
                onMark={() => mark(i + 1)}
              />
            ))}
            {cells.length === 0 && <p className="work-none">This notebook is empty.</p>}
          </div>
          <AskNotes
            notes={notes.map((x) => ({
              id: x.id,
              label: `Cell ${x.cell}`,
              placed: true,
              text: x.text,
            }))}
            hint="Press Ask beside a cell to ask about it."
            whole
            onText={(id, t) => keep(notes.map((x) => (x.id === id ? { ...x, text: t } : x)))}
            onDrop={(id) => keep(notes.filter((x) => x.id !== id))}
            onAdd={null}
            onAsk={(intent, ids) => {
              const marks = notes.filter((x) => ids.includes(x.id));
              keep(notes.filter((x) => !ids.includes(x.id)));
              p.onSend({
                text: askText(
                  intent,
                  `the notebook ${file}`,
                  marks.map((x) => ({ where: where(x), text: x.text })),
                  marks.length > 0 ? "Cells are counted from 1, text cells too." : "",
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

function CellView(p: { c: Cell; n: number; at: number; onMark: () => void }) {
  const { c, n, at } = p;
  return (
    <article className="nb-cell" aria-label={`Cell ${n}`} data-marked={at >= 0 || undefined}>
      <div className="nb-side">
        <span title={c.run === null ? undefined : `Run number ${c.run}`}>{n}</span>
        <button type="button" aria-pressed={at >= 0} onClick={p.onMark}>
          Ask
        </button>
      </div>
      <div className="nb-body">
        {c.kind === "markdown" ? <Markdown text={c.source} /> : <pre>{c.source}</pre>}
        {c.outputs.map((o, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: an output's place is what it is
          <OutputView key={i} o={o} n={n} />
        ))}
      </div>
    </article>
  );
}

function OutputView({ o, n }: { o: Output; n: number }) {
  if (o.t === "image") return <img src={o.src} alt={`What cell ${n} drew`} />;
  if (o.t === "chart")
    return (
      <div className="page-chart">
        <Chart title={`The chart of cell ${n}`} spec={o.spec} />
      </div>
    );
  return <pre className={o.failed ? "nb-out failed" : "nb-out"}>{o.v}</pre>;
}
