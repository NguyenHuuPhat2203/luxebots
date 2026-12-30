import { useEffect, useRef, useState } from "react";
import { findIn } from "./pdf_questions.ts";
import { type LoadedPdf, readPage } from "./pdf_reader.ts";
import type { ScrollTarget } from "./usePdfViewport.ts";

const SEARCH_DELAY_MS: number = 250;
const HIT_MARGIN_PX: number = 80;

export type SearchHit = {
  readonly page: number;
  readonly indexOnPage: number;
  readonly y: number;
};

export type PdfSearch = {
  readonly query: string | null;
  readonly setQuery: (query: string | null) => void;
  readonly hits: SearchHit[];
  readonly currentHitIndex: number;
  readonly step: (offset: number) => void;
};

export type PdfSearchOptions = {
  readonly pdf: LoadedPdf | null;
  readonly pageCount: number;
  readonly scrollToPage: (target: ScrollTarget) => void;
};

type SearchRequest = {
  readonly pdf: LoadedPdf;
  readonly pageCount: number;
  readonly query: string;
  readonly isCancelled: () => boolean;
};

async function searchPages(request: SearchRequest): Promise<SearchHit[]> {
  const { pdf, pageCount, query, isCancelled } = request;
  const hits: SearchHit[] = [];
  for (let pageNumber = 1; pageNumber <= pageCount && !isCancelled(); pageNumber++) {
    const reading = await readPage(pdf, pageNumber).catch(() => null);
    for (const [indexOnPage, boxes] of findIn(reading?.pieces ?? [], query).entries())
      hits.push({ page: pageNumber, indexOnPage, y: boxes[0].y });
  }
  return hits;
}

export function usePdfSearch(options: PdfSearchOptions): PdfSearch {
  const { pdf, pageCount, scrollToPage } = options;
  const [query, setQuery] = useState<string | null>(null);
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [currentHitIndex, setCurrentHitIndex] = useState(0);
  const scrollToHit = useRef((_hit: SearchHit): void => undefined);
  scrollToHit.current = (hit: SearchHit): void =>
    scrollToPage({ page: hit.page, y: hit.y, marginPx: HIT_MARGIN_PX });
  useEffect(() => {
    if (!pdf || !query?.trim()) {
      setHits([]);
      return;
    }
    let isLeft = false;
    const look = async (): Promise<void> => {
      const found = await searchPages({ pdf, pageCount, query, isCancelled: () => isLeft });
      if (isLeft) return;
      setHits(found);
      setCurrentHitIndex(0);
      if (found[0]) scrollToHit.current(found[0]);
    };
    const delay = setTimeout(() => void look(), SEARCH_DELAY_MS);
    return (): void => {
      isLeft = true;
      clearTimeout(delay);
    };
  }, [pdf, pageCount, query]);
  const step = (offset: number): void => {
    if (hits.length === 0) return;
    const next = (currentHitIndex + offset + hits.length) % hits.length;
    setCurrentHitIndex(next);
    scrollToHit.current(hits[next]);
  };
  return { query, setQuery, hits, currentHitIndex, step };
}
