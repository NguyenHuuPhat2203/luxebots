import { splitLines } from "./blocks.ts";
import type { Row } from "./change_view.ts";

export type FileTreeNode = { name: string; path: string; kids: FileTreeNode[] | null };

const parentPath = (path: string): string => path.slice(0, Math.max(path.lastIndexOf("/"), 0));
const baseName = (path: string): string => path.slice(path.lastIndexOf("/") + 1);

export function treeOf(files: readonly string[]): FileTreeNode[] {
  const root: FileTreeNode = { name: "", path: "", kids: [] };
  const folders: Map<string, FileTreeNode> = new Map([["", root]]);
  const folder = (path: string): FileTreeNode => {
    const known: FileTreeNode | undefined = folders.get(path);
    if (known) return known;
    const node: FileTreeNode = { name: baseName(path), path, kids: [] };
    folder(parentPath(path)).kids?.push(node);
    folders.set(path, node);
    return node;
  };
  for (const path of files)
    folder(parentPath(path)).kids?.push({ name: baseName(path), path, kids: null });
  return ordered(root);
}

const fileRank = (node: FileTreeNode): number => Number(node.kids === null);

function ordered(node: FileTreeNode): FileTreeNode[] {
  return (node.kids ?? [])
    .map(joined)
    .sort(
      (left, right) =>
        fileRank(left) - fileRank(right) ||
        left.name.localeCompare(right.name, "en", { numeric: true }),
    );
}

function joined(node: FileTreeNode): FileTreeNode {
  let deepest: FileTreeNode = node;
  while (deepest.kids?.length === 1 && deepest.kids[0].kids)
    deepest = { ...deepest.kids[0], name: `${deepest.name}/${deepest.kids[0].name}` };
  return deepest.kids ? { ...deepest, kids: ordered(deepest) } : deepest;
}

export const parentFolders = (path: string): string[] =>
  path
    .split("/")
    .slice(0, -1)
    .map((_, index, parts) => parts.slice(0, index + 1).join("/"));

const MAX_SEARCH_HITS: number = 100;

export function searchFiles(files: readonly string[], query: string): string[] {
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
      kind: "context",
      text: ` ${line}`,
      side: "now",
      lineNumber: index + 1,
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
