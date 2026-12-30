import { memo, useEffect } from "react";
import type { ChannelMessage, GitCommit } from "../../../src/core/wire.ts";
import type { Chip, GraphRow, Scale } from "../commit_graph.ts";
import { useGit } from "../useGit.ts";
import CommitView from "./CommitView.tsx";
import { GitSay, WhoseHistory } from "./GitPane.tsx";
import { Chips, GraphCell, graphWidth, useGraph } from "./History.tsx";
import Icon from "./Icon.tsx";
import "../styles/files.css";
import "../styles/git.css";

/** The large graph's measures (`.gg-row` has the same height), and the most lanes it draws. */
const LARGE: Scale = { row: 30, lane: 14 };
const MOST = 16;
const CHIPS = 3;

const WHEN = new Intl.DateTimeFormat(undefined, { dateStyle: "medium", timeStyle: "short" });
const rowId = (id: string) => `gg-${id}`;

/** The Git graph, a tab of the middle column: the history of the project's folder with the room it needs. Its columns are the
 *  branches and tags, the graph, the message, who and when (the last two go when it is narrow); the commit that is open
 *  (`commit`, "": none) is beside it, under it when it is narrow. */
export default function GitGraph(p: {
  subscribe: (fn: (m: ChannelMessage) => void) => () => void;
  commit: string;
  onCommit: (id: string) => void;
  /** opens the form for a new branch at a commit */
  onBranch: (from: string, label: string) => void;
}) {
  const { commit, onCommit } = p;
  const read = useGit(p.subscribe);
  const { git, act, doing } = read;
  const there = git?.commits.some((c) => c.id === commit) ?? false;
  useEffect(() => {
    if (there) document.getElementById(rowId(commit))?.scrollIntoView({ block: "nearest" });
  }, [commit, there]);
  if (!git) return <GitSay read={read} busy={false} />;
  return (
    <div className="git gg">
      <header className="gt-tabs">
        <WhoseHistory read={{ ...read, git }} />
        {git.remote && (
          <button
            type="button"
            className="ib named"
            disabled={doing !== null}
            title="Fetch: ask the remote what is new. Your files stay as they are."
            onClick={() => void act({ do: "fetch" })}
          >
            <Icon name="refresh-cw" />
            <span>{doing === "fetch" ? "Fetching…" : "Fetch"}</span>
          </button>
        )}
      </header>
      <GitSay read={read} busy={commit !== ""} />
      <div className="gg-body">
        <Table git={git} commit={commit} onCommit={onCommit} onMore={read.more} />
        {commit !== "" && (
          <CommitView
            key={commit}
            id={commit}
            git={git}
            locked={doing !== null}
            act={act}
            onOpen={onCommit}
            onBranch={p.onBranch}
          />
        )}
      </div>
    </div>
  );
}

function Table(p: {
  git: NonNullable<ReturnType<typeof useGit>["git"]>;
  commit: string;
  onCommit: (id: string) => void;
  onMore: () => void;
}) {
  const { git } = p;
  const { rows, chips } = useGraph(git);
  const width = graphWidth(Math.min(MOST, Math.max(4, ...rows.map((r) => r.lanes))), LARGE);
  return (
    <nav
      className="gg-list"
      aria-label="Commits"
      style={{ "--graph": `${width}px` } as React.CSSProperties}
    >
      <div className="gg-head gg-cols" aria-hidden>
        <span>Branch / tag</span>
        <span>Graph</span>
        <span>Message</span>
        <span>Author</span>
        <span>Date</span>
      </div>
      {git.commits.length === 0 && <p className="work-none fl-none">No commit yet.</p>}
      <ol>
        {git.commits.map((c, i) => (
          <Row
            key={c.id}
            commit={c}
            row={rows[i]}
            width={width}
            chips={chips.get(c.id)}
            head={c.id === git.head}
            open={c.id === p.commit}
            onOpen={p.onCommit}
          />
        ))}
      </ol>
      {git.more && (
        <button type="button" className="gt-more" onClick={p.onMore}>
          Show older commits
        </button>
      )}
    </nav>
  );
}

const Row = memo(
  function Row(p: {
    commit: GitCommit;
    row: GraphRow;
    width: number;
    chips: Chip[] | undefined;
    head: boolean;
    open: boolean;
    onOpen: (id: string) => void;
  }) {
    const { commit: c, chips = [] } = p;
    return (
      <li>
        <button
          type="button"
          id={rowId(c.id)}
          className="gg-row gg-cols"
          aria-current={p.open || undefined}
          onClick={() => p.onOpen(p.open ? "" : c.id)}
        >
          <span className="gg-refs">
            <Chips chips={chips} most={CHIPS} />
          </span>
          <GraphCell
            row={p.row}
            head={p.head}
            merge={c.parents.length > 1}
            scale={LARGE}
            width={p.width}
          />
          <span title={c.subject}>{c.subject || "(no message)"}</span>
          <span title={c.author}>{c.author}</span>
          <time>{WHEN.format(c.at * 1000)}</time>
        </button>
      </li>
    );
  },
  (a, b) =>
    a.commit.id === b.commit.id &&
    a.head === b.head &&
    a.open === b.open &&
    a.width === b.width &&
    a.onOpen === b.onOpen &&
    JSON.stringify([a.row, a.chips]) === JSON.stringify([b.row, b.chips]),
);
