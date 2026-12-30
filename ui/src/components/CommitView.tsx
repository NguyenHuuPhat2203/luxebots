import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import type { ChangeDiffBody, GitAct, GitCommitBody } from "../../../src/core/wire.ts";
import { Latest, request } from "../api.ts";
import { diffLines, moreHead } from "../blocks.ts";
import { Path } from "./Path.tsx";
import { numbered, type Row, spotOf, totals } from "../change_view.ts";
import { chipsAt, shortId } from "../commit_graph.ts";
import { linkify } from "../shared.tsx";
import type { Git } from "../useGit.ts";
import { RefChip } from "./History.tsx";
import Icon from "./Icon.tsx";

const DIFF_FOLD_LINES = 200;
const MS_PER_SECOND = 1000;
const STATUS_WORD = { added: "new", deleted: "deleted", renamed: "renamed", changed: "" } as const;

type CommitViewProps = {
  id: string;
  git: Git;
  locked: boolean;
  act: (action: GitAct) => Promise<boolean>;
  onOpen: (id: string) => void;
  onBranch: (from: string, label: string) => void;
};

type CommitLoad = {
  commit: GitCommitBody | null;
  error: string;
  file: string | null;
  setFile: (file: string | null) => void;
};

function useCommit(id: string): CommitLoad {
  const [commit, setCommit] = useState<GitCommitBody | null>(null);
  const [error, setError] = useState("");
  const [file, setFile] = useState<string | null>(null);
  const latest = useRef(new Latest());
  useEffect(() => {
    const isLive = latest.current.start();
    void request<GitCommitBody>(`/api/repo/commit?id=${id}`).then((reply) => {
      if (!isLive()) return;
      if (reply.ok) {
        setCommit(reply.body);
        setFile(reply.body.files.length === 1 ? reply.body.files[0].file : null);
      } else setError(reply.error);
    });
    return () => void latest.current.start();
  }, [id]);
  return { commit, error, file, setFile };
}

export default function CommitView(props: CommitViewProps): ReactNode {
  const { id, git, onOpen } = props;
  const { commit, error, file, setFile } = useCommit(id);
  const chips = useMemo(() => chipsAt(git.refs, git.branch).get(id) ?? [], [git, id]);
  const closeButton = (
    <button
      type="button"
      className="icon-button"
      title="Close the commit"
      aria-label="Close the commit"
      onClick={(): void => onOpen("")}
    >
      <Icon name="x" />
    </button>
  );
  if (!commit)
    return (
      <section className="git-commit">
        <header>
          <p className="work-none file-none" role="status">
            {error || "Loading…"}
          </p>
          {closeButton}
        </header>
      </section>
    );
  return (
    <section className="git-commit" aria-label={commit.subject}>
      <header>
        <h3>{commit.subject || "(no message)"}</h3>
        {closeButton}
      </header>
      {chips.length > 0 && (
        <p className="git-chips">
          {chips.map((chip) => (
            <RefChip key={chip.ref.ref} chip={chip} />
          ))}
        </p>
      )}
      {commit.body && <p className="git-commit-body">{linkify(commit.body)}</p>}
      <CommitFacts id={id} commit={commit} onOpen={onOpen} />
      <CommitActions {...props} />
      <CommitFiles id={id} commit={commit} openFile={file} onToggle={setFile} />
    </section>
  );
}

type CopyState = "idle" | "copied" | "failed";

const COPY_LABEL: Record<CopyState, string> = {
  idle: "Copy the whole id",
  copied: "Copied",
  failed: "Copy failed",
};

type CommitFactsProps = { id: string; commit: GitCommitBody; onOpen: (id: string) => void };

function CommitFacts({ id, commit, onOpen }: CommitFactsProps): ReactNode {
  const [copyState, setCopyState] = useState<CopyState>("idle");
  const copyId = (): void =>
    void navigator.clipboard.writeText(id).then(
      () => setCopyState("copied"),
      () => setCopyState("failed"),
    );
  return (
    <dl>
      <dt>By</dt>
      <dd title={commit.email}>
        {commit.author}, {new Date(commit.committedAt * MS_PER_SECOND).toLocaleString()}
      </dd>
      <dt>Commit</dt>
      <dd>
        <code>{shortId(id)}</code>
        <button type="button" className="git-link" onClick={copyId}>
          {COPY_LABEL[copyState]}
        </button>
      </dd>
      {commit.parents.length > 0 && (
        <>
          <dt>{commit.parents.length > 1 ? "Merges" : "After"}</dt>
          <dd>
            {commit.parents.map((parent) => (
              <button
                key={parent}
                type="button"
                className="git-link"
                onClick={() => onOpen(parent)}
              >
                <code>{shortId(parent)}</code>
              </button>
            ))}
          </dd>
        </>
      )}
    </dl>
  );
}

