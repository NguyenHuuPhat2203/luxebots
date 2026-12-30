import { type RefObject, useCallback, useState } from "react";
import { type LoadedPdf, type PageLink, placeOf, readPage } from "./pdf_reader.ts";
import { scrollTopOf } from "./pdf_spots.ts";
import { type Mark, marksOf, whereSaid } from "./pdf_words.ts";
import type { ScrollTarget } from "./usePdfViewport.ts";

const ANSWER_MARGIN_PX: number = 120;

export type PdfJumpsOptions = {
  readonly pdf: LoadedPdf | null;
  readonly host: HTMLDivElement | null;
  readonly tops: readonly number[];
  readonly readingPosition: RefObject<number>;
  readonly scrollToPage: (target: ScrollTarget) => void;
};

export type PdfJumps = {
  readonly returnPosition: number | null;
  readonly shownMarks: Mark[];
  readonly clearShownMarks: () => void;
  readonly followLink: (link: NonNullable<PageLink["destination"]>) => void;
  readonly showAnswerPage: (page: number, near: string[]) => Promise<void>;
  readonly goBack: () => void;
};

export function usePdfJumps(options: PdfJumpsOptions): PdfJumps {
  const { pdf, host, tops, readingPosition, scrollToPage } = options;
  const [returnPosition, setReturnPosition] = useState<number | null>(null);
  const [shownMarks, setShownMarks] = useState<Mark[]>([]);
  const jump = useCallback(
    (target: ScrollTarget): void => {
      const from = readingPosition.current;
      setReturnPosition((before) => before ?? from);
      scrollToPage(target);
    },
    [readingPosition, scrollToPage],
  );
  const followLink = useCallback(
    (link: NonNullable<PageLink["destination"]>): void => {
      if (!pdf) return;
      const jumpThere = (place: { page: number; y: number } | null): void => {
        if (place) jump({ page: place.page, y: place.y });
      };
      void placeOf(pdf, link).then(jumpThere, () => undefined);
    },
    [pdf, jump],
  );
  const showAnswerPage = useCallback(
    async (page: number, near: string[]): Promise<void> => {
      if (!pdf) return;
      const sheet = await readPage(pdf, page).catch(() => null);
      const place = sheet && near.flatMap((said) => whereSaid(sheet, page, said) ?? [])[0];
      const marks = sheet && place ? marksOf(new Map([[page, sheet]]), place) : [];
      setShownMarks(marks);
      const marginPx = marks.length > 0 ? ANSWER_MARGIN_PX : 0;
      jump({ page, y: marks[0]?.box.y ?? 0, marginPx });
    },
    [pdf, jump],
  );
  const goBack = (): void => {
    if (returnPosition === null) return;
    host?.scrollTo({ top: scrollTopOf(tops, returnPosition) });
    setReturnPosition(null);
    setShownMarks([]);
  };
  const clearShownMarks = useCallback((): void => setShownMarks([]), []);
  return { returnPosition, shownMarks, clearShownMarks, followLink, showAnswerPage, goBack };
}
