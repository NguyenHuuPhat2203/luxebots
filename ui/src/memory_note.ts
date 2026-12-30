// What the Memory popover reads of a memory file: pure, no React and no DOM, so node checks it (tests/ui/memory_note.test.ts).

/** What a memory file is about: its frontmatter's `description`, else its first line of text (without a heading's `#`s). */
export const about = (text: string) =>
  text.match(/^description:\s*(.+)$/m)?.[1] ??
  text
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "")
    .split("\n")
    .find((l) => l.trim())
    ?.replace(/^#+\s*/, "") ??
  "";

/** One changed line of a note's version: added (`+`) or removed (`-`). */
export type DiffLine = { sign: "+" | "-"; text: string };

/**
 * The lines that differ between two versions of a note, in order (the longest common run of lines kept out);
 * null on a side is a note that was not there. Notes are a screen long, so the quadratic table stays small.
 */
export function lineDiff(before: string | null, after: string | null): DiffLine[] {
  const a = before === null || before === "" ? [] : before.split("\n");
  const b = after === null || after === "" ? [] : after.split("\n");
  // same[i][j]: how many lines the tails a[i..] and b[j..] share
  const same = Array.from({ length: a.length + 1 }, () => new Array<number>(b.length + 1).fill(0));
  for (let i = a.length - 1; i >= 0; i--)
    for (let j = b.length - 1; j >= 0; j--)
      same[i][j] =
        a[i] === b[j] ? same[i + 1][j + 1] + 1 : Math.max(same[i + 1][j], same[i][j + 1]);
  const out: DiffLine[] = [];
  let i = 0;
  let j = 0;
  while (i < a.length || j < b.length) {
    if (i < a.length && j < b.length && a[i] === b[j]) {
      i++;
      j++;
    } else if (j >= b.length || (i < a.length && same[i + 1][j] >= same[i][j + 1])) {
      out.push({ sign: "-", text: a[i++] });
    } else {
      out.push({ sign: "+", text: b[j++] });
    }
  }
  return out;
}
