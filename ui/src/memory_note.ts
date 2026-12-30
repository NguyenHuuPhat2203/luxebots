export const about = (text: string): string =>
  text.match(/^description:\s*(.+)$/m)?.[1] ??
  text
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "")
    .split("\n")
    .find((line: string): string => line.trim())
    ?.replace(/^#+\s*/, "") ??
  "";

export type DiffLine = { sign: "+" | "-"; text: string };

const noteLines = (note: string | null): string[] => (note ? note.split("\n") : []);

function sharedTailLengths(before: readonly string[], after: readonly string[]): number[][] {
  const shared: number[][] = Array.from({ length: before.length + 1 }, (): number[] =>
    new Array<number>(after.length + 1).fill(0),
  );
  for (let i: number = before.length - 1; i >= 0; i--)
    for (let j: number = after.length - 1; j >= 0; j--)
      shared[i][j] =
        before[i] === after[j]
          ? shared[i + 1][j + 1] + 1
          : Math.max(shared[i + 1][j], shared[i][j + 1]);
  return shared;
}

export function lineDiff(before: string | null, after: string | null): DiffLine[] {
  const oldLines: string[] = noteLines(before);
  const newLines: string[] = noteLines(after);
  const shared: number[][] = sharedTailLengths(oldLines, newLines);
  const changes: DiffLine[] = [];
  let i: number = 0;
  let j: number = 0;
  while (i < oldLines.length || j < newLines.length) {
    if (i < oldLines.length && j < newLines.length && oldLines[i] === newLines[j]) {
      i++;
      j++;
    } else if (
      j >= newLines.length ||
      (i < oldLines.length && shared[i + 1][j] >= shared[i][j + 1])
    ) {
      changes.push({ sign: "-", text: oldLines[i++] });
    } else {
      changes.push({ sign: "+", text: newLines[j++] });
    }
  }
  return changes;
}
