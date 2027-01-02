import { memo, type ReactNode, useMemo } from "react";
import type { GitCommit } from "../../../src/core/wire.ts";
import {
  type Chip,
  type GraphEdge,
  type GraphRow,
  laneAt,
  linePath,
  room,
  type Scale,
} from "../commit_graph.ts";
import { areSameChips, graphWidth, isSameGraphRow } from "../commit_rows.ts";
import { timeAgo } from "../shared.tsx";
import type { Git } from "../useGit.ts";
import { useGraph } from "../useGraph.ts";
import Icon, { type IconName } from "./Icon.tsx";

const SMALL_GRAPH_SCALE: Scale = { row: 28, lane: 12 };
const MAX_LANES = 9;
const MAX_CHIPS = 2;
const HEAD_DOT_RADIUS = 6.5;
const DOT_RADIUS = 4;
const HEAD_HOLE_RADIUS = 2.5;
const MERGE_HOLE_RADIUS = 2;

type GraphCellProps = {
  row: GraphRow;
  head: boolean;
  merge: boolean;
  scale: Scale;
  width: number;
};

export function GraphCell({ row, head, merge, scale, width }: GraphCellProps): ReactNode {
  const centre = { cx: laneAt(row.lane, scale), cy: scale.row / 2 };
  return (
    <svg
      className="git-cell"
      width={width}
      height={scale.row}
      viewBox={`0 0 ${width} ${scale.row}`}
      aria-hidden
    >
      {row.lines.map(
        (line: GraphEdge): ReactNode => (
          <path
            key={`${line.from}-${line.into}`}
            style={{ stroke: `var(--g${line.hue})` }}
            d={linePath(line, row.lane, scale)}
          />
        ),
      )}
      <circle
        {...centre}
        r={head ? HEAD_DOT_RADIUS : DOT_RADIUS}
        style={{ fill: `var(--g${row.hue})` }}
      />
      {(head || merge) && (
        <circle className="hole" {...centre} r={head ? HEAD_HOLE_RADIUS : MERGE_HOLE_RADIUS} />
      )}
    </svg>
  );
}

function chipTitle({ ref, here, same }: Chip): string {
  if (here)
    return `Your folder is on ${ref.name}${same ? `, and ${ref.follows?.name} is here too` : ""}`;
  if (same) return `${ref.name}, and ${ref.follows?.name}`;
  return ref.kind === "remote" ? `${ref.name}, as last fetched` : ref.name;
}

const CHIP_ICONS: Record<Chip["ref"]["kind"], IconName> = {
  tag: "tag",
  remote: "globe",
  branch: "git-branch",
};

export function RefChip({ chip }: { chip: Chip }): ReactNode {
  const { ref, here, same } = chip;
  return (
    <span className={`git-chip ${ref.kind}${here ? " here" : ""}`} title={chipTitle(chip)}>
      <Icon name={CHIP_ICONS[ref.kind]} />
      <b>{ref.name}</b>
      {same && <Icon name="globe" />}
    </span>
  );
}

export function Chips({ chips, most }: { chips: readonly Chip[]; most: number }): ReactNode {
  const hidden = chips.slice(most);
  return (
    <>
      {chips.slice(0, most).map(
        (chip: Chip): ReactNode => (
          <RefChip key={chip.ref.ref} chip={chip} />
        ),
      )}
      {hidden.length > 0 && (
        <span
          className="git-chip"
          title={hidden.map((chip: Chip): string => chip.ref.name).join("\n")}
        >
          +{hidden.length}
        </span>
      )}
    </>
  );
}

type HistoryProps = { git: Git; onOpen: (id: string) => void; onMore: () => void };

export default function History({ git, onOpen, onMore }: HistoryProps): ReactNode {
  const { rows, chips } = useGraph(git);
  const lanes = useMemo((): number[] => room(rows), [rows]);
  return (
    <nav className="git-list git-small" aria-label="History">
      {git.commits.length === 0 && <p className="work-none file-none">No commit yet.</p>}
      <ol>
        {git.commits.map(
          (commit: GitCommit, index: number): ReactNode => (
            <CommitRow
              key={commit.id}
              commit={commit}
              row={rows[index]}
              width={graphWidth(Math.min(lanes[index], MAX_LANES), SMALL_GRAPH_SCALE)}
              chips={chips.get(commit.id)}
              head={commit.id === git.head}
              onOpen={onOpen}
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
  onOpen: (id: string) => void;
};

function SmallCommitRow({ commit, row, width, chips, head, onOpen }: CommitRowProps): ReactNode {
  return (
    <li>
      <button
        type="button"
        className="git-row"
        title={`${commit.subject}\n${commit.author}, ${new Date(commit.committedAt * 1000).toLocaleString()}`}
        onClick={(): void => onOpen(commit.id)}
      >
        <GraphCell
          row={row}
          head={head}
          merge={commit.parents.length > 1}
          scale={SMALL_GRAPH_SCALE}
          width={width}
        />
        <Chips chips={chips ?? []} most={MAX_CHIPS} />
        <span className="git-subject">{commit.subject || "(no message)"}</span>
        <time>{timeAgo(commit.committedAt)}</time>
      </button>
    </li>
  );
}

const CommitRow = memo(
  SmallCommitRow,
  (previous: CommitRowProps, next: CommitRowProps): boolean =>
    previous.commit.id === next.commit.id &&
    previous.head === next.head &&
    previous.width === next.width &&
    previous.onOpen === next.onOpen &&
    isSameGraphRow(previous.row, next.row) &&
    areSameChips(previous.chips, next.chips),
);
