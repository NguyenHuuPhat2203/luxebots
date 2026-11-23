import {
  argsOfBlock,
  type Block,
  clip,
  inp,
  KEPT,
  linesOf,
  moreHead,
  paramsLine,
} from "../blocks.ts";
import { Err, Lines, More, Plain, TreeLine, useExpand } from "./Frame";

const RESULT = 4; // result lines before the fold

/** Any tool without a block of its own, an MCP tool too: no frame, its name, its arguments on one line (all of them,
 *  wrapped, once opened) and the first lines of what it answered. */
export default function Generic({ b }: { b: Block }) {
  const { open, expand } = useExpand(b.key);
  const params = paramsLine(argsOfBlock(b));
  const text = b.result?.text ?? "";
  const lines = linesOf(text);
  const shown = open ? lines : clip(lines, RESULT).shown;
  const lost = open ? (inp(b.result).total_lines ?? 0) - lines.length : 0;
  return (
    <Plain state={b.state} head={b.tool}>
      {params && (
        <TreeLine lead="'- " dim>
          {open ? (
            <span className="params open">{params}</span>
          ) : (
            <button type="button" className="row-toggle params" onClick={expand}>
              {params}
            </button>
          )}
        </TreeLine>
      )}
      {b.state === "failed" ? (
        <Err id={b.key} text={text} />
      ) : (
        <>
          <Lines lines={shown} cls="ln out" />
          {shown.length < lines.length && (
            <More text={moreHead(lines.length - shown.length)} onOpen={expand} />
          )}
          {lost > 0 && <div className="ln blk-dim">{KEPT.head(lost)}</div>}
        </>
      )}
    </Plain>
  );
}
