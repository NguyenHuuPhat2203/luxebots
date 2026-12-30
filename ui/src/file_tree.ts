import { splitLines } from "./blocks.ts";
import type { Row } from "./change_view.ts";

export type Node = { name: string; path: string; kids: Node[] | null };

const parentPath = (path: string): string => path.slice(0, Math.max(path.lastIndexOf("/"), 0));
const baseName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

export function treeOf(files: readonly string[]): Node[] {
  const root: Node = { name: "", path: "", kids: [] };
  const folders: Map<string, Node> = new Map([["", root]]);
  const folder = (path: string): Node => {
    const known: Node | undefined = folders.get(path);
    if (known) return known;
    const node: Node = { name: baseName(path), path, kids: [] };
    folder(parentPath(path)).kids?.push(node);
    folders.set(path, node);
    return node;
  };
  for (const path of files)
    folder(parentPath(path)).kids?.push({ name: baseName(path), path, kids: null });
  return ordered(root);
}

const fileRank = (node: Node): number => Number(node.kids === null);

function ordered(node: Node): Node[] {
  return (node.kids ?? [])
    .map(joined)
    .sort(
      (left, right) =>
        fileRank(left) - fileRank(right) ||
        left.name.localeCompare(right.name, "en", { numeric: true }),
    );
}

function joined(node: Node): Node {
  let deepest: Node = node;
  while (deepest.kids?.length === 1 && deepest.kids[0].kids)
    deepest = { ...deepest.kids[0], name: `${deepest.name}/${deepest.kids[0].name}` };
  return deepest.kids ? { ...deepest, kids: ordered(deepest) } : deepest;
}

export const above = (path: string): string[] =>
  path
    .split("/")
    .slice(0, -1)
    .map((_, index, parts) => parts.slice(0, index + 1).join("/"));

const MAX_SEARCH_HITS: number = 100;

export function found(files: readonly string[], query: string): string[] {
  const words: string[] = query.toLowerCase().split(/\s+/).filter(Boolean);
  const hits: string[] = files.filter((file) =>
    words.every((word) => file.toLowerCase().includes(word)),
  );
  const isNamed = (file: string): boolean => baseName(file).toLowerCase().includes(words[0]);
  return [
    ...hits.filter(isNamed).sort((left, right) => baseName(left).length - baseName(right).length),
    ...hits.filter((file) => !isNamed(file)),
  ].slice(0, MAX_SEARCH_HITS);
}

export const rowsOf = (text: string): Row[] =>
  splitLines(text).map(
    (line: string, index: number): Row => ({
      k: "ctx",
      t: ` ${line}`,
      side: "now",
      n: index + 1,
    }),
  );

export type Spot = { file: string; line?: number; thread?: string };

export function fileRef(code: string): Spot | null {
  const match: RegExpExecArray | null =
    /^((?:[^\s:*?"<>|/\\]+[/\\])*[^\s:*?"<>|/\\]*\.\w+)(?::(\d+)(?:[-:]\d+)?)?$/.exec(code);
  if (!match || !(match[2] || /[/\\]/.test(match[1]))) return null;
  const file: string = match[1].replaceAll("\\", "/").replace(/^\.\//, "");
  return match[2] ? { file, line: Number(match[2]) } : { file };
}
