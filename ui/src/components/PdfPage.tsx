import { memo, useEffect, useRef, useState } from "react";
import { type Doc, drawPage, type PageLink, type Reading, readPage } from "../pdf_reader.ts";
import { type Box, partAt } from "../pdf_layout.ts";
import { findIn } from "../pdf_questions.ts";

/** A pin where something was asked on the page. `box`: the first line of it. */
export type PinAt = { thread: string; n: number; box: Box; label: string; works: boolean };

const place = (b: Box, scale: number) => ({
  left: b.x * scale,
  top: b.y * scale,
  width: b.w * scale,
  height: b.h * scale,
});

const PIN = 28; // pixels

/** One page: its picture, its words over it for a screen reader, the words searched for, its links and its pins. What the
 *  mouse does on it is `PdfPicker`'s. All boxes are in points. */
function PdfPage(p: {
  doc: Doc;
  n: number;
  size: { w: number; h: number };
  scale: number;
  pins: readonly PinAt[];
  words: string;
  /** which place of `words` on this page is the one stepped to; -1: none */
  hit: number;
  onPin: (thread: string) => void;
  onLink: (to: NonNullable<PageLink["to"]>) => void;
}) {
  const { doc, n, size, scale, words } = p;
  const picture = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const [reading, setReading] = useState<Reading | null>(null);
  useEffect(() => {
    if (!picture.current || !layer.current) return;
    const drawing = drawPage(doc, n, scale, picture.current, layer.current);
    return drawing.stop;
  }, [doc, n, scale]);
  useEffect(() => {
    let left = false;
    readPage(doc, n).then(
      (r) => left || setReading(r),
      () => {}, // a page that cannot be read can still be drawn on
    );
    return () => {
      left = true;
    };
  }, [doc, n]);
  const found = reading && words ? findIn(reading.pieces, words) : [];
  // a pin stands in the margin of its part, over no words; two on one line stand side by side
  const pins: { pin: PinAt; x: number; y: number }[] = [];
  for (const pin of p.pins) {
    const { box } = pin;
    const part = reading && partAt(reading.parts, box.x + box.w / 2, box.y + box.h / 2);
    let x = Math.max(PIN / 2, Math.min(part?.x ?? box.x, box.x) * scale - PIN / 2 - 6);
    const y = (box.y + Math.min(box.h / 2, 8)) * scale;
    while (x > PIN && pins.some((o) => Math.hypot(o.x - x, o.y - y) < PIN)) x -= PIN + 2;
    pins.push({ pin, x, y });
  }
  const { w, h } = size;
  return (
    <div
      className="pdf-page"
      data-page={n}
      style={
        {
          width: w * scale,
          height: h * scale,
          "--total-scale-factor": scale,
        } as React.CSSProperties
      }
    >
      <div className="pdf-picture" ref={picture} />
      {found.map((boxes, i) =>
        boxes.map((b) => (
          <i
            key={`${b.x},${b.y}`}
            className={i === p.hit ? "pdf-hit now" : "pdf-hit"}
            style={place(b, scale)}
          />
        )),
      )}
      <div className="textLayer" ref={layer} />
      {reading?.links.map((l) =>
        l.url ? (
          <a
            key={`${l.x},${l.y}`}
            className="pdf-link"
            style={place(l, scale)}
            href={l.url}
            title={l.url}
            target="_blank"
            rel="noreferrer noopener"
          >
            <span className="sr-only">{l.url}</span>
          </a>
        ) : (
          <button
            key={`${l.x},${l.y}`}
            type="button"
            className="pdf-link"
            style={place(l, scale)}
            aria-label="Go to what this refers to"
            onClick={() => l.to && p.onLink(l.to)}
          />
        ),
      )}
      {pins.map(({ pin, x, y }) => (
        <button
          key={pin.thread}
          type="button"
          className={pin.works ? "cv-pin works" : "cv-pin"}
          style={{ left: x, top: y }}
          title={`${pin.label}: what was asked`}
          aria-label={`Question ${pin.n}, on ${pin.label}`}
          onClick={() => p.onPin(pin.thread)}
        >
          {pin.n}
        </button>
      ))}
    </div>
  );
}

export default memo(PdfPage);
