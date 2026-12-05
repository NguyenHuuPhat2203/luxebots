import { memo } from "react";
import {
  argsOfBlock,
  type Block,
  clip,
  inp,
  KEPT,
  linesOf,
  moreHead,
  rangeLabel,
  readRange,
  sameReads,
  target,
} from "../blocks.ts";
import { Body, Err, Frame, Glyph, lead, More, Path, useExpand } from "./Frame";

const FILE = 12; // lines of a file before the fold

/** Code with a gutter of line numbers (none when the result did not say where it starts): the first `max` lines until
 *  the block `id` opens. `total` is how many lines the whole file had when the server kept only part of them. */
export function Code(p: {
  id: string;
  lines: string[];
  from?: number;
  max: number;
  total?: number;
}) {
  const { open, expand } = useExpand(p.id);
  const rows = open ? p.lines : clip(p.lines, p.max).shown;
  const last = p.from === undefined ? 0 : p.from + rows.length - 1;
  const lost = p.total !== undefined && p.total > p.lines.length ? p.total - p.lines.length : 0;
  return (
    <>
      {rows.map((l, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: lines repeat; their place is their identity
        <div key={i} className="code-row">
          {p.from !== undefined && (
            <span className="gut" style={{ minWidth: `${String(last).length}ch` }}>
              {p.from + i}
            </span>
          )}
          <span className="code">{l || " "}</span>
        </div>
      ))}
      {rows.length < p.lines.length && (
        <More text={moreHead(p.lines.length - rows.length)} onOpen={expand} />
      )}
      {open && lost > 0 && <div className="ln blk-dim">{KEPT.head(lost)}</div>}
    </>
  );
}

const pathOf = (b: Block) => target("Read", argsOfBlock(b)) || b.use?.text.split("\n")[0] || "";

/** Read, one file: a frame whose bar names the file and the lines, the code with a gutter. */
export default function Read({ b }: { b: Block }) {
  const r = inp(b.result);
  const range = rangeLabel(readRange(argsOfBlock(b), r));
  const lines = linesOf(b.result?.text ?? "");
  return (
    <Frame
      state={b.state}
      head={
        <>
          Read <Path path={pathOf(b)} />
          {range}
        </>
      }
      foot={r.truncated ? "truncated" : undefined}
    >
      {b.state === "failed" ? (
        <Body>
          <Err id={b.key} text={b.result?.text ?? ""} />
        </Body>
      ) : r.image ? (
        <Body>
          <div className="ln blk-dim">(image)</div>
        </Body>
      ) : (
        lines.length > 0 && (
          <Body>
            <Code id={b.key} lines={lines} from={r.from_line} max={FILE} total={r.total_lines} />
          </Body>
        )
      )}
    </Frame>
  );
}

/** A file of a group: its path and lines, a mark while it has not finished; it opens into its first 12 lines. */
function Row({ b }: { b: Block }) {
  const { open, expand } = useExpand(b.key);
  const r = inp(b.result);
  const lines = linesOf(b.result?.text ?? "");
  const cut = b.state !== "done" && b.state !== "warning";
  return (
    <>
      <button type="button" className="row-toggle" aria-expanded={open} onClick={expand}>
        {cut && (
          <>
            <Glyph state={b.state} />{" "}
          </>
        )}
        <Path path={pathOf(b)} />
        {rangeLabel(readRange(argsOfBlock(b), r))}
      </button>
      {open && b.state === "failed" && (
        <Err id={`${b.key}:err`} text={b.result?.text ?? ""} indent />
      )}
      {open && b.state !== "failed" && lines.length > 0 && (
        <div className="group-code">
          <Code
            id={`${b.key}:all`}
            lines={lines}
            from={r.from_line}
            max={FILE}
            total={r.total_lines}
          />
        </div>
      )}
    </>
  );
}

/** Reads in a row: no card, `Read (N)` with the group's dot and a tree of `path:from-to`. */
function ReadGroup({ blocks }: { blocks: Block[] }) {
  const state = blocks.some((b) => b.state === "running")
    ? "running"
    : blocks.some((b) => b.state === "failed")
      ? "failed"
      : "done";
  return (
    <div className="blk plain group">
      <div className="plain-head">
        <Glyph state={state} /> Read ({blocks.length})
      </div>
      {blocks.map((b, i) => (
        <div key={b.key} className="tree">
          <span className="lead" aria-hidden>
            {lead(i === blocks.length - 1 ? "'- " : "|- ")}
          </span>
          <div className="tree-text">
            <Row b={b} />
          </div>
        </div>
      ))}
    </div>
  );
}

export const ReadGroupView = memo(ReadGroup, sameReads);
