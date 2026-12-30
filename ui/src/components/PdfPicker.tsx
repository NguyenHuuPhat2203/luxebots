import {
  type CSSProperties,
  type ReactNode,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import { type Doc, readPage } from "../pdf_reader.ts";
import type { Box } from "../pdf_layout.ts";
import {
  type At,
  type PdfQuestionTarget,
  choiceOf,
  inOrder,
  type Mark,
  marksOf,
  type PdfPick,
  type Sheet,
  startAt,
  under,
  wordAt,
} from "../pdf_words.ts";

type Size = { w: number; h: number };
type Hand = { clientX: number; clientY: number };
/** A press of the button: where it was, and the word a drag from there begins at (null: it draws a box). */
type Press = { hand: Hand; page: number; x: number; y: number; word: At | null; drags: boolean };

const CLICK = 4; // a hand that moved less than this has clicked
const LEAST = 4; // points: a smaller box is a slip of the hand

/** The pages, and a clear layer over what the mouse is on, over what it goes over with the button held, over what is asked
 *  about now and over what was asked about. A click or the end of a drag picks. A drag from words picks words, also on to
 *  the next page; one from an empty spot, or from a picture, draws a box. */
export default function PdfPicker(p: {
  doc: Doc;
  sizes: readonly Size[];
  /** where each page starts, in pixels */
  tops: readonly number[];
  left: (s: Size) => number;
  scale: number;
  /** the pages shown, from 0 */
  first: number;
  last: number;
  /** the mouse takes whole paragraphs, not words */
  whole: boolean;
  host: HTMLElement | null;
  style: CSSProperties;
  asked: readonly (readonly Mark[])[];
  open: readonly Mark[];
  /** what an answer leads to */
  shown: readonly Mark[];
  /** `x`: where on its page the hand let go */
  onPick: (choice: PdfQuestionTarget, x: number) => void;
  /** a press on the pages: what is open there is done with */
  onAway: () => void;
  children: ReactNode;
}) {
  const { doc, sizes, tops, left, scale, first, last, whole, host } = p;
  const root = useRef<HTMLDivElement>(null);
  const [sheets] = useState(() => new Map<number, Sheet>()); // what the pages are made of, as they were read
  const [over, setOver] = useState<{ key: string; marks: Mark[]; words: boolean } | null>(null);
  const [held, setHeld] = useState<Mark[] | null>(null); // what a drag has gone over
  const press = useRef<Press | null>(null);
  const picked = useRef<PdfPick | Mark | null>(null);
  const hand = useRef<Hand>({ clientX: 0, clientY: 0 });
  const rolls = useRef<ReturnType<typeof setInterval>>(undefined);
  useEffect(() => {
    let gone = false;
    for (let n = Math.max(1, first + 1); n <= Math.min(sizes.length, last + 1); n++)
      readPage(doc, n).then(
        (r) => gone || sheets.set(n, r),
        () => {}, // a page that cannot be read can still be drawn on
      );
    return () => {
      gone = true;
    };
  }, [doc, first, last, sizes.length, sheets]);
  useEffect(() => () => clearInterval(rolls.current), []);

  const at = (e: Hand) => {
    const r = root.current?.getBoundingClientRect();
    const down = e.clientY - (r?.top ?? 0);
    const i = Math.max(
      0,
      tops.findLastIndex((t, n) => n < sizes.length && t <= down),
    );
    const s = sizes[i];
    const x = (e.clientX - (r?.left ?? 0) - left(s)) / scale;
    const y = (down - tops[i]) / scale;
    return { page: i + 1, x, y, on: x >= 0 && x <= s.w && y >= 0 && y <= s.h };
  };
  const other = (e: ReactPointerEvent) =>
    (e.target as Element).closest("button, a, .pdf-talk") !== null;

  const go = (e: Hand) => {
    const from = press.current;
    if (!from) return;
    const to = at(e);
    if (from.word) {
      const words = sheets.get(to.page)?.words ?? [];
      const i = wordAt(words, to.x, to.y);
      if (i < 0) return;
      picked.current = inOrder(from.word, { page: to.page, i });
      return setHeld(marksOf(sheets, picked.current));
    }
    const s = sizes[from.page - 1];
    // on another page the box ends at the edge of its own
    const y2 = to.page < from.page ? 0 : to.page > from.page ? s.h : to.y;
    const x = Math.max(0, Math.min(from.x, to.x));
    const y = Math.max(0, Math.min(from.y, y2));
    const box: Box = {
      x,
      y,
      w: Math.min(s.w, Math.max(from.x, to.x)) - x,
      h: Math.min(s.h, Math.max(from.y, y2)) - y,
    };
    picked.current = { page: from.page, box };
    setHeld([picked.current]);
  };
  const goes = useRef(go);
  goes.current = go;
  const end = () => {
    press.current = null;
    clearInterval(rolls.current);
    setHeld(null);
  };

  const down = (e: ReactPointerEvent) => {
    if (e.button !== 0 || other(e)) return;
    p.onAway();
    setOver(null);
    const { page, x, y, on } = at(e);
    if (!on) return;
    const sheet = sheets.get(page);
    const i = sheet ? startAt(sheet, x, y) : -1;
    const { clientX, clientY } = e;
    press.current = {
      hand: { clientX, clientY },
      page,
      x,
      y,
      word: i < 0 ? null : { page, i },
      drags: false,
    };
  };
  const move = (e: ReactPointerEvent) => {
    const from = press.current;
    if (from) {
      hand.current = { clientX: e.clientX, clientY: e.clientY };
      if (!from.drags) {
        if (Math.hypot(e.clientX - from.hand.clientX, e.clientY - from.hand.clientY) < CLICK)
          return;
        from.drags = true;
        picked.current = null;
        e.currentTarget.setPointerCapture(e.pointerId);
        // past the edge of what is shown, the pages roll on
        rolls.current = setInterval(() => {
          const r = host?.getBoundingClientRect();
          if (!host || !r) return;
          const y = hand.current.clientY;
          const by = y < r.top ? y - r.top : y > r.bottom ? y - r.bottom : 0;
          if (by === 0) return;
          host.scrollTop += Math.max(-40, Math.min(40, by));
          goes.current(hand.current);
        }, 30);
      }
      return go(e);
    }
    const { page, x, y, on } = at(e);
    const sheet = on && !other(e) ? sheets.get(page) : undefined;
    const pick = sheet ? under(sheet, page, x, y, whole) : null;
    const key = JSON.stringify(pick);
    if (key !== (over?.key ?? "null"))
      setOver(pick && { key, marks: marksOf(sheets, pick), words: "from" in pick });
  };
  const up = (e: ReactPointerEvent) => {
    const from = press.current;
    if (!from) return;
    const { drags } = from;
    end();
    const sheet = sheets.get(from.page);
    const pick = drags
      ? picked.current
      : sheet
        ? under(sheet, from.page, from.x, from.y, whole)
        : null;
    if (!pick) return;
    const x = at(e).x;
    if (!("box" in pick)) {
      const choice = choiceOf(sheets, pick);
      if (choice) p.onPick(choice, x);
      return;
    }
    const { page, box } = pick;
    if (box.w < LEAST || box.h < LEAST) return;
    const inside = (sheet?.words ?? []).filter((w) => {
      const [mx, my] = [w.x + w.w / 2, w.y + w.h / 2];
      return mx > box.x && mx < box.x + box.w && my > box.y && my < box.y + box.h;
    });
    const text = inside.map((w) => w.text).join(" ");
    const label = "Marked area";
    p.onPick({ page, box, marks: null, label, text, around: "", picture: box }, x);
  };

  const layer = (kind: string, marks: readonly Mark[], key?: string) => (
    <div key={key} className={`pdf-tint ${kind}`}>
      {marks.map(({ page, box: b }) =>
        sizes[page - 1] ? (
          <i
            key={`${page},${b.x},${b.y}`}
            style={{
              left: left(sizes[page - 1]) + b.x * scale,
              top: tops[page - 1] + b.y * scale,
              width: b.w * scale,
              height: b.h * scale,
            }}
          />
        ) : null,
      )}
    </div>
  );
  return (
    <div
      ref={root}
      className={over ? (over.words ? "pdf-all on-words" : "pdf-all on-part") : "pdf-all"}
      style={p.style}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={end}
      onPointerLeave={() => setOver(null)}
    >
      {p.children}
      {p.asked.map((marks, i) => layer("was", marks, `was ${i}`))}
      {layer("now", held ?? p.open)}
      {layer("now", p.shown)}
      {over && !held && layer("over", over.marks, over.key)}
    </div>
  );
}
