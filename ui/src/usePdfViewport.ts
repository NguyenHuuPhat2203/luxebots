import {
  type RefObject,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  PAGE_GAP_PX,
  type PageSize,
  type PageWindow,
  pageTops,
  pageWindow,
  positionAt,
  sameWindow,
  scrollTopOf,
} from "./pdf_spots.ts";

const MAX_FIT_SCALE: number = 1.5;
const MIN_SCALE: number = 0.2;
const MAX_SCALE: number = 6;
const SIDE_MARGIN_PX: number = 32;
const WHEEL_ZOOM_RATE: number = 0.002;

type ViewSize = { readonly width: number; readonly height: number };

export type PdfViewportOptions = {
  readonly host: HTMLDivElement | null;
  readonly sizes: readonly PageSize[];
  readonly zoom: number | null;
  readonly setZoom: (zoom: number | null) => void;
  readonly readingPosition: RefObject<number>;
};

export type ScrollTarget = {
  readonly page: number;
  readonly y?: number;
  readonly marginPx?: number;
};

export type PdfViewport = {
  readonly room: ViewSize;
  readonly scale: number;
  readonly tops: number[];
  readonly widest: number;
  readonly shown: PageWindow;
  readonly scrolled: () => void;
  readonly scrollToPage: (target: ScrollTarget) => void;
  readonly zoomBy: (factor: number) => void;
};

function useRoom(host: HTMLDivElement | null): ViewSize {
  const [room, setRoom] = useState<ViewSize>({ width: 0, height: 0 });
  useEffect(() => {
    if (!host) return;
    const observer = new ResizeObserver(() =>
      setRoom({ width: host.clientWidth, height: host.clientHeight }),
    );
    observer.observe(host);
    return (): void => observer.disconnect();
  }, [host]);
  return room;
}

function useZoomByWheel(host: HTMLDivElement | null, zoomBy: (factor: number) => void): void {
  const latestZoom = useRef(zoomBy);
  latestZoom.current = zoomBy;
  useEffect(() => {
    if (!host) return;
    const wheel = (event: WheelEvent): void => {
      if (!event.ctrlKey) return;
      event.preventDefault();
      latestZoom.current(Math.exp(-event.deltaY * WHEEL_ZOOM_RATE));
    };
    host.addEventListener("wheel", wheel, { passive: false });
    return (): void => host.removeEventListener("wheel", wheel);
  }, [host]);
}

type ScrollWindowOptions = {
  readonly host: HTMLDivElement | null;
  readonly tops: readonly number[];
  readonly room: ViewSize;
  readonly readingPosition: RefObject<number>;
};

type ScrollWindow = { readonly shown: PageWindow; readonly scrolled: () => void };

function useScrollWindow(options: ScrollWindowOptions): ScrollWindow {
  const { host, tops, room, readingPosition } = options;
  const pageCount = tops.length - 1;
  const [shown, setShown] = useState<PageWindow>({ page: 0, first: 0, last: 0 });
  const isRestoring = useRef(false);
  const show = useCallback((next: PageWindow): void => {
    setShown((current) => (sameWindow(current, next) ? current : next));
  }, []);
  const restore = useCallback((): void => {
    if (!host || pageCount === 0 || room.width === 0) return;
    isRestoring.current = true;
    host.scrollTop = scrollTopOf(tops, readingPosition.current);
  }, [host, tops, pageCount, room.width, readingPosition]);
  useLayoutEffect(() => restore(), [restore]);
  useLayoutEffect(() => {
    show(pageWindow(tops, host?.scrollTop ?? 0, room.height));
  }, [host, tops, room.height, show]);
  const scrolled = (): void => {
    if (!host) return;
    show(pageWindow(tops, host.scrollTop, room.height));
    if (isRestoring.current) {
      isRestoring.current = false;
      return;
    }
    readingPosition.current = positionAt(tops, host.scrollTop);
  };
  return { shown, scrolled };
}

export function usePdfViewport(options: PdfViewportOptions): PdfViewport {
  const { host, sizes, zoom, setZoom, readingPosition } = options;
  const room = useRoom(host);
  const widest = Math.max(1, ...sizes.map((size) => size.width));
  const fit = Math.min(MAX_FIT_SCALE, Math.max(MIN_SCALE, (room.width - SIDE_MARGIN_PX) / widest));
  const scale = zoom ?? fit;
  const tops = useMemo(() => pageTops(sizes, scale), [sizes, scale]);
  const { shown, scrolled } = useScrollWindow({ host, tops, room, readingPosition });
  const scrollToPage = useCallback(
    ({ page, y = 0, marginPx = 0 }: ScrollTarget): void =>
      host?.scrollTo({ top: tops[page - 1] + y * scale - PAGE_GAP_PX - marginPx }),
    [host, tops, scale],
  );
  const zoomBy = (factor: number): void =>
    setZoom(Math.min(MAX_SCALE, Math.max(MIN_SCALE, scale * factor)));
  useZoomByWheel(host, zoomBy);
  return { room, scale, tops, widest, shown, scrolled, scrollToPage, zoomBy };
}
