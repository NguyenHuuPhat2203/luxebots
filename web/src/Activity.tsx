import { memo, useEffect, useState } from "react";
import { fmtSecs, type Group, groupSummary, stepLabel, workedLabel } from "./feed";
import Icon from "./Icon";
import Transcript from "./Transcript";
import { useNow } from "./useNow";

/** A group of steps as one row. Done: `Worked for 48s ›` with up to three chips (files edited, commands run) and `+N`.
 *  `live` (the last group of a running turn): a spinner, the step in progress and how long the group has run. Either opens
 *  into its steps. `reveal` is a search hit's row id inside this group: it opens the group. */
function Activity(p: { group: Group; live: boolean; reveal?: number }) {
  const { rows } = p.group;
  const [open, setOpen] = useState(false);
  const [t0] = useState(Date.now);
  const now = useNow(p.live);
  const { reveal } = p;
  useEffect(() => {
    if (reveal !== undefined) setOpen(true);
  }, [reveal]);
  const s = groupSummary(rows);
  const cur = rows[rows.length - 1];
  const step =
    cur.kind === "delta"
      ? `Preparing ${cur.tool}`
      : cur.kind === "tool_use"
        ? stepLabel(cur.tool, cur.text)
        : "Thinking";
  const from = rows[0].at ? rows[0].at * 1000 : t0;
  return (
    <div className={p.live ? "act live" : "act"} data-row={rows[0].id}>
      <button
        type="button"
        className="act-head"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
      >
        {p.live && (
          <span className="spin">
            <Icon name="loader-circle" />
          </span>
        )}
        <span className="act-label">
          {p.live ? `${step} · ${fmtSecs(Math.max(0, now - from))}` : workedLabel(s)}
        </span>
        <Icon name="chevron-right" />
        {!p.live &&
          s.chips.map((c) => (
            <span key={c.title} className="act-chip" title={c.title}>
              <Icon name={c.icon} />
              {c.label}
            </span>
          ))}
        {!p.live && s.more > 0 && <span className="act-more">+{s.more}</span>}
      </button>
      {open && (
        <div className="act-steps">
          {rows.map((m, i) => (
            <Transcript key={m.id ?? `s${i}`} m={m} />
          ))}
        </div>
      )}
    </div>
  );
}
export default memo(Activity);
