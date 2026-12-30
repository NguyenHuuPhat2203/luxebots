export type Part = {
  what: string;
  selector: string;
  html: string;
  width: number;
  height: number;
  url: string;
};
export type PartNote = Part & { id: string; number: number; text: string };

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
