export type Part = {
  what: string;
  selector: string;
  html: string;
  width: number;
  height: number;
  url: string;
};
export type PartNote = Part & { id: string; number: number; text: string };

const MAX_WHAT_CHARS = 120;
const MAX_QUOTED_CHARS = 300;

const clipped = (text: string, limit: number): string => text.slice(0, limit).replace(/\s+/g, " ");

export function partFrom(answer: unknown, url: string): Part | null {
  if (typeof answer !== "object" || answer === null) return null;
  const { what, selector, html, width, height } = answer as Record<string, unknown>;
  if (typeof what !== "string" || typeof selector !== "string" || typeof html !== "string") {
    return null;
  }
  if (!(Number.isFinite(width) && Number.isFinite(height))) return null;
  return {
    what: clipped(what, MAX_WHAT_CHARS),
    selector: clipped(selector, MAX_QUOTED_CHARS),
    html: clipped(html, MAX_QUOTED_CHARS),
    width: width as number,
    height: height as number,
    url: clipped(url, MAX_QUOTED_CHARS),
  };
}

function noteText(note: PartNote, pageUrl: string): string {
  const elsewhere = note.url === pageUrl ? "" : `, on ${note.url}`;
  return [
    `${note.number}. ${note.what} (${note.selector}, ${note.width} × ${note.height} px)${elsewhere}`,
    `\`${note.html.replaceAll("`", "'").replace(/\s+/g, " ")}\``,
    ...note.text.trim().split("\n"),
  ].join("\n   ");
}

function numbersOnPictures(pictureCount: number): string {
  if (pictureCount === 0) return "";
  return ` The numbers are on the picture${pictureCount === 1 ? "" : "s"}.`;
}

export function partNotesText(notes: readonly PartNote[], pictureCount: number): string {
  const [first] = notes;
  const listed = notes.map((note) => noteText(note, first.url)).join("\n\n");
  return `My notes on the page ${first.url}.${numbersOnPictures(pictureCount)}\n\n${listed}`;
}
