import { keyOfPlace } from "../place_key.ts";
import type { ReactNode } from "react";
import {
  argsOfBlock,
  type GrepFile,
  globPaths,
  grepTree,
  moreHead,
  splitLines,
  type ToolBlock,
  type TreeRow,
  targetOf,
  resultFacts,
  treeRows,
} from "../blocks.ts";
import { Path } from "../components/Path.tsx";
import { useExpand } from "./expansion.tsx";
import { ErrorLines, ExpandButton, joinWithDashes, KeptHead, Plain, TreeLine } from "./Frame.tsx";
import { useRel } from "./openers.ts";

const GREP_ROWS = { fold: 6, open: 24 };
const GLOB_ROWS = { fold: 8, open: 10_000 };

const plural = (count: number, one: string, many: string = `${one}s`): string =>
  `${count} ${count === 1 ? one : many}`;

type Groups = Parameters<typeof treeRows>[0];
type Found = { groups: Groups; matched: number };

function found(block: ToolBlock): Found {
  const text = block.result?.text ?? "";
  if (block.state === "failed") return { groups: [], matched: 0 };
  if (block.tool !== "Grep") {
    const groups = globPaths(text).map((path: string) => ({ text: path, rows: [] }));
    return { groups, matched: 0 };
  }
  const tree = grepTree(text);
  const matched = tree.reduce(
    (total: number, file: GrepFile): number => total + file.rows.length,
    0,
  );
  return { groups: tree.map((file: GrepFile) => ({ text: file.file, rows: file.rows })), matched };
}

function headParts(block: ToolBlock, where: string, { groups, matched }: Found): ReactNode[] {
  const facts = resultFacts(block.result);
  const isGrep = block.tool === "Grep";
  const args = argsOfBlock(block);
  const pattern = targetOf(block.tool, args) || block.use?.text.split("\n")[0] || "";
  const files = facts.files ?? groups.length;
  const hits = facts.matches ?? (matched || files);
  const hasStats = block.result && block.state !== "failed";
  const grepStats = [plural(hits, "match", "matches"), plural(files, "file")];
  const stats: string[] = [];
  if (hasStats) stats.push(...(isGrep ? grepStats : [plural(files, "file")]));
  if (hasStats && !isGrep && where) stats.push(`in ${where}`);
  return [
    <span key="q">
      {isGrep ? "Grep" : "Glob"}: {pattern}
      {isGrep && where && ` in ${where}`}
    </span>,
    ...stats,
  ];
}

type HiddenProps = { hidden: number; isOpen: boolean; onOpen: () => void };

function HiddenRows({ hidden, isOpen, onOpen }: HiddenProps): ReactNode {
  return (
    <TreeLine lead="'- ">
      {isOpen ? (
        <span className="block-dim">{moreHead(hidden, "rows")}</span>
      ) : (
        <ExpandButton text={moreHead(hidden, "rows")} onOpen={onOpen} />
      )}
    </TreeLine>
  );
}

export default function Search({ b: block }: { b: ToolBlock }): ReactNode {
  const { open, expand } = useExpand(block.key);
  const args = argsOfBlock(block);
  const rel = useRel();
  const where = typeof args.path === "string" && args.path ? rel(args.path) : "";
  const text = block.result?.text ?? "";
  const result = found(block);
  const limits = block.tool === "Grep" ? GREP_ROWS : GLOB_ROWS;
  const { rows, hidden } = treeRows(result.groups, open ? limits.open : limits.fold);
  const totalLines = resultFacts(block.result).totalLines;
  const lost = open && totalLines !== undefined ? totalLines - splitLines(text).length : 0;
  return (
    <Plain state={block.state} head={joinWithDashes(headParts(block, where, result))}>
      {block.state === "failed" && <ErrorLines id={block.key} text={text} indent />}
      {rows.map((row: TreeRow, index: number) => (
        <TreeLine key={keyOfPlace(index)} lead={row.lead}>
          {row.file ? <Path path={row.text} /> : `${row.line}: ${row.text}`}
        </TreeLine>
      ))}
      {hidden > 0 && <HiddenRows hidden={hidden} isOpen={open} onOpen={expand} />}
      <KeptHead lost={lost} />
    </Plain>
  );
}
