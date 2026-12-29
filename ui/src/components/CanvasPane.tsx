import { useEffect, useRef, useState } from "react";
import type { CanvasBody, ChannelMsg, Figure } from "../../../src/core/wire.ts";
import { call } from "../api.ts";
import { type Stack, stacks, touchesCanvas } from "../canvas.ts";
import { Loader } from "../changes.ts";
import type { Draft } from "../compose.ts";
import { ago } from "../shared.tsx";
import { useStoredText } from "../useStored.ts";
import { ChartPicture } from "./Chart.tsx";
import DiagramPicture from "./DiagramPicture.tsx";
import FigureView from "./FigureView.tsx";
import Icon from "./Icon.tsx";

/** What "Write a report" asks the task's agent. */
const REPORT =
  "Write a report of what we found in this task, with the figures on the Canvas that matter, as one Markdown file I can read and share. Write it, and your answer, in the language of my own messages above: a button typed this one.";

/** The Canvas pane: the figures the agents made, as tiles with the newest version of each; one that is picked fills the pane
 *  (`FigureView`: zoom, versions, compare, notes). `open`: the address of the figure picked, "" for the tiles. The list is
 *  asked again when a message may have changed it (`touchesCanvas`). `onSend` takes the notes to the agent of a chat. */
export default function CanvasPane(p: {
  chat: string;
  titles: Readonly<Record<string, string>>;
  subscribe: (fn: (m: ChannelMsg) => void) => () => void;
  open: string;
  onOpen: (url: string) => void;
  onSend: (draft: Draft, chat: string) => void;
}) {
  const [figures, setFigures] = useState<Figure[] | null>(null);
  const [why, setWhy] = useState("");
  const [span, setSpan] = useStoredText("canvas", "task");
  const loader = useRef<Loader<Figure[]> | null>(null);
  const { subscribe } = p;
  useEffect(() => {
    const l = new Loader<Figure[]>(
      async () => {
        const r = await call<CanvasBody>("/api/canvas");
        if (!r.ok) throw new Error(r.error);
        return r.body.figures;
      },
      (f) => {
        setWhy("");
        setFigures(f);
      },
      setWhy,
    );
    loader.current = l;
    l.poke();
    const off = subscribe((m) => {
      if (touchesCanvas(m)) l.poke();
    });
    return () => {
      off();
      l.stop();
    };
  }, [subscribe]);
  // a figure the app itself put there (an ERD) is opened before the list has it
  useEffect(() => {
    if (p.open !== "") loader.current?.poke();
  }, [p.open]);

  if (figures === null)
    return (
      <div className="canvas">
        <p className="work-none" role="status">
          {why || "Loading…"}
        </p>
      </div>
    );
  const everything = stacks(figures, null);
  const stack = everything.find((s) => s.versions.some((v) => v.url === p.open));
  if (stack) {
    const chat = stack.last.chat ?? p.chat;
    return (
      <FigureView
        key={stack.key}
        stack={stack}
        shown={p.open}
        others={everything.filter((s) => s !== stack)}
        titles={p.titles}
        onOpen={p.onOpen}
        onAll={() => p.onOpen("")}
        onRemoved={() => loader.current?.poke()}
        onSend={(d) => p.onSend(d, chat)}
      />
    );
  }
  const all = span === "all";
  const list = all ? everything : stacks(figures, p.chat);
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
            onClick={() => p.onSend({ text: REPORT, images: [] }, p.chat)}
          >
            Write a report
          </button>
        )}
      </div>
      {list.length === 0 ? (
        <p className="cv-none">
          <Icon name="image" />
          <b>No figures yet</b>
          Ask for a chart, a diagram or a mockup, and the agent puts it here for you to zoom into,
          compare and write notes on.
        </p>
      ) : (
        <ul className="cv-tiles">
          {list.map((s) => (
            <Tile
              key={s.key}
              s={s}
              of={all ? (p.titles[s.last.chat ?? ""] ?? "") : ""}
              onOpen={p.onOpen}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

/** One figure in the list: its newest version small, its title, how many versions and how old; `of`: the task it is of. */
function Tile({ s, of, onOpen }: { s: Stack; of: string; onOpen: (url: string) => void }) {
  const { last, versions } = s;
  return (
    <li>
      <button type="button" title={last.file ?? last.title} onClick={() => onOpen(last.url)}>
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
          {[versions.length > 1 && `${versions.length} versions`, ago(last.at), of]
            .filter(Boolean)
            .join(" · ")}
        </small>
      </button>
    </li>
  );
}
