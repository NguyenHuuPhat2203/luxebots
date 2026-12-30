// Notes on the parts of a page in a web page tab: pure, no React and no DOM, so node checks it (tests/ui/page_part_notes.test.ts).
// What runs in the page itself is `overlay.ts`.

/** A part of a page the human clicked, as an agent finds it in the code. */
export type Part = {
  /** what it is, as a person says it: `button "Pay"` */
  what: string;
  selector: string;
  /** its opening tag */
  html: string;
  w: number;
  h: number;
  url: string;
};
/** A note on a part. `n` is its number for good: the pictures taken already show it. */
export type PartNote = Part & { id: string; n: number; text: string };

/** The notes as one message to the chat's developer; `pictures`: how many go with it, the numbers drawn on them. */
export function partNotesText(notes: readonly PartNote[], pictures: number): string {
  const [first] = notes;
  const said = notes.map((n) =>
    [
      `${n.n}. ${n.what} (${n.selector}, ${n.w} × ${n.h} px)${n.url === first.url ? "" : `, on ${n.url}`}`,
      `\`${n.html.replaceAll("`", "'").replace(/\s+/g, " ")}\``,
      ...n.text.trim().split("\n"),
    ].join("\n   "),
  );
  const where =
    pictures === 0 ? "" : ` The numbers are on the picture${pictures === 1 ? "" : "s"}.`;
  return `My notes on the page ${first.url}.${where}\n\n${said.join("\n\n")}`;
}
