import type { PdfSpot } from "../../src/core/wire.ts";
import { RecentMap } from "./recent_map.ts";

export type ReadingPlace = {
  readonly position: number;
  readonly zoom: number | null;
  readonly open: PdfSpot | null;
};

const MAX_REMEMBERED_PDFS: number = 50;
const MAX_UNSENT_QUESTIONS: number = 50;

export const readingPlaces: RecentMap<ReadingPlace> = new RecentMap(MAX_REMEMBERED_PDFS);
export const unsentQuestions: RecentMap<string> = new RecentMap(MAX_UNSENT_QUESTIONS);
