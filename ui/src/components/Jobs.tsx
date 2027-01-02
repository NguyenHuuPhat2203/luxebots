import { type ReactNode, useEffect, useState } from "react";
import { Glyph, lead } from "../blocks/Frame.tsx";
import { useClock } from "../blocks/clock.ts";
import { useRepoRoot } from "../blocks/openers.ts";
import {
  capRows,
  type JobRow,
  panelJobs,
  rowText,
  SHOW_DONE,
  stepText,
  summary,
} from "../job_rows.ts";
import JobView from "./JobView.tsx";

const MS_PER_SECOND = 1000;
const EXPIRY_MARGIN_MS = 50;

function nextExpiry(rows: readonly JobRow[], now: number): number {
  return Math.min(
    ...rows.flatMap((row: JobRow): number[] =>
      row.status !== "running" && row.ended !== undefined && row.ended + SHOW_DONE > now
        ? [row.ended + SHOW_DONE]
        : [],
    ),
  );
}

function useRerenderAt(seconds: number): void {
  const [, setRerenders] = useState(0);
  useEffect((): (() => void) | undefined => {
    if (!Number.isFinite(seconds)) return;
    const timer = setTimeout(
      (): void => setRerenders((count: number): number => count + 1),
      (seconds - Date.now() / MS_PER_SECOND) * MS_PER_SECOND + EXPIRY_MARGIN_MS,
    );
    return (): void => clearTimeout(timer);
  }, [seconds]);
}

type JobsProps = {
  rows: readonly JobRow[];
  onJump: (row: number) => void;
  onAgents?: () => void;
};

export default function Jobs({ rows, onJump, onAgents }: JobsProps): ReactNode {
  const now = Date.now() / MS_PER_SECOND;
  const shown = panelJobs(rows, now);
  useClock(shown.some((row: JobRow): boolean => row.status === "running"));
  useRerenderAt(nextExpiry(rows, now));
  if (!shown.length) return null;
  const { shown: listed, more } = capRows(shown);
  return (
    <section className="jobs" aria-label="Jobs">
      <header>
        <span className="jobs-title">Jobs</span>
        <span className="jobs-count">{summary(shown)}</span>
        {onAgents && (
          <button type="button" onClick={onAgents}>
            Agents
          </button>
        )}
      </header>
      <ul>
        {listed.map(
          (row: JobRow): ReactNode => (
            <JobLine key={row.key} row={row} now={now} onJump={onJump} />
          ),
        )}
      </ul>
      {more > 0 && <p className="jobs-more">… {more} more</p>}
    </section>
  );
}

type JobLineProps = { row: JobRow; now: number; onJump: (row: number) => void };

function JobLine({ row, now, onJump }: JobLineProps): ReactNode {
  const { head, time } = rowText(row, now);
  const isRunning = row.status === "running";
  const root = useRepoRoot();
  const step = isRunning ? stepText(row.tool, now, root) : "";
  const jump = (): void => {
    if (row.row !== undefined) onJump(row.row);
  };
  return (
    <li className={isRunning ? "run" : "over"}>
      <button
        type="button"
        disabled={row.row === undefined}
        title="Show it in the transcript"
        onClick={jump}
      >
        <Glyph state={row.status} />
        <span className="job-row-head">{head}</span>
        <time>{time}</time>
      </button>
      {step && (
        <div className="job-row-detail">
          {lead("'- ")}
          {step}
        </div>
      )}
      {isRunning && row.view && <JobView view={row.view} />}
    </li>
  );
}
