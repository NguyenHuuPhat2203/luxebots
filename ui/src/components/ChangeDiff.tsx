import { type ComponentProps, useState } from "react";
import type { ChangeDiffBody } from "../../../src/core/wire.ts";
import { clipDiff, moreHead } from "../blocks.ts";
import type { Row } from "../change_view.ts";
import NotedLines, { notedPast } from "./NotedLines.tsx";

const DIFF = 40; // diff lines before the fold, in at most 8 hunks, as in the transcript

/** What the diff of the open file is: its body and its lines, or why there is none. */
export type OpenDiff = { file: string; body: ChangeDiffBody | null; rows: Row[]; why: string };

/** One file's diff, whose lines take notes (`NotedLines`). */
export default function ChangeDiff(
  p: { shown: OpenDiff } & Omit<ComponentProps<typeof NotedLines>, "file" | "rows">,
) {
  const [more, setMore] = useState(false);
  const { shown, ...on } = p;
  const { body, rows, file, why } = shown;
  if (body === null) return <p className="work-none">{why}</p>;
  if (body.binary) return <p className="work-none">A binary file: there is no text to show.</p>;
  const endings = body.endings && <p className="work-none">{body.endings}</p>;
  if (rows.length === 0) return endings || <p className="work-none">No line of text changed.</p>;
  const fold = clipDiff(rows, DIFF).shown.length;
  const lines = more || notedPast(fold, rows, p.notes, file) ? rows : rows.slice(0, fold);
  return (
    <div className="cdiff">
      {endings}
      <NotedLines {...on} file={file} rows={lines} />
      {lines.length < rows.length && (
        <button type="button" className="cmore" onClick={() => setMore(true)}>
          {moreHead(rows.length - lines.length)}
        </button>
      )}
      {body.truncated && (
        <p className="work-none">
          The diff is cut here: the file has more lines than the pane shows.
        </p>
      )}
    </div>
  );
}
