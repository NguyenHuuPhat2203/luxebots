import { type ReactNode, useMemo, useRef } from "react";
import type { PdfSpot } from "../../../src/core/wire.ts";
import {
  askedThreads,
  marksIn,
  type PagePin,
  type PageSize,
  pinsByPage,
  talkStyle,
} from "../pdf_spots.ts";
import type { OpenedPdf } from "../usePdfDocument.ts";
import type { PdfJumps } from "../usePdfJumps.ts";
import type { PdfQuestions } from "../usePdfQuestions.ts";
import type { PdfSearch } from "../usePdfSearch.ts";
import type { PdfViewport } from "../usePdfViewport.ts";
import type { PdfChatPort } from "./PdfFile.tsx";
import PdfPage from "./PdfPage.tsx";
import PdfPicker from "./PdfPicker.tsx";
import PdfQuestionCard from "./PdfQuestionCard.tsx";
import type { PdfShower } from "./PdfTalk.tsx";

const NO_PINS: readonly PagePin[] = [];

type PdfPagesProps = {
  draftPrefix: string;
  opened: OpenedPdf;
  viewport: PdfViewport;
  host: HTMLDivElement | null;
  open: PdfSpot | null;
  setOpen: (open: PdfSpot | null) => void;
  questions: PdfQuestions;
  jumps: PdfJumps;
  search: PdfSearch;
  talk: PdfChatPort;
  takesParagraphs: boolean;
};

export default function PdfPages(props: PdfPagesProps): ReactNode {
  const { opened, viewport, host, open, setOpen, questions, jumps, search, talk } = props;
  const { pdf, sizes } = opened;
  const { scale, tops, room, widest, shown } = viewport;
  const contentWidth = Math.max(room.width, widest * scale + 32);
  const pageLeft = (size: PageSize): number => (contentWidth - size.width * scale) / 2;
  const lit = open ? marksIn(open, sizes) : [];
  const asked = useMemo(() => askedThreads(questions.threads, sizes), [questions.threads, sizes]);
  const previousPins = useRef<ReadonlyMap<number, readonly PagePin[]>>(new Map());
  const pins = useMemo(() => pinsByPage(asked, previousPins.current), [asked]);
  previousPins.current = pins;
  const currentHit = search.hits[search.currentHitIndex];
  const close = (): void => setOpen(null);
  const away = (): void => {
    setOpen(null);
    jumps.clearShownMarks();
  };
  const fresh = questions.fresh;
  const { showAnswerPage } = jumps;
  const answerPdf = useMemo(
    (): PdfShower => ({
      pages: sizes.length,
      show: (page: number, near: string[]): void => void showAnswerPage(page, near),
    }),
    [sizes.length, showAnswerPage],
  );
  return (
    <PdfPicker
      pdf={pdf}
      sizes={sizes}
      tops={tops}
      pageLeft={pageLeft}
      scale={scale}
      first={shown.first}
      last={shown.last}
      takesParagraphs={props.takesParagraphs}
      host={host}
      style={{ height: tops[sizes.length], width: contentWidth }}
      asked={asked}
      open={lit}
      onPick={questions.pick}
      onAway={away}
      shown={jumps.shownMarks}
    >
      {sizes.map((size, index) => {
        const pageNumber = index + 1;
        if (index < shown.first || index > shown.last) return null;
        return (
          <div
            key={pageNumber}
            className="pdf-slot"
            style={{ top: tops[index], left: pageLeft(size) }}
          >
            <PdfPage
              pdf={pdf}
              pageNumber={pageNumber}
              size={size}
              scale={scale}
              pins={pins.get(pageNumber) ?? NO_PINS}
              words={search.query ?? ""}
              currentHitIndex={currentHit?.page === pageNumber ? currentHit.indexOnPage : -1}
              onPin={questions.openThread}
              onLink={jumps.followLink}
            />
          </div>
        );
      })}
      {open && (
        <PdfQuestionCard
          key={open.thread}
          draftPrefix={props.draftPrefix}
          spot={open}
          asked={questions.current?.asked ?? []}
          talk={talk}
          pdf={answerPdf}
          onAsk={questions.ask}
          onClose={close}
          style={talkStyle({
            lit,
            handX: fresh?.thread === open.thread ? fresh.x : null,
            tops,
            pageLeft,
            sizes,
            scale,
            viewWidth: room.width,
            viewHeight: room.height,
            contentWidth,
          })}
        />
      )}
    </PdfPicker>
  );
}
