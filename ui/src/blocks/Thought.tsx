import { memo, useState } from "react";
import type { Thought } from "../blocks.ts";
import { formatDuration, sameThought } from "../blocks.ts";
import { useExpand } from "./Frame";

/** The model's thinking. Live: its text in grey italics, as it comes. Done: one folded line, `Thought for 12s ›`, that a
 *  click (or Ctrl+O) opens into the text. One the provider hid says so and has nothing to open. */
function ThoughtView({ t }: { t: Thought }) {
  const all = useExpand(t.key).open;
  const [mine, setMine] = useState(false);
  const row = t.row.id;
  if (t.redacted)
    return (
      <div className="thought" data-row={row}>
        <span className="th-head">Thought (hidden by the provider)</span>
      </div>
    );
  if (t.live)
    return (
      <div className="thought live" data-row={row}>
        <div className="th-text">
          {t.text}
          <span className="cursor" aria-hidden />
        </div>
      </div>
    );
  if (!t.text.trim()) return null;
  const open = all || mine;
  return (
    <div className="thought" data-row={row}>
      <button type="button" className="th-head" aria-expanded={open} onClick={() => setMine(!mine)}>
        {t.ms === null ? "Thought" : `Thought for ${formatDuration(Math.max(1000, t.ms))}`}{" "}
        <span className="th-arrow" aria-hidden>
          ›
        </span>
      </button>
      {open && <div className="th-text">{t.text}</div>}
    </div>
  );
}
export default memo(ThoughtView, (a, b) => sameThought(a.t, b.t));
