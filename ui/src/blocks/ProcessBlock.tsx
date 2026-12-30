import {
  argsOfBlock,
  type ToolBlock,
  clipRows,
  traceInput,
  splitLines,
  moreTail,
} from "../blocks.ts";
import { Err, Glyph, More, Plain, TreeLine, useExpand } from "./Frame";

const FOLD = 3; // output lines before the fold
const OPEN = 12;

/** The id of the shell or task a call is about. */
const processIdOf = (b: ToolBlock) => {
  const a = argsOfBlock(b);
  return String(a.task_id ?? a.shell_id ?? a.bash_id ?? a.id ?? "");
};

/** BashOutput and TaskOutput: no frame, `[i] Proc <id>`, the end of the output behind a rail (`| `). */
export function Proc({ b }: { b: ToolBlock }) {
  const { open, expand } = useExpand(b.key);
  const text = b.result?.text ?? "";
  const lines = splitLines(text);
  const total = traceInput(b.result).totalLines ?? lines.length;
  const { shown } = clipRows(lines, open ? OPEN : FOLD, "tail");
  const failed = b.state === "failed";
  return (
    <div className={`blk plain st-${b.state}`}>
      <div className="plain-head">
        <Glyph state={b.state === "done" || b.state === "warning" ? "info" : b.state} /> Proc{" "}
        {processIdOf(b)}
      </div>
      {failed ? (
        <Err id={b.key} text={text} indent />
      ) : (
        <>
          {shown.map((l, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: lines repeat; their place is their identity
            <TreeLine key={i} lead="| ">
              {l || " "}
            </TreeLine>
          ))}
          {total > shown.length && (
            <More text={moreTail(total - shown.length, shown.length, total)} onOpen={expand} />
          )}
        </>
      )}
    </div>
  );
}

/** KillShell and TaskStop: one line, `[#] Proc kill <id>`. */
export function Kill({ b }: { b: ToolBlock }) {
  return (
    <Plain state={b.state === "failed" ? "failed" : "stopped"} head={`Proc kill ${processIdOf(b)}`}>
      {b.state === "failed" && <Err id={b.key} text={b.result?.text ?? ""} indent />}
    </Plain>
  );
}
