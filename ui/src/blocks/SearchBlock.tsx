import {
  argsOfBlock,
  type ToolBlock,
  globPaths,
  grepTree,
  traceInput,
  KEPT,
  splitLines,
  moreHead,
  target,
  treeRows,
} from "../blocks.ts";
import { dash, Err, More, Path, Plain, TreeLine, useExpand, useRel } from "./Frame";

const GREP = { fold: 6, open: 24 }; // tree rows
const GLOB = { fold: 8, open: 10_000 };
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;

/** Grep and Glob: no frame, a status line (`[/] Grep: pattern in path - 5 matches - 3 files`) and a tree under it, the
 *  files and, under each, the lines that hit; Glob has the paths alone. */
export default function Search({ b }: { b: ToolBlock }) {
  const { open, expand } = useExpand(b.key);
  const args = argsOfBlock(b);
  const r = traceInput(b.result);
  const grep = b.tool === "Grep";
  const what = target(b.tool, args) || b.use?.text.split("\n")[0] || "";
  const rel = useRel();
  const where = typeof args.path === "string" && args.path ? rel(args.path) : "";
  const text = b.result?.text ?? "";
  const failed = b.state === "failed";
  const tree = grep && !failed ? grepTree(text) : [];
  const paths = !grep && !failed ? globPaths(text) : [];
  const groups = grep
    ? tree.map((f) => ({ text: f.file, rows: f.rows }))
    : paths.map((p) => ({ text: p, rows: [] }));
  const cap = grep ? GREP : GLOB;
  const { rows, hidden } = treeRows(groups, open ? cap.open : cap.fold);
  const files = r.files ?? groups.length;
  const hits = r.matches ?? (tree.reduce((n, f) => n + f.rows.length, 0) || files);
  const stats =
    !b.result || failed
      ? []
      : grep
        ? [plural(hits, "match", "matches"), plural(files, "file")]
        : [plural(files, "file")];
  const parts = [
    <span key="q">
      {grep ? "Grep" : "Glob"}: {what}
      {grep && where && ` in ${where}`}
    </span>,
    ...stats,
    ...(!grep && where && b.result && !failed ? [`in ${where}`] : []),
  ];
  const lost = open && r.totalLines !== undefined ? r.totalLines - splitLines(text).length : 0;
  return (
    <Plain state={b.state} head={dash(parts)}>
      {failed && <Err id={b.key} text={text} indent />}
      {rows.map((row, i) => (
        // biome-ignore lint/suspicious/noArrayIndexKey: rows repeat (the same line in two files); their place is their identity
        <TreeLine key={i} lead={row.lead}>
          {row.file ? <Path path={row.text} /> : `${row.line}: ${row.text}`}
        </TreeLine>
      ))}
      {hidden > 0 && (
        <TreeLine lead="'- ">
          {open ? (
            <span className="blk-dim">{moreHead(hidden, "rows")}</span>
          ) : (
            <More text={moreHead(hidden, "rows")} onOpen={expand} />
          )}
        </TreeLine>
      )}
      {lost > 0 && <div className="ln blk-dim">{KEPT.head(lost)}</div>}
    </Plain>
  );
}
