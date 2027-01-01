import { useEffect, useMemo, useRef, useState } from "react";
import type { ChangeDiffBody } from "../../../src/core/wire.ts";
import { type Called, Latest } from "../../../ui/src/api.ts";
import { diffLines, pathParts } from "../../../ui/src/blocks.ts";
import { fileNotes, numbered } from "../../../ui/src/changes.ts";

const INITIAL_LINE_LIMIT = 180;

export interface DiffFileEntry {
  readonly file: string;
  readonly added: number;
  readonly removed: number;
  readonly endings?: number;
  readonly edited?: boolean;
}

export interface VerticalDiffProps {
  readonly files: readonly DiffFileEntry[];
  readonly loadDiff: (file: string) => Promise<Called<ChangeDiffBody>>;
  readonly initialFile?: string;
}

type DiffLoadState =
  | { readonly kind: "idle" }
  | { readonly kind: "loading" }
  | { readonly kind: "ready"; readonly body: ChangeDiffBody }
  | { readonly kind: "error"; readonly error: string };

/**
 * Single-column phone-native unified diff viewer with horizontal scrollable file pill tabs,
 * `Latest`-guarded per-file loading, and horizontal scroll restricted strictly to code lines.
 */
export default function VerticalDiff(p: VerticalDiffProps) {
  const { files, loadDiff, initialFile } = p;

  const [selectedFile, setSelectedFile] = useState<string>(() => {
    if (initialFile && files.some((f) => f.file === initialFile)) return initialFile;
    return files[0]?.file ?? "";
  });
  const [loadState, setLoadState] = useState<DiffLoadState>({ kind: "idle" });
  const [expanded, setExpanded] = useState(false);
  const [reloadTick, setReloadTick] = useState(0);

  const gateRef = useRef(new Latest());

  const activeFile = useMemo(() => {
    if (files.some((f) => f.file === selectedFile)) return selectedFile;
    if (initialFile && files.some((f) => f.file === initialFile)) return initialFile;
    return files[0]?.file ?? "";
  }, [files, selectedFile, initialFile]);

  const activeEntry = useMemo(
    () => files.find((f) => f.file === activeFile) ?? null,
    [files, activeFile],
  );

  // Disambiguate files sharing the same basename by showing their full path on the tab pill.
  const duplicateNames = useMemo(() => {
    const counts = new Map<string, number>();
    for (const entry of files) {
      const { name } = pathParts(entry.file);
      counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return new Set([...counts.entries()].filter(([, n]) => n > 1).map(([name]) => name));
  }, [files]);

  const activeStatsKey = activeEntry
    ? `${activeEntry.added}:${activeEntry.removed}:${activeEntry.endings ?? 0}:${activeEntry.edited ? 1 : 0}`
    : "";

  // biome-ignore lint/correctness/useExhaustiveDependencies: reloadTick and activeStatsKey intentionally trigger re-fetch when file changes or user retries
  useEffect(() => {
    if (!activeFile) {
      gateRef.current.start();
      setLoadState({ kind: "idle" });
      return;
    }

    const live = gateRef.current.start();
    setLoadState({ kind: "loading" });
    setExpanded(false);

    void loadDiff(activeFile).then(
      (res) => {
        if (!live()) return;
        if (res.ok) {
          setLoadState({ kind: "ready", body: res.body });
        } else {
          setLoadState({ kind: "error", error: res.error });
        }
      },
      (err: unknown) => {
        if (!live()) return;
        const msg = err instanceof Error && err.message ? err.message : "Could not load diff.";
        setLoadState({ kind: "error", error: msg });
      },
    );

    return () => {
      gateRef.current.start();
    };
  }, [activeFile, loadDiff, activeStatsKey, reloadTick]);

  const rows = useMemo(() => {
    if (loadState.kind !== "ready" || loadState.body.binary) return [];
    let hunkNo = 0;
    return numbered(diffLines(loadState.body.diff)).map((row) => ({
      ...row,
      key: row.k === "hunk" ? `h-${++hunkNo}` : `${row.k}-${row.side}-${row.n}`,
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
  const shownRows =
    expanded || rows.length <= INITIAL_LINE_LIMIT ? rows : rows.slice(0, INITIAL_LINE_LIMIT);
  const hiddenCount = rows.length - shownRows.length;

  return (
    <div className="vdiff">
      <div className="vdiff-tabs" role="tablist" aria-label="Changed files">
        {files.map((entry) => {
          const { name } = pathParts(entry.file);
          const label = duplicateNames.has(name) ? entry.file : name;
          const notes = fileNotes(entry);
          const selected = entry.file === activeFile;
          return (
            <button
              key={entry.file}
              type="button"
              role="tab"
              className="vdiff-tab"
              aria-selected={selected}
              title={entry.file}
              onClick={() => setSelectedFile(entry.file)}
            >
              <span>{label}</span>
              <span className="vdiff-stat-add">+{entry.added}</span>
              <span className="vdiff-stat-del">-{entry.removed}</span>
              {notes.map((note) => (
                <span key={note.word} className="vdiff-file-note" title={note.title}>
                  {note.word}
                </span>
              ))}
            </button>
          );
        })}
      </div>

      {activeParts.dir && <div className="vdiff-path">{activeFile}</div>}

      <div
        className="vdiff-code"
        role="tabpanel"
        // biome-ignore lint/a11y/noNoninteractiveTabindex: horizontally scrollable diff panel must be keyboard-focusable
        tabIndex={0}
        aria-label={`Diff for ${activeFile}`}
      >
        {activeNotes.map((note) => (
          <p key={note.word} className="vdiff-note">
            {note.title}
          </p>
        ))}

        {loadState.kind === "loading" && (
          <p className="vdiff-note" role="status">
            Loading diff…
          </p>
        )}

        {loadState.kind === "error" && (
          <div className="vdiff-err" role="alert">
            <p>{loadState.error}</p>
            <button type="button" onClick={() => setReloadTick((n) => n + 1)}>
              Retry
            </button>
          </div>
        )}

        {loadState.kind === "ready" && (
          <>
            {loadState.body.endings && <p className="vdiff-note">{loadState.body.endings}</p>}
            {loadState.body.binary ? (
              <p className="vdiff-note">Binary file: no text diff to show.</p>
            ) : rows.length === 0 ? (
              !loadState.body.endings && <p className="vdiff-note">No line of text changed.</p>
            ) : (
              <>
                <div className="vdiff-lines">
                  {shownRows.map((row) =>
                    row.k === "hunk" ? (
                      <div key={row.key} className="vdiff-line hunk">
                        {row.t}
                      </div>
                    ) : (
                      <div key={row.key} className={`vdiff-line ${row.k}`}>
                        <span className="vdiff-lno" aria-hidden>
                          {row.n > 0 ? row.n : ""}
                        </span>
                        <span className="vdiff-sigil" aria-hidden>
                          {row.t[0] ?? " "}
                        </span>
                        <span>{row.t.slice(1)}</span>
                      </div>
                    ),
                  )}
                </div>
                {hiddenCount > 0 && (
                  <button type="button" className="vdiff-more" onClick={() => setExpanded(true)}>
                    Show {hiddenCount} more {hiddenCount === 1 ? "line" : "lines"}
                  </button>
                )}
                {loadState.body.truncated && (
                  <p className="vdiff-note">
                    The diff was truncated because this file has more changes than shown.
                  </p>
                )}
              </>
            )}
          </>
        )}
      </div>
    </div>
  );
}
