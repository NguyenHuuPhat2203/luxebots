import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeDiffBody } from "../../../src/core/wire.ts";
import { type CallResult, Latest } from "../../../ui/src/api.ts";
import { type DiffLine, diffLines, pathParts } from "../../../ui/src/blocks.ts";
import { fileNotes, numbered, type Row } from "../../../ui/src/change_view.ts";

const INITIAL_LINE_LIMIT = 180;

const DIFF_CLASS: Record<DiffLine["kind"], string> = {
  hunk: "hunk",
  added: "add",
  removed: "del",
  context: "ctx",
};

export interface DiffFileEntry {
  readonly file: string;
  readonly added: number;
  readonly removed: number;
  readonly endings?: number;
  readonly edited?: boolean;
}

export interface VerticalDiffProps {
  readonly files: readonly DiffFileEntry[];
  readonly loadDiff: (file: string) => Promise<CallResult<ChangeDiffBody>>;
  readonly initialFile?: string;
}

type DiffLoadState =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly body: ChangeDiffBody }
  | { readonly kind: "error"; readonly error: string };

type KeyedRow = Row & { readonly key: string };

function DiffContent(props: {
  readonly loadState: DiffLoadState;
  readonly rows: readonly KeyedRow[];
  readonly expanded: boolean;
  readonly onExpand: () => void;
  readonly onRetry: () => void;
}): ReactNode {
  const { loadState, rows, expanded } = props;
  if (loadState.kind === "loading") {
    return (
      <p className="vdiff-note" role="status">
        Loading diff…
      </p>
    );
  }
  if (loadState.kind === "error") {
    return (
      <div className="vdiff-err" role="alert">
        <p>{loadState.error}</p>
        <button type="button" onClick={props.onRetry}>
          Retry
        </button>
      </div>
    );
  }
  if (loadState.kind !== "ready") return null;

  const { body } = loadState;
  if (body.binary) {
    return (
      <>
        {body.endings && <p className="vdiff-note">{body.endings}</p>}
        <p className="vdiff-note">Binary file: no text diff to show.</p>
      </>
    );
  }
  if (rows.length === 0) {
    return (
      <>
        {body.endings && <p className="vdiff-note">{body.endings}</p>}
        {!body.endings && <p className="vdiff-note">No line of text changed.</p>}
      </>
    );
  }

  const shownRows =
    expanded || rows.length <= INITIAL_LINE_LIMIT ? rows : rows.slice(0, INITIAL_LINE_LIMIT);
  const hiddenCount = rows.length - shownRows.length;

  return (
    <>
      {body.endings && <p className="vdiff-note">{body.endings}</p>}
      <div className="vdiff-lines">
        {shownRows.map(
          (row): ReactNode =>
            row.kind === "hunk" ? (
              <div key={row.key} className="vdiff-line hunk">
                {row.text}
              </div>
            ) : (
              <div key={row.key} className={`vdiff-line ${DIFF_CLASS[row.kind]}`}>
                <span className="vdiff-lno" aria-hidden>
                  {row.lineNumber > 0 ? row.lineNumber : ""}
                </span>
                <span className="vdiff-sigil" aria-hidden>
                  {row.text[0] ?? " "}
                </span>
                <span>{row.text.slice(1)}</span>
              </div>
            ),
        )}
      </div>
      {hiddenCount > 0 && (
        <button type="button" className="vdiff-more" onClick={props.onExpand}>
          Show {hiddenCount} more {hiddenCount === 1 ? "line" : "lines"}
        </button>
      )}
      {body.truncated && (
        <p className="vdiff-note">
          The diff was truncated because this file has more changes than shown.
        </p>
      )}
    </>
  );
}

function useDiffLoader(
  activeFile: string,
  loadDiff: VerticalDiffProps["loadDiff"],
  activeStatsKey: string,
  reloadTick: number,
): {
  readonly loadState: DiffLoadState;
  readonly expanded: boolean;
  readonly setExpanded: (value: boolean) => void;
} {
  const [loadState, setLoadState] = useState<DiffLoadState>({ kind: "idle" });
  const [expanded, setExpanded] = useState(false);
  const gateRef = useRef(new Latest());

  useEffect(() => {
    void activeStatsKey;
    void reloadTick;
    if (!activeFile) {
      gateRef.current.start();
      setLoadState({ kind: "idle" });
      return;
    }

    const live = gateRef.current.start();
    setLoadState({ kind: "loading" });
    setExpanded(false);

    void loadDiff(activeFile).then(
      (res): void => {
        if (!live()) return;
        setLoadState(
          res.ok ? { kind: "ready", body: res.body } : { kind: "error", error: res.error },
        );
      },
      (error: unknown): void => {
        if (!live()) return;
        const msg =
          error instanceof Error && error.message ? error.message : "Could not load diff.";
        setLoadState({ kind: "error", error: msg });
      },
    );

    return (): void => {
      gateRef.current.start();
    };
  }, [activeFile, loadDiff, activeStatsKey, reloadTick]);

  return { loadState, expanded, setExpanded };
}