function CommitActions({ id, git, locked, act, onBranch }: CommitViewProps): ReactNode {
  const name = shortId(id);
  const currentBranch = git.branch;
  const actsBlocked = locked || git.busy || currentBranch === null;
  const confirmAndAct = (action: "pick" | "revert", question: string): void => {
    if (window.confirm(question)) void act({ do: action, id });
  };
  return (
    <div className="git-actions">
      <button type="button" disabled={locked} onClick={() => onBranch(id, name)}>
        New branch here
      </button>
      <button
        type="button"
        disabled={actsBlocked}
        title={`Cherry-pick: what this commit changed, as a new commit on ${currentBranch}`}
        onClick={() =>
          confirmAndAct("pick", `Copy what ${name} changed onto ${currentBranch}, as a new commit?`)
        }
      >
        Cherry-pick
      </button>
      <button
        type="button"
        disabled={actsBlocked}
        title={`Revert: a new commit on ${currentBranch} that takes this one back`}
        onClick={() =>
          confirmAndAct(
            "revert",
            `Take ${name} back with a new commit on ${currentBranch}? The history keeps both.`,
          )
        }
      >
        Revert
      </button>
    </div>
  );
}

type CommitFilesProps = {
  id: string;
  commit: GitCommitBody;
  openFile: string | null;
  onToggle: (file: string | null) => void;
};

function CommitFiles({ id, commit, openFile, onToggle }: CommitFilesProps): ReactNode {
  const lineTotals = totals(commit.files.map((entry) => ({ ...entry, endings: 0, edited: false })));
  const unlisted = commit.total - commit.files.length;
  return (
    <>
      <h4>
        Files<small>{commit.total}</small>
        <small className="changes-summary">
          <span className="add">+{lineTotals.added}</span>{" "}
          <span className="removed">−{lineTotals.removed}</span>
        </small>
      </h4>
      <ul className="changed-files">
        {commit.files.map((entry) => (
          <li key={entry.file}>
            <button
              type="button"
              aria-expanded={openFile === entry.file}
              aria-pressed={openFile === entry.file}
              title={entry.was ? `${entry.was}\n→ ${entry.file}` : entry.file}
              onClick={() => onToggle(openFile === entry.file ? null : entry.file)}
            >
              <span className="changed-file-name">
                <Path path={entry.file} />
                {STATUS_WORD[entry.status] && (
                  <small className="changed-file-note">{STATUS_WORD[entry.status]}</small>
                )}
              </span>
              {!entry.binary && (
                <span className="changed-file-counts">
                  <span className="add">+{entry.added}</span>{" "}
                  <span className="removed">−{entry.removed}</span>
                </span>
              )}
            </button>
            {openFile === entry.file && <FileDiff id={id} file={entry.file} />}
          </li>
        ))}
      </ul>
      {unlisted > 0 && <p className="work-none">{unlisted} more files are not listed here.</p>}
    </>
  );
}

type LoadedDiff = { body: ChangeDiffBody; rows: Row[] };

export function FileDiff({ id, file }: { id: string; file: string }): ReactNode {
  const [diff, setDiff] = useState<LoadedDiff | string>("Loading…");
  const [showsAll, setShowsAll] = useState(false);
  const latest = useRef(new Latest());
  useEffect(() => {
    const isLive = latest.current.start();
    const url = `/api/repo/diff?id=${id}&file=${encodeURIComponent(file)}`;
    void request<ChangeDiffBody>(url).then((reply) => {
      if (!isLive()) return;
      setDiff(
        reply.ok ? { body: reply.body, rows: numbered(diffLines(reply.body.diff)) } : reply.error,
      );
    });
    return () => void latest.current.start();
  }, [id, file]);
  if (typeof diff === "string") return <p className="work-none">{diff}</p>;
  const { body, rows } = diff;
  if (body.binary) return <p className="work-none">A binary file: there is no text to show.</p>;
  if (rows.length === 0) return <p className="work-none">No line of text changed.</p>;
  const lines = showsAll ? rows : rows.slice(0, DIFF_FOLD_LINES);
  return (
    <div className="diff still">
      {lines.map((row) => (
        <div
          key={row.lineNumber === 0 ? row.text : spotOf(row)}
          className={row.lineNumber === 0 ? "code-line diff-hunk" : `code-line diff-${row.kind}`}
        >
          {row.lineNumber > 0 && <span className="line-number">{row.lineNumber}</span>}
          {row.text}
        </div>
      ))}
      {lines.length < rows.length && (
        <button type="button" className="diff-more" onClick={() => setShowsAll(true)}>
          {moreHead(rows.length - lines.length)}
        </button>
      )}
      {body.truncated && (
        <p className="work-none">The diff is cut here: it has more lines than the pane shows.</p>
      )}
    </div>
  );
}
