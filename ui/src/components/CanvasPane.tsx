import { type ReactNode, useEffect, useMemo, useState } from "react";
import type { FigureVersion } from "../../../src/core/wire.ts";
import { type Stack, stacks } from "../canvas_view.ts";
import type { Draft } from "../composer.ts";
import { timeAgo } from "../shared.tsx";
import type { Figures } from "../useFigures.ts";
import { useStoredText } from "../useStored.ts";
import { ChartPicture } from "./Chart.tsx";
import DiagramPicture from "./DiagramPicture.tsx";
import FigureView from "./FigureView.tsx";
import Icon, { type IconName } from "./Icon.tsx";

const REPORT_REQUEST =
  "Write a report of what we found in this task, with the figures on the Canvas that matter, as one Markdown file I can read and share. Write it, and your answer, in the language of my own messages above: a button typed this one.";

const FIGURE_SCOPES = ["task", "all"] as const;
const SCOPE_LOOKS: Record<(typeof FIGURE_SCOPES)[number], { label: string; icon: IconName }> = {
  task: { label: "This task", icon: "file" },
  all: { label: "All tasks", icon: "files" },
};

type CanvasPaneProps = {
  chat: string;
  titles: Readonly<Record<string, string>>;
  list: Figures;
  open: string;
  onOpen: (url: string, title: string) => void;
  onSend: (draft: Draft) => void;
};

export default function CanvasPane({
  chat,
  titles,
  list,
  open,
  onOpen,
  onSend,
}: CanvasPaneProps): ReactNode {
  const { figures, why } = list;
  const [figureScope, setFigureScope] = useStoredText("canvas", "task");
  const showsAllTasks = figureScope === "all";
  const figureStacks = useMemo(
    () => stacks(figures ?? [], showsAllTasks ? null : chat),
    [figures, showsAllTasks, chat],
  );
  if (figures === null)
    return (
      <div className="canvas">
        <p className="work-none" role="status">
          {why || "Loading…"}
        </p>
      </div>
    );
  return (
    <div className="canvas">
      <div className="canvas-bar">
        <fieldset className="segmented" aria-label="Whose figures">
          {FIGURE_SCOPES.map((scope) => (
            <label key={scope}>
              <input
                type="radio"
                name="canvas-span"
                checked={showsAllTasks === (scope === "all")}
                onChange={(): void => setFigureScope(scope)}
              />
              <Icon name={SCOPE_LOOKS[scope].icon} />
              {SCOPE_LOOKS[scope].label}
            </label>
          ))}
        </fieldset>
        {why && <small role="alert">{why}</small>}
        {!showsAllTasks && figureStacks.length > 0 && (
          <button
            type="button"
            className="canvas-report"
            title="The agent writes what this task found, with its figures, as one file"
            onClick={(): void => onSend({ text: REPORT_REQUEST, images: [] })}
          >
            Write a report
          </button>
        )}
      </div>
      {figureStacks.length === 0 ? (
        <p className="canvas-none">
          <Icon name="image" />
          <b>No figures yet</b>
          Ask for a chart, a diagram or a mockup, and the agent puts it here for you to look at
          closely, change and write notes on.
        </p>
      ) : (
        <ul className="canvas-tiles">
          {figureStacks.map((stack) => (
            <Tile
              key={stack.key}
              stack={stack}
              taskTitle={showsAllTasks ? (titles[stack.last.chat ?? ""] ?? "") : ""}
              isOpen={stack.versions.some((version) => version.url === open)}
              onOpen={onOpen}
            />
          ))}
        </ul>
      )}
    </div>
  );
}

function TilePreview({ figure }: { figure: FigureVersion }): ReactNode {
  switch (figure.kind) {
    case "image":
      return <img src={figure.url} alt="" loading="lazy" />;
    case "chart":
      return <ChartPicture url={figure.url} />;
    case "diagram":
      return <DiagramPicture url={figure.url} />;
    default:
      return (
        <i className="canvas-kind">
          <Icon name={figure.kind === "pdf" ? "file" : "globe"} />
        </i>
      );
  }
}

type TileProps = {
  stack: Stack;
  taskTitle: string;
  isOpen: boolean;
  onOpen: (url: string, title: string) => void;
};

function Tile({ stack, taskTitle, isOpen, onOpen }: TileProps): ReactNode {
  const { last, versions } = stack;
  return (
    <li>
      <button
        type="button"
        title={last.file ?? last.title}
        aria-pressed={isOpen}
        onClick={(): void => onOpen(last.url, last.title)}
      >
        <TilePreview figure={last} />
        <b>{last.title}</b>
        <small>
          {[versions.length > 1 && `${versions.length} versions`, timeAgo(last.at), taskTitle]
            .filter(Boolean)
            .join(" · ")}
        </small>
      </button>
    </li>
  );
}

type FigureTabProps = {
  chat: string;
  titles: Readonly<Record<string, string>>;
  list: Figures;
  open: string;
  onOpen: (url: string, title: string) => void;
  onSend: (draft: Draft, chat: string) => void;
};

export function FigureTab({ chat, titles, list, open, onOpen, onSend }: FigureTabProps): ReactNode {
  const { figures, why, reload } = list;
  const isKnown = figures?.some((figure) => figure.url === open) ?? false;
  useEffect(() => {
    if (!isKnown) reload();
  }, [isKnown, reload]);
  const everything = useMemo(() => stacks(figures ?? [], null), [figures]);
  const found = everything.find((candidate) =>
    candidate.versions.some((version) => version.url === open),
  );
  const [lastShown, setLastShown] = useState<{ stack: Stack; url: string } | null>(null);
  if (found && (lastShown?.stack !== found || lastShown.url !== open))
    setLastShown({ stack: found, url: open });
  const shownStack = found ? { stack: found, url: open } : lastShown;
  if (shownStack === null || figures === null)
    return (
      <div className="canvas">
        <p className="work-none" role="status">
          {why || (figures === null ? "Loading…" : "This figure is not on the Canvas any more.")}
        </p>
      </div>
    );
  const { stack, url: shownUrl } = shownStack;
  return (
    <FigureView
      key={stack.key}
      stack={stack}
      shown={shownUrl}
      canvas={{
        others: everything.filter((other) => other.key !== stack.key),
        titles,
        onOpen: (next: string): void => onOpen(next, stack.last.title),
        onChanged: reload,
      }}
      onSend={(draft: Draft): void => onSend(draft, stack.last.chat ?? chat)}
    />
  );
}
