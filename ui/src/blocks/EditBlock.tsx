import {
  argsOfBlock,
  type ToolBlock,
  clipDiff,
  diffLines,
  editStat,
  traceInput,
  KEPT,
  splitLines,
  moreHead,
} from "../blocks.ts";
import { Body, Err, Frame, More, Path, useExpand } from "./Frame";
import { Code } from "./ReadBlock";

const DIFF = 40; // diff lines before the fold, in at most 8 hunks
const NEW_FILE = 6; // lines of a new file before the fold

function Diff({ b }: { b: ToolBlock }) {
  const { open, expand } = useExpand(b.key);
  const text = b.result?.text ?? "";
  const all = diffLines(text);
  const shown = open ? all : clipDiff(all, DIFF).shown;
  const lost = open ? (traceInput(b.result).totalLines ?? 0) - splitLines(text).length : 0;
  return (
    <>
      {shown.map((l, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: lines of a diff repeat; their place is their identity
        <div key={i} className={`ln d-${l.k}`}>
          {l.t || " "}
        </div>
      ))}
      {shown.length < all.length && (
        <More text={moreHead(all.length - shown.length)} onOpen={expand} />
      )}
      {lost > 0 && <div className="ln blk-dim">{KEPT.head(lost)}</div>}
    </>
  );
}

/** Edit, MultiEdit, NotebookEdit and Write: a frame whose bar names the file and what changed (`+A/-R`), the diff under
 *  it. A Write that makes a new file shows the file's first lines instead, with their numbers. */
export default function Edit({ b }: { b: ToolBlock }) {
  const st = editStat(b);
  const hasDiff = b.result?.kind === "diff";
  const fresh = b.tool === "Write" && !(hasDiff && !st.create);
  const content = String(argsOfBlock(b).content ?? "");
  const lines = splitLines(content);
  const count = hasDiff ? st.add : lines.length;
  const done = b.state === "done" || b.state === "warning";
  const head = fresh ? (
    <>
      Write: <Path path={st.file} />
      {content && ` - ${count} ${count === 1 ? "line" : "lines"}`}
    </>
  ) : (
    <>
      {b.tool}: <Path path={st.file} />
      {hasDiff && (
        <>
          {" "}
          [<span className="add">+{st.add}</span>/<span className="del">-{st.del}</span>]
        </>
      )}
    </>
  );
  return (
    <Frame state={b.state} head={head}>
      {b.state === "failed" ? (
        <Body>
          <Err id={b.key} text={b.result?.text ?? ""} />
        </Body>
      ) : fresh ? (
        lines.length > 0 && (
          <Body>
            <Code id={b.key} lines={lines} from={1} max={NEW_FILE} />
          </Body>
        )
      ) : (
        done &&
        hasDiff && (
          <Body>
            <Diff b={b} />
          </Body>
        )
      )}
    </Frame>
  );
}
