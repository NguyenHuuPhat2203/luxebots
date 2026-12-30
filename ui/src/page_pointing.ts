import type { Pic } from "./composer.ts";
import type { Part, PartNote } from "./page_part_notes.ts";

export type PageShot = { pic: Pic; ids: readonly string[] };
export type PointingDraft = { notes: PartNote[]; shots: PageShot[] };

export const EMPTY_DRAFT: PointingDraft = { notes: [], shots: [] };
const PICTURES_PER_MESSAGE = 4;

export const writtenNotes = (notes: readonly PartNote[]): PartNote[] =>
  notes.filter((note) => note.text.trim() !== "");

export function withPointedNote(draft: PointingDraft, part: Part, id: string): PointingDraft {
  const kept = writtenNotes(draft.notes);
  const number = Math.max(0, ...kept.map((note) => note.number)) + 1;
  return { ...draft, notes: [...kept, { ...part, id, number, text: "" }] };
}

export function withShot(draft: PointingDraft, shot: PageShot): PointingDraft {
  const stillNeeded = draft.shots.filter((old) => old.ids.some((id) => !shot.ids.includes(id)));
  return { ...draft, shots: [...stillNeeded, shot] };
}

export function picturesFor(draft: PointingDraft, notes: readonly PartNote[]): Pic[] {
  return draft.shots
    .filter((shot) => shot.ids.some((id) => notes.some((note) => note.id === id)))
    .slice(-PICTURES_PER_MESSAGE)
    .map((shot) => shot.pic);
}
