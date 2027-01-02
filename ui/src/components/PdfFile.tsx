import {
  type ClipboardEvent as ReactClipboardEvent,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
  useRef,
  useState,
} from "react";
import type { ChannelMessage, PdfSpot, QueueView } from "../../../src/core/wire.ts";
import type { Pic } from "../composer.ts";
import type { Spot } from "../file_tree.ts";
import type { PageSize } from "../pdf_spots.ts";
import { type ReadingPlaceState, useReadingPlace } from "../useReadingPlace.ts";
import { type PdfDocument, usePdfDocument } from "../usePdfDocument.ts";
import { type PdfJumps, usePdfJumps } from "../usePdfJumps.ts";
import { type PdfQuestions, usePdfQuestions, useWantedThread } from "../usePdfQuestions.ts";
import { type PdfSearch, usePdfSearch } from "../usePdfSearch.ts";
import { type PdfViewport, usePdfViewport } from "../usePdfViewport.ts";
import { useStoredText } from "../useStored.ts";
import PdfFindBar from "./PdfFindBar.tsx";
import PdfFoot from "./PdfFoot.tsx";
import PdfLoading from "./PdfLoading.tsx";
import PdfPages from "./PdfPages.tsx";
import type { PdfChatState } from "./PdfTalk.tsx";
import PdfToolbar from "./PdfToolbar.tsx";
import "../styles/pdf.css";

const NO_SIZES: readonly PageSize[] = [];

export type PdfChatPort = PdfChatState & {
  messages: readonly ChannelMessage[];
  queue: QueueView | undefined;
  runs: boolean;
  ask: (text: string, images: Pic[], about: PdfSpot) => Promise<string>;
  next: () => void;
  show: () => void;
};

type PdfFileProps = {
  chat: string;
  file: string;
  openedAt: Spot | null;
  subscribe: (listener: (message: ChannelMessage) => void) => () => void;
  talk: PdfChatPort;
};

type KeysOptions = {
  open: PdfSpot | null;
  setOpen: (open: PdfSpot | null) => void;
  openSearch: () => void;
};

function rootHandlers({ open, setOpen, openSearch }: KeysOptions): {
  onCopy: (event: ReactClipboardEvent) => void;
  onKeyDown: (event: ReactKeyboardEvent) => void;
} {
  return {
    onCopy: (event: ReactClipboardEvent): void => {
      const field = event.target instanceof HTMLTextAreaElement ? event.target : null;
      const hasOwnChoice = field && field.selectionStart !== field.selectionEnd;
      if (!open?.quote || hasOwnChoice || !(getSelection()?.isCollapsed ?? true)) return;
      event.clipboardData.setData("text/plain", open.quote);
      event.preventDefault();
    },
    onKeyDown: (event: ReactKeyboardEvent): void => {
      if (event.key === "Escape" && open) {
        setOpen(null);
        return;
      }
      if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "f") {
        event.preventDefault();
        openSearch();
      }
    },
  };
}

type PdfTab = {
  place: ReadingPlaceState;
  loaded: PdfDocument;
  sizes: readonly PageSize[];
  viewport: PdfViewport;
  jumps: PdfJumps;
  questions: PdfQuestions;
  search: PdfSearch;
};

function usePdfTab(props: PdfFileProps, host: HTMLDivElement | null): PdfTab {
  const { chat, file, openedAt: wantedSpot, subscribe, talk } = props;
  const place = useReadingPlace(`${chat}|${file}`);
  const { open, setOpen, readingPosition } = place;
  const loaded = usePdfDocument({ chat, file, subscribe });
  const pdf = loaded.opened?.pdf ?? null;
  const sizes = loaded.opened?.sizes ?? NO_SIZES;
  const viewport = usePdfViewport({
    host,
    sizes,
    zoom: place.zoom,
    setZoom: place.setZoom,
    readingPosition,
  });
  const { scrollToPage, tops, room } = viewport;
  const jumps = usePdfJumps({ pdf, host, tops, readingPosition, scrollToPage });
  const questions = usePdfQuestions({ talk, file, pdf, sizes, open, setOpen });
  const isReady = pdf !== null && room.width !== 0;
  const { threads } = questions;
  useWantedThread({ wantedSpot, isReady, threads, sizes, setOpen, scrollToPage });
  const search = usePdfSearch({ pdf, pageCount: sizes.length, scrollToPage });
  return { place, loaded, sizes, viewport, jumps, questions, search };
}

type PdfRoot = RefObject<HTMLDivElement | null>;

export default function PdfFile(props: PdfFileProps): ReactNode {
  const { chat, file, talk } = props;
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [take, setTake] = useStoredText("pdf-over", "word");
  const root: PdfRoot = useRef<HTMLDivElement>(null);
  const tab = usePdfTab(props, host);
  const { place, loaded, sizes, viewport, jumps, questions, search } = tab;
  const { query, setQuery } = search;
  if (loaded.why || !loaded.opened) return <PdfLoading why={loaded.why} locked={loaded.locked} />;
  const openSearch = (): void => {
    setQuery(query ?? "");
    document.getElementById("pdf-find")?.focus();
  };
  const handlers = rootHandlers({ open: place.open, setOpen: place.setOpen, openSearch });
  return (
    <div className="pdf" ref={root} onCopy={handlers.onCopy} onKeyDown={handlers.onKeyDown}>
      <PdfToolbar
        chat={chat}
        file={file}
        pageCount={sizes.length}
        viewport={viewport}
        zoom={place.zoom}
        setZoom={place.setZoom}
        isSearching={query !== null}
        toggleSearch={(): void => setQuery(query === null ? "" : null)}
        root={root}
      />
      {query !== null && <PdfFindBar search={search} query={query} />}
      <div
        className="pdf-host"
        ref={setHost}
        onScroll={viewport.scrolled}
        tabIndex={0}
        role="document"
        aria-label={file}
      >
        <PdfPages
          draftPrefix={`${chat}|${file}`}
          opened={loaded.opened}
          viewport={viewport}
          host={host}
          open={place.open}
          setOpen={place.setOpen}
          questions={questions}
          jumps={jumps}
          search={search}
          talk={talk}
          takesParagraphs={take === "paragraph"}
        />
      </div>
      <PdfFoot jumps={jumps} take={take} setTake={setTake} />
    </div>
  );
}
