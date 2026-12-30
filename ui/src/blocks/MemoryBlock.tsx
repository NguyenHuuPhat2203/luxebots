import {
  argsOfBlock,
  type ToolBlock,
  clipRows,
  foundCount,
  splitLines,
  moreHead,
  unbullet,
} from "../blocks.ts";
import { Err, Lines, More, Plain, TreeLine, useExpand } from "./Frame";

const RECALL = 8; // facts before the fold
const NOTE = 3; // lines of a remember or forget before the fold

const clipText = (s: string, n = 60) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);
const strings = (v: unknown) => (Array.isArray(v) ? v.filter((x) => typeof x === "string") : []);

/** The harness's memory tools (`recall`, `remember`, `forget`): no frame, `mem Recall: query - 3 found`, the facts under
 *  it (8 rows), or what a remember or forget answered (3 lines). */
export default function Memory({ b }: { b: ToolBlock }) {
  const { open, expand } = useExpand(b.key);
  const args = argsOfBlock(b);
  const text = b.result?.text ?? "";
  const bad = b.state === "failed" || /^error:/i.test(text.trim());
  const lines = splitLines(text).map(unbullet);
  const recall = b.tool === "recall";
  const cap = recall ? RECALL : NOTE;
  const shown = open ? lines : clipRows(lines, cap).shown;
  const about = strings(args.about).join(", ");
  let head: string;
  if (recall) {
    const q = [typeof args.query === "string" ? args.query : "", about].filter(Boolean).join(" ");
    head = [`Recall: ${q}`, b.result && !bad ? `${foundCount(text)} found` : ""]
      .filter(Boolean)
      .join(" - ");
  } else if (b.tool === "remember") {
    head = `Remember: ${clipText(about || String(args.text ?? ""))}`;
  } else head = `Forget ${args.id ?? ""}`;
  return (
    <Plain state={bad ? "failed" : b.state} head={head}>
      {bad ? (
        <Err id={b.key} text={text} indent />
      ) : recall && foundCount(text) > 0 ? (
        <>
          {shown.map((l, i) => (
            <TreeLine
              // biome-ignore lint/suspicious/noArrayIndexKey: facts repeat; their place is their identity
              key={i}
              lead={i === shown.length - 1 && shown.length === lines.length ? "'- " : "|- "}
            >
              {l}
            </TreeLine>
          ))}
          {shown.length < lines.length && (
            <More text={moreHead(lines.length - shown.length, "facts")} onOpen={expand} />
          )}
        </>
      ) : (
        !recall && (
          <>
            <Lines lines={shown} cls="ln blk-dim" />
            {shown.length < lines.length && (
              <More text={moreHead(lines.length - shown.length)} onOpen={expand} />
            )}
          </>
        )
      )}
    </Plain>
  );
}
