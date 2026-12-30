import { memo, useMemo } from "react";
import type { GitCommit } from "../../../src/core/wire.ts";
import {
  type Chip,
  chipsAt,
  type GraphRow,
  graphRows,
  laneAt,
  linePath,
  room,
  type Scale,
} from "../commit_graph.ts";
import { timeAgo } from "../shared.tsx";
import type { Git } from "../useGit.ts";
import Icon from "./Icon.tsx";

/** The small graph's measures (`.gt-row` has the same height), and the lanes it draws: a wider one is cut at its right, so
 *  the messages keep their room. */
const SMALL: Scale = { row: 28, lane: 12 };
const MOST = 9;
/** Chips on a row before the rest are counted. */
const CHIPS = 2;

/** The width that holds `lanes` of a graph. */
export const graphWidth = (lanes: number, s: Scale) => laneAt(lanes - 1, s) + s.lane / 2 + 2;

/** The rows of a graph and the chips at its commits. */
export function useGraph(git: Git) {
  const { commits, refs, branch } = git;
  const rows = useMemo(() => graphRows(commits), [commits]);
  const chips = useMemo(() => chipsAt(refs, branch), [refs, branch]);
  return { rows, chips };
}

/** The part of the graph in one row. A merge is a ring, the commit the folder is on (`head`) a large dot. */
export function GraphCell(p: {
  row: GraphRow;
  head: boolean;
  merge: boolean;
  scale: Scale;
  width: number;
}) {
  const { row, scale, width } = p;
  const at = { cx: laneAt(row.lane, scale), cy: scale.row / 2 };
  const hue = `var(--g${row.hue})`;
  return (
    <svg
      className="gt-cell"
      width={width}
      height={scale.row}
      viewBox={`0 0 ${width} ${scale.row}`}
      aria-hidden
    >
      {row.lines.map((l) => (
        <path
          key={`${l.from}-${l.to}`}
          style={{ stroke: `var(--g${l.hue})` }}
          d={linePath(l, row.lane, scale)}
        />
      ))}
      <circle {...at} r={p.head ? 6.5 : 4} style={{ fill: hue }} />
      {(p.head || p.merge) && <circle className="hole" {...at} r={p.head ? 2.5 : 2} />}
    </svg>
  );
}

/** A branch or tag at a commit; the one the folder is on is the human's gold. */
export function RefChip({ chip }: { chip: Chip }) {
  const { ref, here, same } = chip;
  const title = here
    ? `Your folder is on ${ref.name}${same ? `, and ${ref.follows?.name} is here too` : ""}`
    : same
      ? `${ref.name}, and ${ref.follows?.name}`
      : ref.kind === "remote"
        ? `${ref.name}, as last fetched`
        : ref.name;
  return (
    <span className={`gt-chip ${ref.kind}${here ? " here" : ""}`} title={title}>
      <Icon name={ref.kind === "tag" ? "tag" : ref.kind === "remote" ? "globe" : "git-branch"} />
      <b>{ref.name}</b>
      {same && <Icon name="globe" />}
    </span>
  );
}

/** The first `most` chips of a commit, and how many more there are. */
export function Chips({ chips, most }: { chips: readonly Chip[]; most: number }) {
  const rest = chips.slice(most);
  return (
    <>
      {chips.slice(0, most).map((chip) => (
        <RefChip key={chip.ref.ref} chip={chip} />
      ))}
      {rest.length > 0 && (
        <span className="gt-chip" title={rest.map((x) => x.ref.name).join("\n")}>
          +{rest.length}
        </span>
      )}
    </>
  );
}

/** The history in the Git pane: every commit a line of its own beside the whole graph. A click opens it in the Git graph. */
export default function History(p: { git: Git; onOpen: (id: string) => void; onMore: () => void }) {
  const { git } = p;
  const { rows, chips } = useGraph(git);
  const lanes = useMemo(() => room(rows), [rows]);
  return (
    <nav className="gt-list gt-small" aria-label="History">
      {git.commits.length === 0 && <p className="work-none fl-none">No commit yet.</p>}
      <ol>
        {git.commits.map((c, i) => (
          <Row
            key={c.id}
            commit={c}
            row={rows[i]}
            width={graphWidth(Math.min(lanes[i], MOST), SMALL)}
            chips={chips.get(c.id)}
            head={c.id === git.head}
            onOpen={p.onOpen}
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
    onOpen: (id: string) => void;
  }) {
    const { commit: c, chips = [] } = p;
    return (
      <li>
        <button
          type="button"
          className="gt-row"
          title={`${c.subject}\n${c.author}, ${new Date(c.at * 1000).toLocaleString()}`}
          onClick={() => p.onOpen(c.id)}
        >
          <GraphCell
            row={p.row}
            head={p.head}
            merge={c.parents.length > 1}
            scale={SMALL}
            width={p.width}
          />
          <Chips chips={chips} most={CHIPS} />
          <span className="gt-subject">{c.subject || "(no message)"}</span>
          <time>{timeAgo(c.at)}</time>
        </button>
      </li>
    );
  },
  // a read again brings equal rows as new objects: only what shows counts
  (a, b) =>
    a.commit.id === b.commit.id &&
    a.head === b.head &&
    a.width === b.width &&
    a.onOpen === b.onOpen &&
    JSON.stringify([a.row, a.chips]) === JSON.stringify([b.row, b.chips]),
);
