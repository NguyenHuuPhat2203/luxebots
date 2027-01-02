import {
  type CSSProperties,
  memo,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { type Box, type Part, partAt } from "../pdf_layout.ts";
import { findIn } from "../pdf_questions.ts";
import { type LoadedPdf, drawPage, type PageLink, type Reading, readPage } from "../pdf_reader.ts";
import type { PagePin, PageSize } from "../pdf_spots.ts";

const PIN_SIZE_PX: number = 28;
const PIN_GAP_PX: number = 2;
const PIN_MARGIN_PX: number = 6;
const PIN_MAX_LINE_DROP_POINTS: number = 8;

type PdfPageProps = {
  pdf: LoadedPdf;
  pageNumber: number;
  size: PageSize;
  scale: number;
  pins: readonly PagePin[];
  words: string;
  currentHitIndex: number;
  onPin: (thread: string) => void;
  onLink: (target: NonNullable<PageLink["destination"]>) => void;
};

type PlacedPin = { pin: PagePin; x: number; y: number };

const boxStyle = (box: Box, scale: number): CSSProperties => ({
  left: box.x * scale,
  top: box.y * scale,
  width: box.width * scale,
  height: box.height * scale,
});

function placePins(pins: readonly PagePin[], parts: readonly Part[], scale: number): PlacedPin[] {
  const placed: PlacedPin[] = [];
  for (const pin of pins) {
    const { box } = pin;
    const part = partAt(parts, box.x + box.width / 2, box.y + box.height / 2);
    const edge = Math.min(part?.x ?? box.x, box.x) * scale;
    let x = Math.max(PIN_SIZE_PX / 2, edge - PIN_SIZE_PX / 2 - PIN_MARGIN_PX);
    const y = (box.y + Math.min(box.height / 2, PIN_MAX_LINE_DROP_POINTS)) * scale;
    const isTaken = (): boolean =>
      placed.some((other) => Math.hypot(other.x - x, other.y - y) < PIN_SIZE_PX);
    while (x > PIN_SIZE_PX && isTaken()) x -= PIN_SIZE_PX + PIN_GAP_PX;
    placed.push({ pin, x, y });
  }
  return placed;
}

function useReading(pdf: LoadedPdf, pageNumber: number): Reading | null {
  const [reading, setReading] = useState<Reading | null>(null);
  useEffect(() => {
    let isLeft = false;
    readPage(pdf, pageNumber).then(
      (read) => isLeft || setReading(read),
      () => undefined,
    );
    return (): void => {
      isLeft = true;
    };
  }, [pdf, pageNumber]);
  return reading;
}

type PageLinksProps = { reading: Reading | null; scale: number; onLink: PdfPageProps["onLink"] };

function PageLinks({ reading, scale, onLink }: PageLinksProps): ReactNode {
  return reading?.links.map((link) =>
    link.url ? (
      <a
        key={`${link.x},${link.y}`}
        className="pdf-link"
        style={boxStyle(link, scale)}
        href={link.url}
        title={link.url}
        target="_blank"
        rel="noreferrer noopener"
      >
        <span className="screen-reader-only">{link.url}</span>
      </a>
    ) : (
      <button
        key={`${link.x},${link.y}`}
        type="button"
        className="pdf-link"
        style={boxStyle(link, scale)}
        aria-label="Go to what this refers to"
        onClick={(): void => {
          if (link.destination) onLink(link.destination);
        }}
      />
    ),
  );
}

type PagePinsProps = { placed: readonly PlacedPin[]; onPin: (thread: string) => void };

function PagePins({ placed, onPin }: PagePinsProps): ReactNode {
  return placed.map(({ pin, x, y }) => (
    <button
      key={pin.thread}
      type="button"
      className={pin.works ? "canvas-pin works" : "canvas-pin"}
      style={{ left: x, top: y }}
      title={`${pin.label}: what was asked`}
      aria-label={`Question ${pin.questionNumber}, on ${pin.label}`}
      onClick={(): void => onPin(pin.thread)}
    >
      {pin.questionNumber}
    </button>
  ));
}

function PdfPage(props: PdfPageProps): ReactNode {
  const { pdf, pageNumber, size, scale, pins, words, currentHitIndex, onPin, onLink } = props;
  const picture = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!picture.current || !layer.current) return;
    const drawing = drawPage(pdf, pageNumber, scale, picture.current, layer.current);
    return (): void => drawing.stop();
  }, [pdf, pageNumber, scale]);
  const reading = useReading(pdf, pageNumber);
  const found = useMemo(
    () => (reading && words ? findIn(reading.pieces, words) : []),
    [reading, words],
  );
  const placed = useMemo(
    () => placePins(pins, reading?.parts ?? [], scale),
    [pins, reading, scale],
  );
  const pageStyle = {
    width: size.width * scale,
    height: size.height * scale,
    "--total-scale-factor": scale,
  } as CSSProperties;
  return (
    <div className="pdf-page" data-page={pageNumber} style={pageStyle}>
      <div className="pdf-picture" ref={picture} />
      {found.map((boxes, hitIndex) =>
        boxes.map((box) => (
          <i
            key={`${box.x},${box.y}`}
            className={hitIndex === currentHitIndex ? "pdf-hit now" : "pdf-hit"}
            style={boxStyle(box, scale)}
          />
        )),
      )}
      <div className="textLayer" ref={layer} />
      <PageLinks reading={reading} scale={scale} onLink={onLink} />
      <PagePins placed={placed} onPin={onPin} />
    </div>
  );
}

export default memo(PdfPage);