export default function VerticalDiff(props: VerticalDiffProps): ReactNode {
  const { files, loadDiff, initialFile } = props;

  const [selectedFile, setSelectedFile] = useState<string>((): string => {
    if (initialFile && files.some((entry) => entry.file === initialFile)) return initialFile;
    return files[0]?.file ?? "";
  });
  const [reloadTick, setReloadTick] = useState(0);

  const activeFile = useMemo((): string => {
    if (files.some((entry) => entry.file === selectedFile)) return selectedFile;
    if (initialFile && files.some((entry) => entry.file === initialFile)) return initialFile;
    return files[0]?.file ?? "";
  }, [files, selectedFile, initialFile]);

  const activeEntry = useMemo(
    (): DiffFileEntry | null => files.find((entry) => entry.file === activeFile) ?? null,
    [files, activeFile],
  );

  const duplicateNames = useMemo((): ReadonlySet<string> => {
    const counts = new Map<string, number>();
    for (const entry of files) {
      const { name } = pathParts(entry.file);
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return new Set([...counts.entries()].filter(([, total]) => total > 1).map(([name]) => name));
  }, [files]);

  const activeStatsKey = activeEntry
    ? `${activeEntry.added}:${activeEntry.removed}:${activeEntry.endings ?? 0}:${activeEntry.edited ? 1 : 0}`
    : "";
  const { loadState, expanded, setExpanded } = useDiffLoader(
    activeFile,
    loadDiff,
    activeStatsKey,
    reloadTick,
  );

  const rows = useMemo((): readonly KeyedRow[] => {
    if (loadState.kind !== "ready" || loadState.body.binary) return [];
    let hunkNo = 0;
    return numbered(diffLines(loadState.body.diff)).map((row) => ({
      ...row,
      key: row.kind === "hunk" ? `h-${++hunkNo}` : `${row.kind}-${row.side}-${row.lineNumber}`,
    }));
  }, [loadState]);

  if (files.length === 0) {
    return (
      <div className="vdiff">
        <div className="vdiff-code">
          <p className="vdiff-note">No changed files.</p>
        </div>
      </div>
    );
  }

  const activeNotes = activeEntry ? fileNotes(activeEntry) : [];
  const activeParts = pathParts(activeFile);

  return (
    <div className="vdiff">
      <div className="vdiff-tabs" role="tablist" aria-label="Changed files">
        {files.map((entry): ReactNode => {
          const { name } = pathParts(entry.file);
          const label = duplicateNames.has(name) ? entry.file : name;
          const notes = fileNotes(entry);
          return (
            <button
              key={entry.file}
              type="button"
              role="tab"
              className="vdiff-tab"
              aria-selected={entry.file === activeFile}
              title={entry.file}
              onClick={(): void => setSelectedFile(entry.file)}
            >
              <span>{label}</span>
              <span className="vdiff-stat-add">+{entry.added}</span>
              <span className="vdiff-stat-del">-{entry.removed}</span>
              {notes.map(
                (note): ReactNode => (
                  <span key={note.word} className="vdiff-file-note" title={note.title}>
                    {note.word}
                  </span>
                ),
              )}
            </button>
          );
        })}
      </div>

      {activeParts.dir && <div className="vdiff-path">{activeFile}</div>}

      <div className="vdiff-code" role="tabpanel" aria-label={`Diff for ${activeFile}`}>
        {activeNotes.map(
          (note): ReactNode => (
            <p key={note.word} className="vdiff-note">
              {note.title}
            </p>
          ),
        )}
        <DiffContent
          loadState={loadState}
          rows={rows}
          expanded={expanded}
          onExpand={(): void => setExpanded(true)}
          onRetry={(): void => setReloadTick((count) => count + 1)}
        />
      </div>
    </div>
  );
}
