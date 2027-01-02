import type { ReactNode } from "react";
import type { FactRow, MemoryBody } from "../../../src/core/wire.ts";
import { about } from "../memory_note.ts";
import { timeAgo } from "../shared.tsx";
import type { OpenNote } from "../useNoteEditor.ts";

type MemoryFile = MemoryBody["files"][number];
type FactActions = { onForget: (id: number) => void; onDrop: (id: number) => void };
type MemoryListProps = FactActions & {
  facts: readonly FactRow[];
  files: readonly MemoryFile[];
  onOpen: (note: OpenNote) => void;
};

export default function MemoryList({
  facts,
  files,
  onForget,
  onDrop,
  onOpen,
}: MemoryListProps): ReactNode {
  return (
    <ul className="popover-list">
      {facts.length > 0 && <li className="none">Facts</li>}
      {facts.map(
        (fact: FactRow): ReactNode => (
          <FactEntry key={`fact-${fact.id}`} fact={fact} onForget={onForget} onDrop={onDrop} />
        ),
      )}
      {facts.length > 0 && <li className="none">Files</li>}
      {files.length === 0 && (
        <li className="none">
          Nothing yet. Agents note here what they learn about the project and about you; you can
          correct or delete anything.
        </li>
      )}
      {files.map(
        (file: MemoryFile): ReactNode => (
          <li key={file.name}>
            <button
              type="button"
              onClick={(): void => onOpen({ name: file.name, text: file.text, base: file.hash })}
            >
              <span>{file.name}</span>
              <small>{about(file.text)}</small>
              <time>{timeAgo(file.updated)}</time>
            </button>
          </li>
        ),
      )}
    </ul>
  );
}

function FactEntry({ fact, onForget, onDrop }: FactActions & { fact: FactRow }): ReactNode {
  return (
    <li className="fact">
      <span>
        #{fact.id} {fact.text}
      </span>
      <small>
        {fact.about.join(", ")} · {fact.by} · {fact.source}
      </small>
      {fact.stale.length > 0 && (
        <small className="chip" title={fact.stale.join("\n")}>
          changed since
        </small>
      )}
      {fact.waiting && <small className="chip">waiting</small>}
      {fact.briefed > 0 && (
        <small
          className="pills"
          title="the briefs it was in, and how the gate answered the work after each"
        >
          <span className="chip">briefed {fact.briefed}</span>
          {fact.passed > 0 && <span className="chip passed">passed {fact.passed}</span>}
          {fact.rejected > 0 && <span className="chip bad">rejected {fact.rejected}</span>}
        </small>
      )}
      <div>
        <button type="button" onClick={(): void => onForget(fact.id)}>
          Forget
        </button>
        <button type="button" onClick={(): void => onDrop(fact.id)}>
          Delete
        </button>
      </div>
    </li>
  );
}
