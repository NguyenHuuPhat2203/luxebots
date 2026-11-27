import { type ReactNode, useEffect, useState } from "react";
import { Glyph, useClock, useRepoRoot } from "../blocks/Frame";
import JobView from "./JobView";
import { cap, type JobRow, jobs, rowText, SHOW_DONE, stepText, summary } from "../jobrows";

/** The jobs of the open chat, as the lines of a terminal (see `jobrows.ts` for what each says): above the composer, or in
 *  the Work pane:
 *  `[~] [agent] review: Review the export - 14 tools    0:41` with its step under it, a check with its meter, and the
 *  ones that ended a minute ago as `[+] review done    1m26s`. Hidden when there is nothing to show. A row jumps to its
 *  card in the transcript (`onJump`); `Agents` (`onAgents`, absent where the table of agents is already beside it)
 *  opens that table. `rows` are all the chat's jobs: the panel picks what it shows, and drops a finished one when its
 *  minute is over. */
export default function Jobs(p: {
  rows: readonly JobRow[];
  onJump: (row: number) => void;
  onAgents?: () => void;
  empty?: ReactNode; // what stands in its place while there is nothing to show (the default: nothing)
}) {
  const now = Date.now() / 1000;
  const shown = jobs(p.rows, now);
  // the one clock of the blocks moves the spinners and the times while a job runs
  useClock(shown.some((r) => r.status === "running"));
  // a finished job leaves at the end of its minute: wake up then, with no timer in the meantime
  const [, wake] = useState(0);
  const leaves = Math.min(
    ...p.rows.flatMap((r) =>
      r.status !== "running" && r.ended !== undefined && r.ended + SHOW_DONE > now
        ? [r.ended + SHOW_DONE]
        : [],
    ),
  );
  useEffect(() => {
    if (!Number.isFinite(leaves)) return;
    const t = setTimeout(() => wake((n) => n + 1), (leaves - Date.now() / 1000) * 1000 + 50);
    return () => clearTimeout(t);
  }, [leaves]);
  if (!shown.length) return p.empty ?? null;
  const { shown: rows, more } = cap(shown);
  return (
    <section className="jobs" aria-label="Jobs">
      <header>
        <span className="jobs-title">Jobs</span>
        <span className="jobs-count">{summary(shown)}</span>
        {p.onAgents && (
          <button type="button" onClick={p.onAgents}>
            Agents
          </button>
        )}
      </header>
      <ul>
        {rows.map((r) => (
          <Row key={r.key} r={r} now={now} onJump={p.onJump} />
        ))}
      </ul>
      {more > 0 && <p className="jobs-more">… {more} more</p>}
    </section>
  );
}

function Row(p: { r: JobRow; now: number; onJump: (row: number) => void }) {
  const { r, now } = p;
  const { head, time } = rowText(r, now);
  const running = r.status === "running";
  const root = useRepoRoot();
  const step = running ? stepText(r.tool, now, root) : "";
  return (
    <li className={running ? "run" : "over"}>
      <button
        type="button"
        disabled={r.row === undefined}
        title="Show it in the transcript"
        onClick={() => r.row !== undefined && p.onJump(r.row)}
      >
        <Glyph state={r.status} />
        <span className="jr-head">{head}</span>
        <time>{time}</time>
      </button>
      {step && <div className="jr-sub">'- {step}</div>}
      {running && r.view && <JobView view={r.view} />}
    </li>
  );
}
