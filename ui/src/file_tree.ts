// What the Files pane shows: pure, no React and no DOM, so node checks it (tests/ui/file_tree.test.ts).
import type { Row } from "./change_view.ts";

/** A row of the tree: a folder (`kids`) or a file. Folders that hold nothing but one folder are one row (`src/main`). */
export type Node = { name: string; path: string; kids: Node[] | null };

/** The repo's paths as a tree: folders first, then by name, any case. */
export function treeOf(files: readonly string[]): Node[] {
  const root: Node = { name: "", path: "", kids: [] };
  const folders = new Map([["", root]]);
  const folder = (path: string): Node => {
    const known = folders.get(path);
    if (known) return known;
    const cut = path.lastIndexOf("/");
    const node: Node = { name: path.slice(cut + 1), path, kids: [] };
    folder(path.slice(0, Math.max(cut, 0))).kids?.push(node);
    folders.set(path, node);
    return node;
  };
  for (const path of files) {
    const cut = path.lastIndexOf("/");
    folder(path.slice(0, Math.max(cut, 0))).kids?.push({
      name: path.slice(cut + 1),
      path,
      kids: null,
    });
  }
  return ordered(root);
}

function ordered(node: Node): Node[] {
  return (node.kids ?? [])
    .map(joined)
    .sort(
      (a, b) =>
        Number(a.kids === null) - Number(b.kids === null) ||
        a.name.localeCompare(b.name, "en", { numeric: true }),
    );
}

/** A folder with the single folder it holds taken into its row, and so on down. */
function joined(node: Node): Node {
  let at = node;
  while (at.kids?.length === 1 && at.kids[0].kids)
    at = { ...at.kids[0], name: `${at.name}/${at.kids[0].name}` };
  return at.kids ? { ...at, kids: ordered(at) } : at;
}

/** The folders a path is in, the outermost first. */
export const above = (path: string): string[] =>
  path
    .split("/")
    .slice(0, -1)
    .map((_, i, all) => all.slice(0, i + 1).join("/"));

const HITS = 100;

/** The files whose path holds every word of `q`, any case: those whose name holds the first word come first, the
 *  shortest name before the others. */
export function found(files: readonly string[], q: string): string[] {
  const words = q.toLowerCase().split(/\s+/).filter(Boolean);
  const hits = files.filter((f) => words.every((w) => f.toLowerCase().includes(w)));
  const name = (f: string) => f.slice(f.lastIndexOf("/") + 1);
  const named = (f: string) => name(f).toLowerCase().includes(words[0]);
  return [
    ...hits.filter(named).sort((a, b) => name(a).length - name(b).length),
    ...hits.filter((f) => !named(f)),
  ].slice(0, HITS);
}

/** A file's lines as the rows a note stands on. */
export function rowsOf(text: string): Row[] {
  const lines = text.split(/\r?\n/);
  if (lines[lines.length - 1] === "") lines.pop(); // the end of the last line, not a line
  return lines.map((l, i) => ({ k: "ctx", t: ` ${l}`, side: "now", n: i + 1 }));
}

/** A file somebody opened, and the line they meant (none: its top), or the questions on a part of a PDF (`thread`). */
export type Spot = { file: string; line?: number; thread?: string };

/** What an agent names in code marks, read as a file of the repo: `src/a.ts`, `src/a.ts:12`, `a.ts:12-20`. A bare name with no
 *  line may be anything (`Math.floor`), so it is none; whether the file is there is not known here. */
export function fileRef(code: string): Spot | null {
  const m = /^((?:[^\s:*?"<>|/\\]+[/\\])*[^\s:*?"<>|/\\]*\.\w+)(?::(\d+)(?:[-:]\d+)?)?$/.exec(code);
  if (!m || !(m[2] || /[/\\]/.test(m[1]))) return null;
  const file = m[1].replaceAll("\\", "/").replace(/^\.\//, "");
  return m[2] ? { file, line: Number(m[2]) } : { file };
}
