// What the Memory popover reads of a memory file: pure, no React and no DOM, so node checks it (tests/web/memory.test.ts).

/** What a memory file is about: its frontmatter's `description`, else its first line of text (without a heading's `#`s). */
export const about = (text: string) =>
  text.match(/^description:\s*(.+)$/m)?.[1] ??
  text
    .replace(/^---\r?\n[\s\S]*?\r?\n---\r?\n/, "")
    .split("\n")
    .find((l) => l.trim())
    ?.replace(/^#+\s*/, "") ??
  "";
