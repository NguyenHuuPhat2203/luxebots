export const ROWS_PER_PAGE: number = 100;
export const MAX_COLUMNS: number = 100;

const NUMBER = /^\s*[-+]?(\d[\d,]*\.?\d*|\.\d+)([eE][-+]?\d+)?\s*%?\s*$/;

export function numericColumns(
  columns: readonly string[],
  rows: readonly (readonly string[])[],
): boolean[] {
  return columns.map((_, i) => {
    const cells = rows.map((row) => row[i] ?? "").filter((cell) => cell.trim() !== "");
    return cells.length > 0 && cells.every((cell) => NUMBER.test(cell));
  });
}

export const pageOf = (rowNumber: number, total: number): number => {
  const kept = Math.min(Math.max(Math.round(rowNumber) || 1, 1), Math.max(total, 1));
  return Math.floor((kept - 1) / ROWS_PER_PAGE) * ROWS_PER_PAGE;
};

export function resolveRelative(from: string, src: string): string | null {
  if (/^[a-z][a-z0-9+.-]*:|^[/\\]/i.test(src)) return null;
  const segments = from.split("/").slice(0, -1);
  for (const segment of decoded(src).split(/[/\\]/)) {
    if (segment === "" || segment === ".") continue;
    if (segment !== "..") segments.push(segment);
    else if (segments.pop() === undefined) return null;
  }
  return segments.join("/");
}

function decoded(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}
