import { type RefObject, useEffect, useRef, useState } from "react";
import type { PdfSpot } from "../../src/core/wire.ts";
import { readingPlaces } from "./pdf_drafts.ts";

export type ReadingPlaceState = {
  readonly zoom: number | null;
  readonly setZoom: (zoom: number | null) => void;
  readonly open: PdfSpot | null;
  readonly setOpen: (open: PdfSpot | null) => void;
  readonly readingPosition: RefObject<number>;
};

export function useReadingPlace(key: string): ReadingPlaceState {
  const [zoom, setZoom] = useState(() => readingPlaces.get(key)?.zoom ?? null);
  const [open, setOpen] = useState(() => readingPlaces.get(key)?.open ?? null);
  const readingPosition = useRef(readingPlaces.get(key)?.position ?? 0);
  useEffect(() => {
    const keep = (): void =>
      readingPlaces.set(key, { position: readingPosition.current, zoom, open });
    keep();
    return keep;
  }, [key, zoom, open]);
  return { zoom, setZoom, open, setOpen, readingPosition };
}
