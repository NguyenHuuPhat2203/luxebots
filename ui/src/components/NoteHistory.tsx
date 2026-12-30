import { type ReactNode, useMemo } from "react";
import type { NoteVersion } from "../../../src/core/wire.ts";
import { type DiffLine, lineDiff } from "../memory_note.ts";
import { placed } from "../rendering.ts";
import { timeAgo, useResource } from "../shared.tsx";
import { noteUrl } from "../useNoteEditor.ts";

type VersionDiff = { version: NoteVersion; lines: DiffLine[]; added: number };
type NoteHistoryProps = { name: string; onRestore: (version: NoteVersion) => void };

function diffOf(version: NoteVersion): VersionDiff {
  const lines = lineDiff(version.before, version.after);
  const added = lines.filter((line: DiffLine): boolean => line.sign === "+").length;
  return { version, lines, added };
}

export default function NoteHistory({ name, onRestore }: NoteHistoryProps): ReactNode {
  const history = useResource<NoteVersion[]>(`${noteUrl(name)}/history`);
  const diffs = useMemo((): VersionDiff[] => history.data?.map(diffOf) ?? [], [history.data]);
  return (
    <ul className="memory-history">
      {history.loading && <li className="none">Loading…</li>}
      {history.data?.length === 0 && <li className="none">No versions yet.</li>}
      {diffs.map(
        (diff: VersionDiff): ReactNode => (
          <HistoryEntry key={diff.version.n} diff={diff} onRestore={onRestore} />
        ),
      )}
    </ul>
  );
}

type HistoryEntryProps = { diff: VersionDiff; onRestore: (version: NoteVersion) => void };

function HistoryEntry({ diff, onRestore }: HistoryEntryProps): ReactNode {
  const { version, lines, added } = diff;
  return (
    <li>
      <small title={new Date(version.at * 1000).toLocaleString()}>
        {timeAgo(version.at)} · {version.by}
        {version.before === null && " · created"}
        {version.after === null && " · deleted"}
      </small>
      <small className="chip">
        +{added} −{lines.length - added}
      </small>
      <button type="button" onClick={(): void => onRestore(version)}>
        Restore before this
      </button>
      <pre>
        {placed(lines).map(
          ({ place, item }): ReactNode => (
            <span key={place} className={item.sign === "+" ? "add" : "removed"}>
              {item.sign} {item.text}
              {"\n"}
            </span>
          ),
        )}
      </pre>
    </li>
  );
}
