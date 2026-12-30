import { type CSSProperties, memo, type ReactNode, useEffect } from "react";
import type { ChannelMessage, GitCommit } from "../../../src/core/wire.ts";
import type { Chip, GraphRow, Scale } from "../commit_graph.ts";
import { areSameChips, graphWidth, isSameGraphRow } from "../commit_rows.ts";
import { type Git, type GitRead, useGit } from "../useGit.ts";
import { useGraph } from "../useGraph.ts";
import CommitView from "./CommitView.tsx";
import { GitNotice, HistoryBranchSelect } from "./GitPane.tsx";
import { Chips, GraphCell } from "./History.tsx";
import Icon from "./Icon.tsx";
import "../styles/files.css";
import "../styles/git.css";

const LARGE_GRAPH_SCALE: Scale = { row: 30, lane: 14 };
const MIN_LANES = 4;
const MAX_LANES = 16;
const MAX_CHIPS = 3;

const COMMIT_DATE = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const rowDomId = (id: string): string => `gg-${id}`;

type GitGraphProps = {
  subscribe: (listener: (message: ChannelMessage) => void) => () => void;
  commit: string;
  onCommit: (id: string) => void;
  onBranch: (from: string, label: string) => void;
};

function useScrollToCommit(git: Git | null | undefined, commit: string): void {
  const isListed = git?.commits.some((entry: GitCommit): boolean => entry.id === commit) ?? false;
  useEffect((): void => {
    if (isListed) document.getElementById(rowDomId(commit))?.scrollIntoView({ block: "nearest" });
  }, [commit, isListed]);
}

export default function GitGraph({
  subscribe,
  commit,
  onCommit,
  onBranch,
}: GitGraphProps): ReactNode {
  const read = useGit(subscribe);
  const { git, act, doing } = read;
  useScrollToCommit(git, commit);
  if (!git) return <GitNotice read={read} busy={false} />;
  return (
    <div className="git git-graph">
      <GraphHeader read={{ ...read, git }} />
      <GitNotice read={read} busy={commit !== ""} />
      <div className="git-graph-body">
        <CommitTable git={git} commit={commit} onCommit={onCommit} onMore={read.more} />
        {commit !== "" && (
          <CommitView
            key={commit}
            id={commit}
            git={git}
            locked={doing !== null}
            act={act}
            onOpen={onCommit}
            onBranch={onBranch}
          />
        )}
      </div>
    </div>
  );
}

function GraphHeader({ read }: { read: GitRead & { git: Git } }): ReactNode {
  const { git, act, doing } = read;
  return (
    <header className="git-tabs">
      <HistoryBranchSelect read={read} />
      {git.remote && (
        <button
          type="button"
          className="icon-button named"
          disabled={doing !== null}
          title="Fetch: ask the remote what is new. Your files stay as they are."
          onClick={(): void => void act({ do: "fetch" })}
        >
          <Icon name="refresh-cw" />
          <span>{doing === "fetch" ? "Fetching…" : "Fetch"}</span>
        </button>
      )}
    </header>
  );
}

type CommitTableProps = {
  git: Git;
  commit: string;
  onCommit: (id: string) => void;
  onMore: () => void;
};

function CommitTable({ git, commit, onCommit, onMore }: CommitTableProps): ReactNode {
  const { rows, chips } = useGraph(git);
  const lanes = Math.max(MIN_LANES, ...rows.map((row: GraphRow): number => row.lanes));
  const width = graphWidth(Math.min(MAX_LANES, lanes), LARGE_GRAPH_SCALE);
  return (
    <nav
      className="git-graph-list"
      aria-label="Commits"
      style={{ "--graph": `${width}px` } as CSSProperties}
    >
      <div className="git-graph-head git-graph-columns" aria-hidden>
        <span>Branch / tag</span>
        <span>Graph</span>
        <span>Message</span>
        <span>Author</span>
        <span>Date</span>
      </div>
      {git.commits.length === 0 && <p className="work-none file-none">No commit yet.</p>}
      <ol>
        {git.commits.map(
          (entry: GitCommit, index: number): ReactNode => (
            <CommitRow
              key={entry.id}
              commit={entry}
              row={rows[index]}
              width={width}
              chips={chips.get(entry.id)}
              head={entry.id === git.head}
              open={entry.id === commit}
              onOpen={onCommit}
            />
          ),
        )}
      </ol>
      {git.more && (
        <button type="button" className="git-more" onClick={onMore}>
          Show older commits
        </button>
      )}
    </nav>
  );
}

type CommitRowProps = {
  commit: GitCommit;
  row: GraphRow;
  width: number;
  chips: Chip[] | undefined;
  head: boolean;
  open: boolean;
  onOpen: (id: string) => void;
};

function LargeCommitRow({
  commit,
  row,
  width,
  chips,
  head,
  open,
  onOpen,
}: CommitRowProps): ReactNode {
  return (
    <li>
      <button
        type="button"
        id={rowDomId(commit.id)}
        className="git-graph-row git-graph-columns"
        aria-current={open || undefined}
        onClick={(): void => onOpen(open ? "" : commit.id)}
      >
        <span className="git-graph-refs">
          <Chips chips={chips ?? []} most={MAX_CHIPS} />
        </span>
        <GraphCell
          row={row}
          head={head}
          merge={commit.parents.length > 1}
          scale={LARGE_GRAPH_SCALE}
          width={width}
        />
        <span title={commit.subject}>{commit.subject || "(no message)"}</span>
        <span title={commit.author}>{commit.author}</span>
        <time>{COMMIT_DATE.format(commit.committedAt * 1000)}</time>
      </button>
    </li>
  );
}

const CommitRow = memo(
  LargeCommitRow,
  (previous: CommitRowProps, next: CommitRowProps): boolean =>
    previous.commit.id === next.commit.id &&
    previous.head === next.head &&
    previous.open === next.open &&
    previous.width === next.width &&
    previous.onOpen === next.onOpen &&
    isSameGraphRow(previous.row, next.row) &&
    areSameChips(previous.chips, next.chips),
);
