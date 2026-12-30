import { useEffect, useRef } from "react";
import { type Stack, stacks } from "../canvas_view.ts";
import type { Draft } from "../composer.ts";
import { timeAgo } from "../shared.tsx";
import type { Figures } from "../useFigures.ts";
import { useStoredText } from "../useStored.ts";
import { ChartPicture } from "./Chart.tsx";
import DiagramPicture from "./DiagramPicture.tsx";
import FigureView from "./FigureView.tsx";
import Icon from "./Icon.tsx";

/** What "Write a report" asks the task's agent. */
const REPORT =
  "Write a report of what we found in this task, with the figures on the Canvas that matter, as one Markdown file I can read and share. Write it, and your answer, in the language of my own messages above: a button typed this one.";

/** The Canvas pane: the figures the agents made, as tiles with the newest version of each. One that is picked opens in the
 *  middle column (`FigureTab`), where there is room for it. `open`: the address of the one open there, "" for none. */
export default function CanvasPane(p: {
  chat: string;
  titles: Readonly<Record<string, string>>;
  list: Figures;
  open: string;
  onOpen: (url: string, title: string) => void;
  onSend: (draft: Draft) => void;
}) {
  const { figures, why } = p.list;
  const [span, setSpan] = useStoredText("canvas", "task");
  if (figures === null)
    return (
      <div className="canvas">
        <p className="work-none" role="status">
          {why || "Loading…"}
        </p>
      </div>
    );
  const all = span === "all";
  const list = stacks(figures, all ? null : p.chat);
  return (
    <div className="canvas">
      <div className="cv-bar">
        <fieldset className="seg" aria-label="Whose figures">
          {(["task", "all"] as const).map((s) => (
            <label key={s}>
              <input
                type="radio"
                name="canvas-span"
                checked={all === (s === "all")}
                onChange={() => setSpan(s)}
              />
              {s === "all" ? "All tasks" : "This task"}
            </label>
          ))}
        </fieldset>
        {why && <small role="alert">{why}</small>}
        {!all && list.length > 0 && (
          <button
            type="button"
            className="cv-report"
            title="The agent writes what this task found, with its figures, as one file"
            onClick={() => p.onSend({ text: REPORT, images: [] })}
          >
            Write a report
          </button>
        )}
      </div>
      {list.length === 0 ? (
        <p className="cv-none">
          <Icon name="image" />
          <b>No figures yet</b>
          Ask for a chart, a diagram or a mockup, and the agent puts it here for you to look at
          closely, change and write notes on.
        </p>
      ) : (
        <ul className="cv-tiles">
          {list.map((s) => (
            <Tile
              key={s.key}
              s={s}
              of={all ? (p.titles[s.last.chat ?? ""] ?? "") : ""}
              open={s.versions.some((v) => v.url === p.open)}
              onOpen={p.onOpen}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

/** One figure in the list: its newest version small, its title, how many versions and how old; `of`: the task it is of. */
function Tile(p: {
  s: Stack;
  of: string;
  open: boolean;
  onOpen: (url: string, title: string) => void;
}) {
  const { s, of } = p;
  const { last, versions } = s;
  return (
    <li>
      <button
        type="button"
        title={last.file ?? last.title}
        aria-pressed={p.open}
        onClick={() => p.onOpen(last.url, last.title)}
      >
        {last.kind === "image" ? (
          <img src={last.url} alt="" loading="lazy" />
        ) : last.kind === "chart" ? (
          <ChartPicture url={last.url} />
        ) : last.kind === "diagram" ? (
          <DiagramPicture url={last.url} />
        ) : (
          <i className="cv-kind">
            <Icon name={last.kind === "pdf" ? "file" : "globe"} />
          </i>
        )}
        <b>{last.title}</b>
        <small>
          {[versions.length > 1 && `${versions.length} versions`, timeAgo(last.at), of]
            .filter(Boolean)
            .join(" · ")}
        </small>
      </button>
    </li>
  );
}

/** A figure in the middle column: the stack that holds the address `open`. */
export function FigureTab(p: {
  chat: string;
  titles: Readonly<Record<string, string>>;
  list: Figures;
  open: string;
  onOpen: (url: string, title: string) => void;
  onSend: (draft: Draft, chat: string) => void;
}) {
  const { figures, why, reload } = p.list;
  const known = figures?.some((f) => f.url === p.open) ?? false;
  // one that was just put there (an ERD, a version saved by hand) is opened before the list has it
  useEffect(() => {
    if (!known) reload();
  }, [known, reload]);
  const everything = stacks(figures ?? [], null);
  const found = everything.find((s) => s.versions.some((v) => v.url === p.open));
  const last = useRef<{ stack: Stack; shown: string } | null>(null);
  if (found) last.current = { stack: found, shown: p.open };
  const now = last.current;
  if (now === null || figures === null)
    return (
      <div className="canvas">
        <p className="work-none" role="status">
          {why || (figures === null ? "Loading…" : "This figure is not on the Canvas any more.")}
        </p>
      </div>
    );
  return (
    <FigureView
      key={now.stack.key}
      stack={now.stack}
      shown={now.shown}
      others={everything.filter((s) => s.key !== now.stack.key)}
      titles={p.titles}
      canvas
      onOpen={(url) => p.onOpen(url, now.stack.last.title)}
      onChanged={reload}
      onSend={(d) => p.onSend(d, now.stack.last.chat ?? p.chat)}
    />
  );
}
