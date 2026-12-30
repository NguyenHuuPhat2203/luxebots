import { memo, useState } from "react";
import { blockLooksSame, sameReads, sameThought, stepsText, type FoldedCalls } from "../blocks.ts";
import Icon from "../components/Icon.tsx";
import BlockView from "./BlockView";
import { useExpandApi } from "./Frame";
import { ReadGroupView } from "./ReadBlock";
import ThoughtView from "./Thought";

const keysOf = (s: FoldedCalls) =>
  s.of.flatMap((e) => (e.type === "reads" ? e.blocks.map((b) => b.key) : [e.key]));

/** What an agent did between two things it said: one line (`Read 6 files, ran 2 commands`) that opens into its blocks, by a
 *  click or when something in it was opened from outside (Ctrl+O, a search hit). While it goes on (`live`) the step it is
 *  at shows under the line. */
function StepsView({ s, live }: { s: FoldedCalls; live: boolean }) {
  const [mine, setMine] = useState<boolean | null>(null); // what the human chose, over what it does by itself
  const { isOpen } = useExpandApi();
  const open = mine ?? keysOf(s).some(isOpen);
  const shown = open ? s.of : live ? s.of.slice(-1) : [];
  return (
    <div className="steps-line" data-row={s.row}>
      <button type="button" aria-expanded={open} onClick={() => setMine(!open)}>
        {stepsText(s)}
        <Icon name="chevron-right" />
      </button>
      {shown.length > 0 && (
        <div className="steps-of">
          {shown.map((e) =>
            e.type === "block" ? (
              <BlockView key={e.key} b={e} />
            ) : e.type === "reads" ? (
              <div key={e.key} className="blk-wrap" data-row={e.blocks[0].row.id}>
                <ReadGroupView blocks={e.blocks} />
              </div>
            ) : (
              <ThoughtView key={e.key} t={e} />
            ),
          )}
        </div>
      )}
    </div>
  );
}

/** The same steps as last time (`folded` makes new ones on every update). */
const sameSteps = (a: FoldedCalls, b: FoldedCalls) =>
  a.of.length === b.of.length &&
  a.of.every((x, i) => {
    const y = b.of[i];
    if (x.type === "block") return y.type === "block" && x.key === y.key && blockLooksSame(x, y);
    if (x.type === "reads") return y.type === "reads" && x.key === y.key && sameReads(x, y);
    return y.type === "thought" && sameThought(x, y);
  });
export default memo(StepsView, (a, b) => a.live === b.live && sameSteps(a.s, b.s));
