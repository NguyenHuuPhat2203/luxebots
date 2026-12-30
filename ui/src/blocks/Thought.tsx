import { memo, type ReactNode, useState } from "react";
import { formatDuration, sameThought, type Thought } from "../blocks.ts";
import { useExpand } from "./expansion.tsx";

const SHORTEST_SHOWN_MS = 1000;

function ThoughtView({ t: thought }: { t: Thought }): ReactNode {
  const expandedByAll = useExpand(thought.key).open;
  const [openedHere, setOpenedHere] = useState(false);
  const row = thought.row.id;
  if (thought.redacted)
    return (
      <div className="thought" data-row={row}>
        <span className="thought-head">Thought (hidden by the provider)</span>
      </div>
    );
  if (thought.live)
    return (
      <div className="thought live" data-row={row}>
        <div className="thought-text">
          {thought.text}
          <span className="cursor" aria-hidden />
        </div>
      </div>
    );
  if (!thought.text.trim()) return null;
  const open = expandedByAll || openedHere;
  return (
    <div className="thought" data-row={row}>
      <button
        type="button"
        className="thought-head"
        aria-expanded={open}
        onClick={() => setOpenedHere(!openedHere)}
      >
        {thought.ms === null
          ? "Thought"
          : `Thought for ${formatDuration(Math.max(SHORTEST_SHOWN_MS, thought.ms))}`}{" "}
        <span className="thought-arrow" aria-hidden>
          ›
        </span>
      </button>
      {open && <div className="thought-text">{thought.text}</div>}
    </div>
  );
}
export default memo(ThoughtView, (previous: { t: Thought }, next: { t: Thought }): boolean =>
  sameThought(previous.t, next.t),
);
