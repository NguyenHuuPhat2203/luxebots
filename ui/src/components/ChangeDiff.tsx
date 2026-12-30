import { type ComponentProps, type ReactNode, useState } from "react";
import { clipDiff, moreHead } from "../blocks.ts";
import { hasNoteBeyondFold } from "../change_view.ts";
import type { OpenDiff } from "../useChangeDiff.ts";
import NotedLines from "./NotedLines.tsx";

type ChangeDiffProps = { diff: OpenDiff } & Omit<
  ComponentProps<typeof NotedLines>,
  "file" | "rows"
>;

export default function ChangeDiff({ diff, ...notedLines }: ChangeDiffProps): ReactNode {
  const [isUnfolded, setUnfolded] = useState(false);
  const { body, rows, file, error } = diff;
  if (body === null) return <p className="work-none">{error}</p>;
  if (body.binary) return <p className="work-none">A binary file: there is no text to show.</p>;
  const endings = body.endings && <p className="work-none">{body.endings}</p>;
  if (rows.length === 0) return endings || <p className="work-none">No line of text changed.</p>;
  const fold = clipDiff(rows).shown.length;
  const showsAll = isUnfolded || hasNoteBeyondFold(fold, rows, notedLines.notes, file);
  const lines = showsAll ? rows : rows.slice(0, fold);
  return (
    <div className="diff">
      {endings}
      <NotedLines {...notedLines} file={file} rows={lines} />
      {lines.length < rows.length && (
        <button type="button" className="diff-more" onClick={(): void => setUnfolded(true)}>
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
