import { memo, type PointerEvent as ReactPointerEvent, useEffect, useRef, useState } from "react";
import { type Doc, drawPage, type PageLink, type Reading, readPage } from "../pdf.ts";
import { type Box, type Part, partAt } from "../pdfparts.ts";
import { findIn } from "../pdftalk.ts";
import Icon from "./Icon.tsx";

/** A pin where something was asked on the page. */
export type PinAt = { thread: string; n: number; box: Box; label: string; works: boolean };

const place = (b: Box, scale: number) => ({
  left: b.x * scale,
  top: b.y * scale,
  width: b.w * scale,
  height: b.h * scale,
});

const CLICK = 4; // a hand that moved less than this has clicked

/** One page: its picture, its words over it (to be selected), its links, and what the human does on it: the part under the
 *  mouse lights up, a click picks it, a drag from an empty spot picks an area, words that were selected can be asked about.
 *  All boxes are in points. */
function PdfPage(p: {
  doc: Doc;
  n: number;
  size: { w: number; h: number };
  scale: number;
  pins: readonly PinAt[];
  /** the part whose questions are open */
  lit: Box | null;
  words: string;
  /** which place of `words` on this page is the one stepped to; -1: none */
  hit: number;
  onPick: (n: number, part: Part) => void;
  onPin: (thread: string) => void;
  onLink: (to: NonNullable<PageLink["to"]>) => void;
}) {
  const { doc, n, size, scale, words } = p;
  const root = useRef<HTMLDivElement>(null);
  const picture = useRef<HTMLDivElement>(null);
  const layer = useRef<HTMLDivElement>(null);
  const [reading, setReading] = useState<Reading | null>(null);
  const [over, setOver] = useState<Part | null>(null);
  const [area, setArea] = useState<Box | null>(null);
  const [picked, setPicked] = useState<Part | null>(null); // the words selected
  const from = useRef<{ x: number; y: number; bare: boolean } | null>(null);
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
  // selected words go with the selection
  useEffect(() => {
    if (!picked) return;
    const gone = () => {
      if (getSelection()?.isCollapsed) setPicked(null);
    };
    document.addEventListener("selectionchange", gone);
    return () => document.removeEventListener("selectionchange", gone);
  }, [picked]);

  const at = (e: { clientX: number; clientY: number }) => {
    const r = root.current?.getBoundingClientRect();
    return { x: (e.clientX - (r?.left ?? 0)) / scale, y: (e.clientY - (r?.top ?? 0)) / scale };
  };
  const down = (e: ReactPointerEvent) => {
    if (e.button !== 0 || (e.target as Element).closest("button, a")) return;
    const start = at(e);
    const part = reading && partAt(reading.parts, start.x, start.y);
    // between two lines of a paragraph is no empty spot
    const bare = !(e.target as Element).closest(".textLayer span") && (!part || part.drawn);
    from.current = { ...start, bare };
    if (bare) e.preventDefault(); // no words are selected from an empty spot: an area is
  };
  const drawn = (e: { clientX: number; clientY: number }): Box | null => {
    const s = from.current;
    const to = at(e);
    if (!s?.bare || Math.hypot(to.x - s.x, to.y - s.y) * scale < CLICK) return null;
    const x = Math.max(0, Math.min(s.x, to.x));
    const y = Math.max(0, Math.min(s.y, to.y));
    return {
      x,
      y,
      w: Math.min(size.w, Math.max(s.x, to.x)) - x,
      h: Math.min(size.h, Math.max(s.y, to.y)) - y,
    };
  };
  const move = (e: ReactPointerEvent) => {
    if (from.current) {
      const box = drawn(e);
      if (box && !area) e.currentTarget.setPointerCapture(e.pointerId);
      return setArea(box);
    }
    const { x, y } = at(e);
    const next =
      reading && !(e.target as Element).closest("button, a") ? partAt(reading.parts, x, y) : null;
    if (next !== over) setOver(next);
  };
  const up = (e: ReactPointerEvent) => {
    const s = from.current;
    if (!s) return;
    const box = drawn(e);
    from.current = null;
    setArea(null);
    if (box) {
      if (box.w < 4 || box.h < 4) return;
      const inside = (reading?.pieces ?? []).filter(
        (w) =>
          w.x + w.w / 2 > box.x &&
          w.x + w.w / 2 < box.x + box.w &&
          w.y + w.h / 2 > box.y &&
          w.y + w.h / 2 < box.y + box.h,
      );
      return p.onPick(n, {
        ...box,
        text: inside.map((w) => w.text).join(" "),
        label: "Marked area",
        drawn: true,
      });
    }
    const chosen = getSelection();
    if (chosen && !chosen.isCollapsed && layer.current?.contains(chosen.anchorNode)) {
      const r = chosen.getRangeAt(0).getBoundingClientRect();
      const a = at({ clientX: r.left, clientY: r.top });
      const text = chosen.toString().replace(/\s+/g, " ").trim();
      if (text)
        setPicked({ ...a, w: r.width / scale, h: r.height / scale, text, label: "", drawn: false });
      return;
    }
    const to = at(e);
    if (Math.hypot(to.x - s.x, to.y - s.y) * scale >= CLICK) return;
    const part = reading && partAt(reading.parts, to.x, to.y);
    if (part) p.onPick(n, part);
  };
  const found = reading && words ? findIn(reading.pieces, words) : [];
  const { w, h } = size;
  return (
    <div
      ref={root}
      className={over && !area ? "pdf-page over" : "pdf-page"}
      data-page={n}
      style={
        {
          width: w * scale,
          height: h * scale,
          "--total-scale-factor": scale,
        } as React.CSSProperties
      }
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={() => {
        from.current = null;
        setArea(null);
      }}
      onPointerLeave={() => setOver(null)}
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
      {over && !area && !picked && <i className="pdf-over" style={place(over, scale)} />}
      {p.lit && <i className="pdf-lit" style={place(p.lit, scale)} />}
      {area && <i className="pdf-lit" style={place(area, scale)} />}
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
      {p.pins.map((pin) => (
        <button
          key={pin.thread}
          type="button"
          className={pin.works ? "cv-pin works" : "cv-pin"}
          style={{ left: (pin.box.x + pin.box.w) * scale, top: pin.box.y * scale }}
          title={`${pin.label}: what was asked`}
          aria-label={`Question ${pin.n}, on ${pin.label}`}
          onClick={() => p.onPin(pin.thread)}
        >
          {pin.n}
        </button>
      ))}
      {picked && (
        <button
          type="button"
          className="pdf-pick"
          style={{ left: picked.x * scale, top: (picked.y + picked.h) * scale + 6 }}
          onPointerDown={(e) => e.preventDefault()} // the words stay selected
          onClick={() => {
            getSelection()?.empty();
            setPicked(null);
            p.onPick(n, picked);
          }}
        >
          <Icon name="corner-down-right" /> Ask about these words
        </button>
      )}
    </div>
  );
}

export default memo(PdfPage);
