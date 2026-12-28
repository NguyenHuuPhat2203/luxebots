import { memo, useCallback, useMemo, useRef } from "react";
import type { GitBody, GitCommit } from "../../../src/core/wire.ts";
import { count } from "../fmt.ts";
import { type Chip, chipsAt, type GraphRow, graphRows, shortId } from "../graph.ts";
import { ago } from "../shared.tsx";
import Icon from "./Icon.tsx";

type Git = NonNullable<GitBody["git"]>;

/** A row's height and a lane's width, in px (`.gt-row` has the same height). */
const ROW = 52;
const LANE = 16;
/** Lanes drawn: a wider graph is cut at its right, so the messages keep their room. */
const MOST = 10;
/** Chips on a row before the rest are counted. */
const CHIPS = 2;

/** What is not committed, where a commit's id would be. */
export const LEFT = "left";

const x = (lane: number) => LANE / 2 + lane * LANE;

/** The part of the graph in one row: each line from its lane at the top to its lane at the bottom, by way of the dot. */
function Cell({ row, head }: { row: GraphRow; head: boolean }) {
  const width = Math.min(row.lanes, MOST) * LANE;
  const mid = ROW / 2;
  const dot = x(row.lane);
  return (
    <svg className="gt-cell" width={width} height={ROW} viewBox={`0 0 ${width} ${ROW}`} aria-hidden>
      {row.lines.map((l) => {
        const [a, b] = [l.from ?? row.lane, l.to ?? row.lane].map(x);
        const [top, end] = [l.from === null ? mid : 0, l.to === null ? mid : ROW];
        const bend = (top + end) / 2;
        return (
          <path
            key={`${l.from}-${l.to}`}
            style={{ stroke: `var(--g${l.hue})` }}
            d={`M${a} ${top}${a === b ? `V${end}` : `C${a} ${bend} ${b} ${bend} ${b} ${end}`}`}
          />
        );
      })}
      <circle
        className={head ? "head" : undefined}
        cx={dot}
        cy={mid}
        r={head ? 6 : 4.5}
        style={{ fill: head ? undefined : `var(--g${row.hue})` }}
      />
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

/** The commits as a graph: newest first, each a row to open. */
export default function History(p: {
  git: Git;
  open: string;
  onOpen: (id: string) => void;
  onMore: () => void;
}) {
  const { commits, refs, branch, head, left, more } = p.git;
  const rows = useMemo(() => graphRows(commits), [commits]);
  const chips = useMemo(() => chipsAt(refs, branch), [refs, branch]);
  const now = useRef(p.open);
  now.current = p.open;
  const { onOpen } = p;
  const flip = useCallback((id: string) => onOpen(id === now.current ? "" : id), [onOpen]); // the open one again: shut
  return (
    <nav className="gt-list" aria-label="History">
      {left.length > 0 && (
        <button
          type="button"
          className="gt-row"
          aria-current={p.open === LEFT || undefined}
          onClick={() => flip(LEFT)}
        >
          <Icon name="pencil" />
          <span className="gt-what">
            <span className="gt-subject">
              <span>{count(left.length, "file")} not committed</span>
            </span>
            <small>Look at them, and commit</small>
          </span>
        </button>
      )}
      {commits.length === 0 && <p className="work-none fl-none">No commit yet.</p>}
      <ol>
        {commits.map((c, i) => (
          <Row
            key={c.id}
            commit={c}
            row={rows[i]}
            chips={chips.get(c.id)}
            head={c.id === head}
            open={c.id === p.open}
            onOpen={flip}
          />
        ))}
      </ol>
      {more && (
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
          className="gt-row"
          aria-current={p.open || undefined}
          title={`${c.subject}\n${c.author}, ${new Date(c.at * 1000).toLocaleString()}`}
          onClick={() => p.onOpen(c.id)}
        >
          <Cell row={p.row} head={p.head} />
          <span className="gt-what">
            <span className="gt-subject">
              {chips.slice(0, CHIPS).map((chip) => (
                <RefChip key={chip.ref.ref} chip={chip} />
              ))}
              {chips.length > CHIPS && (
                <span
                  className="gt-chip"
                  title={chips
                    .slice(CHIPS)
                    .map((x) => x.ref.name)
                    .join("\n")}
                >
                  +{chips.length - CHIPS}
                </span>
              )}
              <span>{c.subject || "(no message)"}</span>
            </span>
            <small>
              {c.author} · {ago(c.at)} · <code>{shortId(c.id)}</code>
            </small>
          </span>
        </button>
      </li>
    );
  },
  // a read again brings equal rows as new objects: only what shows counts
  (a, b) =>
    a.commit.id === b.commit.id &&
    a.head === b.head &&
    a.open === b.open &&
    a.onOpen === b.onOpen &&
    JSON.stringify([a.row, a.chips]) === JSON.stringify([b.row, b.chips]),
);
