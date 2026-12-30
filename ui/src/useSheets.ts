import { type RefObject, useEffect, useRef } from "react";
import { type LoadedPdf, readPage } from "./pdf_reader.ts";
import type { Sheet } from "./pdf_words.ts";

export type SheetsOptions = {
  readonly pdf: LoadedPdf;
  readonly first: number;
  readonly last: number;
  readonly pageCount: number;
};

export function useSheets(options: SheetsOptions): RefObject<Map<number, Sheet>> {
  const { pdf, first, last, pageCount } = options;
  const sheets = useRef(new Map<number, Sheet>());
  useEffect(() => {
    let isGone = false;
    const lastPage = Math.min(pageCount, last + 1);
    for (let pageNumber = Math.max(1, first + 1); pageNumber <= lastPage; pageNumber++)
      readPage(pdf, pageNumber).then(
        (reading) => isGone || sheets.current.set(pageNumber, reading),
        () => undefined,
      );
    return (): void => {
      isGone = true;
    };
  }, [pdf, first, last, pageCount]);
  return sheets;
}
