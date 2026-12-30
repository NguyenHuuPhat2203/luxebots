// What a table's page shows: pure, no React and no DOM, so node checks it (tests/ui/table_page.test.ts).

/** How many rows a page of a table has. */
export const PAGE = 100;
/** The most columns drawn; the rest are counted. */
export const WIDE = 100;

const NUMBER = /^\s*[-+]?(\d[\d,]*\.?\d*|\.\d+)([eE][-+]?\d+)?\s*%?\s*$/;

/** Which columns hold only numbers in `rows` (an empty cell says nothing): they are read by their right edge. */
export function numeric(
  columns: readonly string[],
  rows: readonly (readonly string[])[],
): boolean[] {
  return columns.map((_, i) => {
    const cells = rows.map((r) => r[i] ?? "").filter((c) => c.trim() !== "");
    return cells.length > 0 && cells.every((c) => NUMBER.test(c));
  });
}

/** The first row of the page that holds row `n` (counted from 1, as the human reads it), kept inside the table. */
export const pageOf = (n: number, total: number): number =>
  Math.floor((Math.min(Math.max(Math.round(n) || 1, 1), Math.max(total, 1)) - 1) / PAGE) * PAGE;

/** `src` as the file `from` names it (relative to its folder), as a path of the repo; null: it leads out of it, or to the web. */
export function beside(from: string, src: string): string | null {
  if (/^[a-z][a-z0-9+.-]*:|^[/\\]/i.test(src)) return null;
  const at = from.split("/").slice(0, -1);
  for (const part of decoded(src).split(/[/\\]/)) {
    if (part === "" || part === ".") continue;
    if (part !== "..") at.push(part);
    else if (at.pop() === undefined) return null;
  }
  return at.join("/");
}

/** `%20` read as the space it stands for; a stray `%` is itself. */
function decoded(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
