import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import type { ChannelMessage, PdfSpot, QueueView } from "../../../src/core/wire.ts";
import { Loader, touches } from "../change_view.ts";
import type { Pic } from "../composer.ts";
import type { Spot } from "../file_tree.ts";
import { type Doc, openPdf, type PageLink, pictureOf, placeOf, readPage } from "../pdf_reader.ts";
import type { Box } from "../pdf_layout.ts";
import { findIn, labelOf, threadsOf } from "../pdf_questions.ts";
import { type PdfQuestionTarget, type Mark, marksOf, whereSaid } from "../pdf_words.ts";
import { fileAt, tagOf } from "../useFileText.ts";
import { useStoredText } from "../useStored.ts";
import Icon from "./Icon.tsx";
import PdfPage, { type PinAt } from "./PdfPage.tsx";
import PdfPicker from "./PdfPicker.tsx";
import PdfTalk, { type ChatState } from "./PdfTalk.tsx";
import "../styles/pdf.css";

/** What a PDF needs of the chat its questions go to. */
export type PdfChat = ChatState & {
  msgs: readonly ChannelMessage[];
  queue: QueueView | undefined;
  runs: boolean;
  /** sends a question about `about` -> why it was not taken, or "" */
  ask: (text: string, images: Pic[], about: PdfSpot) => Promise<string>;
  next: () => void;
  show: () => void;
};

type Size = { w: number; h: number };
/** Where the human was in a PDF: how far down (pages and a share of one), how large, which questions are open. */
type Seen = { at: number; zoom: number | null; open: PdfSpot | null };
const seen = new Map<string, Seen>();
/** What was typed about a place and not sent, by the PDF and the place. */
const typing = new Map<string, string>();

const GAP = 14; // between two pages
const CARD = 400; // the width of the questions
const FIT = 1.5; // a page no larger than this fits: longer lines are hard to read
const STEP = 1.25;
const QUOTE = 10_000; // the most characters of a choice, and of what stands around it, a question carries
const LINES = 400; // the most lines it marks

const boxOn = (s: Pick<PdfSpot, "box">, size: Size): Box => ({
  x: s.box[0] * size.w,
  y: s.box[1] * size.h,
  w: s.box[2] * size.w,
  h: s.box[3] * size.h,
});
const share = (n: number) => Math.min(1, Math.max(0, n));
const sharesOf = (b: Box, s: Size): PdfSpot["box"] =>
  [b.x / s.w, b.y / s.h, b.w / s.w, b.h / s.h].map((n) => Number(share(n).toFixed(4))) as [
    number,
    number,
    number,
    number,
  ];
/** Where what is asked about lies: the lines of its words, or its box. */
const marksIn = (s: PdfSpot, sizes: readonly Size[]): Mark[] =>
  (s.marks ?? [[s.page, ...s.box] as const]).flatMap(([page, ...box]) =>
    sizes[page - 1] ? [{ page, box: boxOn({ box }, sizes[page - 1]) }] : [],
  );
const placed = (s: PdfSpot) => [s.page, ...s.box, ...(s.marks ?? []).flat()];
/** The same words again, or the same part. */
const samePlace = (a: PdfSpot, b: PdfSpot) => {
  const [x, y] = [placed(a), placed(b)];
  return x.length === y.length && x.every((n, i) => Math.abs(n - y[i]) < 0.002);
};
const short = (text: string) => (text.length > QUOTE ? `${text.slice(0, QUOTE)}…` : text);

/** A PDF of the project, to read and to ask about: a click on a word, a paragraph, a figure, a table or a formula, or a drag
 *  over words, opens a field under it, and the answer of the chat's agent comes there. What was asked stays on the page as a
 *  numbered pin. It is a message
 *  of the chat like any other. The file is never written. */
export default function PdfFile(p: {
  chat: string;
  file: string;
  at: Spot | null;
  subscribe: (fn: (m: ChannelMessage) => void) => () => void;
  talk: PdfChat;
}) {
  const { chat, file, subscribe, talk } = p;
  const key = `${chat}|${file}`;
  const [tag, setTag] = useState<string | null>(null);
  const [why, setWhy] = useState("");
  const [doc, setDoc] = useState<{ doc: Doc; sizes: Size[] } | null>(null);
  const [locked, setLocked] = useState<{
    answer: (password: string) => void;
    wrong: boolean;
  } | null>(null);
  const [zoom, setZoom] = useState(() => seen.get(key)?.zoom ?? null); // null: as wide as there is room
  const [open, setOpen] = useState(() => seen.get(key)?.open ?? null);
  // the picture the question picked last carries, and where on its page the hand let go
  const [fresh, setFresh] = useState<{ thread: string; picture: Box; x: number } | null>(null);
  const [shown, setShown] = useState<Mark[]>([]); // what the page an answer named was opened for
  const [back, setBack] = useState<number | null>(null); // where the human was before a link led away, as `Seen.at`
  const [over, setOver] = useStoredText("pdf-over", "word"); // what the mouse takes: a "word" or the "paragraph"
  const [, typed] = useState(0);
  const [host, setHost] = useState<HTMLDivElement | null>(null);
  const [room, setRoom] = useState({ w: 0, h: 0 });
  const [top, setTop] = useState(0);
  const [find, setFind] = useState<string | null>(null); // null: the search is shut
  const [hits, setHits] = useState<{ page: number; i: number; y: number }[]>([]);
  const [hit, setHit] = useState(0);
  const root = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const l = new Loader<string>(
      () => tagOf(fileAt("picture", chat, file)),
      (now) => {
        setWhy("");
        setTag(now);
      },
      setWhy,
    );
    l.poke();
    const off = subscribe((m) => {
      if (touches(m, chat)) l.poke();
    });
    return () => {
      off();
      l.stop();
    };
  }, [chat, file, subscribe]);
  useEffect(() => {
    if (tag === null) return;
    let left = false;
    let stop = () => {};
    const go = async () => {
      const url = `${fileAt("picture", chat, file)}&v=${encodeURIComponent(tag)}`;
      const opened = await openPdf(url, (answer, wrong) => setLocked({ answer, wrong }));
      stop = opened.stop;
      if (left) return stop();
      const pdf = await opened.doc;
      const sizes: Size[] = [];
      for (let n = 1; n <= pdf.numPages; n++) {
        const v = (await pdf.getPage(n)).getViewport({ scale: 1 });
        sizes.push({ w: v.width, h: v.height });
      }
      if (left) return;
      setLocked(null);
      setDoc({ doc: pdf, sizes });
    };
    go().catch((e: unknown) => {
      if (!left) setWhy(`This PDF could not be opened: ${e instanceof Error ? e.message : e}`);
    });
    return () => {
      left = true;
      stop();
    };
  }, [tag, chat, file]);

  useEffect(() => {
    if (!host) return;
    const ro = new ResizeObserver(() => setRoom({ w: host.clientWidth, h: host.clientHeight }));
    ro.observe(host);
    return () => ro.disconnect();
  }, [host]);

  const sizes = doc?.sizes ?? [];
  const widest = Math.max(1, ...sizes.map((s) => s.w));
  const fit = Math.min(FIT, Math.max(0.2, (room.w - 32) / widest));
  const scale = zoom ?? fit;
  // where each page starts, in pixels
  const tops = useMemo(() => {
    const out = [GAP];
    for (const s of sizes) out.push(out[out.length - 1] + s.h * scale + GAP);
    return out;
  }, [sizes, scale]);
  const pageAt = (y: number) =>
    Math.max(
      0,
      tops.findLastIndex((t, i) => i < sizes.length && t <= y + 1),
    );
  const page = pageAt(top + room.h * 0.3);

  // the same place stays on screen when the size changes, and when the tab is picked again
  const stand = useRef(seen.get(key)?.at ?? 0);
  const moving = useRef(false);
  useLayoutEffect(() => {
    if (!host || sizes.length === 0 || room.w === 0) return;
    const i = Math.min(sizes.length - 1, Math.floor(stand.current));
    moving.current = true;
    host.scrollTop = tops[i] + (stand.current - i) * (tops[i + 1] - tops[i]) - GAP;
    setTop(host.scrollTop);
  }, [host, tops, sizes.length, room.w]);
  const scrolled = () => {
    if (!host) return;
    setTop(host.scrollTop);
    if (moving.current) {
      moving.current = false;
      return;
    }
    const y = host.scrollTop + GAP;
    const i = pageAt(y);
    stand.current = i + share((y - tops[i]) / (tops[i + 1] - tops[i]));
  };
  useEffect(() => {
    const keep = () => void seen.set(key, { at: stand.current, zoom, open });
    keep();
    return keep;
  }, [key, zoom, open]);

  /** Page `n` (from 1), `y` points down it, near the top of the view. */
  const go = useCallback(
    (n: number, y = 0, room_ = 0) => host?.scrollTo({ top: tops[n - 1] + y * scale - GAP - room_ }),
    [host, tops, scale],
  );
  /** Goes where a link leads; the way back is kept. */
  const lead = useCallback(
    (n: number, y: number, room_ = 0) => {
      const from = stand.current;
      setBack((was) => was ?? from);
      go(n, y, room_);
    },
    [go],
  );
  const size = (by: number) => setZoom(Math.min(6, Math.max(0.2, scale * by)));
  const sizing = useRef(size);
  sizing.current = size;
  useEffect(() => {
    if (!host) return;
    const wheel = (e: WheelEvent) => {
      if (!e.ctrlKey) return;
      e.preventDefault();
      sizing.current(Math.exp(-e.deltaY * 0.002));
    };
    host.addEventListener("wheel", wheel, { passive: false });
    return () => host.removeEventListener("wheel", wheel);
  }, [host]);

  const { msgs, queue, runs } = talk;
  const threads = useMemo(
    () => threadsOf(msgs, queue, chat, file, runs),
    [msgs, queue, chat, file, runs],
  );
  const current = open && threads.find((t) => t.spot.thread === open.thread);
  const pick = useCallback(
    (c: PdfQuestionTarget, x: number) => {
      const spot: PdfSpot = {
        thread: crypto.randomUUID(),
        file,
        page: c.page,
        box: sharesOf(c.box, sizes[c.page - 1]),
        label: labelOf(c.label, c.text, c.page),
        quote: short(c.text),
        ...(c.marks && {
          marks: c.marks
            .slice(0, LINES)
            .map((m) => [m.page, ...sharesOf(m.box, sizes[m.page - 1])] as const),
        }),
        ...(c.around && { around: short(c.around) }),
      };
      // the same place again opens what was asked there
      const same = threads.find((t) => samePlace(t.spot, spot))?.spot;
      setFresh({ thread: (same ?? spot).thread, picture: c.picture, x });
      setOpen(same ?? spot);
    },
    [sizes, threads, file],
  );
  const openThread = useCallback(
    (thread: string) => {
      const t = threads.find((x) => x.spot.thread === thread);
      if (t) setOpen(t.spot);
    },
    [threads],
  );
  const follow = useCallback(
    (to: NonNullable<PageLink["to"]>) => {
      if (doc)
        void placeOf(doc.doc, to).then(
          (at) => at && lead(at.page, at.y),
          () => {},
        );
    },
    [doc, lead],
  );
  const show = async (n: number, near: string[]) => {
    if (!doc) return;
    const sheet = await readPage(doc.doc, n).catch(() => null);
    const at = sheet && near.flatMap((said) => whereSaid(sheet, n, said) ?? [])[0];
    const marks = sheet && at ? marksOf(new Map([[n, sheet]]), at) : [];
    setShown(marks);
    lead(n, marks[0]?.box.y ?? 0, marks.length > 0 ? 120 : 0);
  };
  const goBack = () => {
    if (back === null) return;
    const i = Math.floor(back);
    host?.scrollTo({ top: tops[i] + (back - i) * (tops[i + 1] - tops[i]) - GAP });
    setBack(null);
    setShown([]);
  };
  const ask = async (text: string) => {
    if (!open || !doc) return "";
    const first = !current;
    let images: Pic[] = [];
    if (first) {
      const box = fresh?.thread === open.thread ? fresh.picture : boxOn(open, sizes[open.page - 1]);
      try {
        images = [await pictureOf(doc.doc, open.page, box, open.label)];
      } catch {
        return "The picture of this part could not be drawn, so nothing was sent.";
      }
    }
    const { around: _, ...again } = open;
    return talk.ask(text, images, first ? open : { ...again, quote: "" });
  };

  // a question picked in the chat: its part comes into view
  const wanted = p.at?.thread;
  const shownFor = useRef<Spot | null>(null);
  useEffect(() => {
    if (!wanted || !doc || room.w === 0 || shownFor.current === p.at) return;
    const t = threads.find((x) => x.spot.thread === wanted);
    if (!t) return;
    shownFor.current = p.at;
    setOpen(t.spot);
    go(t.spot.page, t.spot.box[1] * sizes[t.spot.page - 1].h, 40);
  }, [wanted, p.at, doc, room.w, threads, go, sizes]);

  // the search: every page is read
  // biome-ignore lint/correctness/useExhaustiveDependencies: another size is no new search
  useEffect(() => {
    if (!doc || !find?.trim()) return setHits([]);
    let left = false;
    const look = async () => {
      const all: { page: number; i: number; y: number }[] = [];
      for (let n = 1; n <= doc.sizes.length && !left; n++) {
        const r = await readPage(doc.doc, n).catch(() => null);
        for (const [i, boxes] of findIn(r?.pieces ?? [], find).entries())
          all.push({ page: n, i, y: boxes[0].y });
      }
      if (left) return;
      setHits(all);
      setHit(0);
      if (all[0]) go(all[0].page, all[0].y, 80);
    };
    const wait = setTimeout(() => void look(), 250);
    return () => {
      left = true;
      clearTimeout(wait);
    };
  }, [doc, find]);
  const step = (by: number) => {
    if (hits.length === 0) return;
    const next = (hit + by + hits.length) % hits.length;
    setHit(next);
    go(hits[next].page, hits[next].y, 80);
  };

  if (why || !doc)
    return (
      <div className="work-none fl-none" role="status">
        {why ||
          (locked ? (
            <form
              className="pdf-locked"
              onSubmit={(e) => {
                e.preventDefault();
                const said = new FormData(e.currentTarget).get("password");
                locked.answer(String(said ?? ""));
              }}
            >
              <label>
                {locked.wrong
                  ? "That password does not open it. Try again:"
                  : "This PDF needs a password:"}
                <input name="password" type="password" autoComplete="off" required />
              </label>
              <button type="submit">Open</button>
            </form>
          ) : (
            "Loading…"
          ))}
      </div>
    );

  const first = pageAt(top - room.h * 0.7);
  const last = pageAt(top + room.h * 1.7);
  const across = Math.max(room.w, widest * scale + 32);
  const left = (s: Size) => (across - s.w * scale) / 2;
  const lit = open ? marksIn(open, sizes) : [];
  /** Under what is asked about, where the hand let go. */
  const talkAt = () => {
    const end = lit.at(-1);
    if (!open || !end) return {};
    const width = Math.min(CARD, room.w - 24);
    const x = fresh?.thread === open.thread ? fresh.x : end.box.x + end.box.w / 2;
    const middle = left(sizes[end.page - 1]) + x * scale;
    return {
      left: Math.max(12, Math.min(middle - width / 2, across - width - 12)),
      top: tops[end.page - 1] + (end.box.y + end.box.h) * scale + 10,
      width,
      maxHeight: Math.max(260, room.h - 60) * 0.75,
    };
  };
  const asked = threads.map((t) => ({ ...t, marks: marksIn(t.spot, sizes) }));
  const pinsOf = (n: number): PinAt[] =>
    asked.flatMap((t, i) =>
      t.marks[0]?.page !== n
        ? []
        : [
            {
              thread: t.spot.thread,
              n: i + 1,
              box: t.marks[0].box,
              label: t.spot.label,
              works: t.asked.some((a) => a.state !== "done"),
            },
          ],
    );
  const draft = open ? `${key}|${placed(open).join()}` : "";
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Ctrl+F over the whole tab
    <div
      className="pdf"
      ref={root}
      onCopy={(e) => {
        // what is open is what a copy is of, unless some of the card's own text is chosen
        const field = e.target instanceof HTMLTextAreaElement ? e.target : null;
        const own = field && field.selectionStart !== field.selectionEnd;
        if (!open?.quote || own || !(getSelection()?.isCollapsed ?? true)) return;
        e.clipboardData.setData("text/plain", open.quote);
        e.preventDefault();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape" && open) return setOpen(null);
        if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "f") {
          e.preventDefault();
          setFind(find ?? "");
          document.getElementById("pdf-find")?.focus();
        }
      }}
    >
      <div className="cv-bar">
        <h2 title={file}>{file.slice(file.lastIndexOf("/") + 1)}</h2>
        <label className="pdf-at">
          <input
            key={page}
            defaultValue={page + 1}
            inputMode="numeric"
            aria-label="Page"
            onFocus={(e) => e.target.select()}
            onKeyDown={(e) => {
              if (e.key !== "Enter") return;
              const n = Math.round(Number(e.currentTarget.value));
              if (n >= 1 && n <= sizes.length) go(n);
            }}
          />
          of {sizes.length}
        </label>
        <button
          type="button"
          className="ib"
          title="Zoom out"
          aria-label="Zoom out"
          onClick={() => size(1 / STEP)}
        >
          <Icon name="minus" />
        </button>
        <button
          type="button"
          className="ghost"
          title="As wide as there is room"
          onClick={() => setZoom(null)}
        >
          {zoom === null ? "Fit" : `${Math.round(scale * 100)}%`}
        </button>
        <button
          type="button"
          className="ib"
          title="Zoom in"
          aria-label="Zoom in"
          onClick={() => size(STEP)}
        >
          <Icon name="plus" />
        </button>
        <button
          type="button"
          className="ib"
          title="Find in the PDF (Ctrl+F)"
          aria-label="Find in the PDF"
          aria-pressed={find !== null}
          onClick={() => setFind(find === null ? "" : null)}
        >
          <Icon name="search" />
        </button>
        <button
          type="button"
          className="ib"
          title="Full screen (Esc leaves it)"
          aria-label="Full screen"
          onClick={() =>
            void (document.fullscreenElement
              ? document.exitFullscreen()
              : root.current?.requestFullscreen())
          }
        >
          <Icon name="maximize" />
        </button>
        <a
          className="ib"
          href={fileAt("picture", chat, file)}
          download={file.slice(file.lastIndexOf("/") + 1)}
          title="Save the file"
          aria-label="Save the file"
        >
          <Icon name="download" />
        </a>
      </div>
      {find !== null && (
        <search className="pdf-find">
          <input
            id="pdf-find"
            // biome-ignore lint/a11y/noAutofocus: the human just asked for this field
            autoFocus
            value={find}
            placeholder="Find in the PDF"
            aria-label="Find in the PDF"
            onChange={(e) => setFind(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter") step(e.shiftKey ? -1 : 1);
              else if (e.key === "Escape") setFind(null);
              else return;
              e.preventDefault();
              e.stopPropagation();
            }}
          />
          <span role="status">
            {find.trim() === ""
              ? ""
              : hits.length === 0
                ? "Not found"
                : `${hit + 1} of ${hits.length}`}
          </span>
          <button
            type="button"
            className="ib"
            title="The one before (Shift+Enter)"
            aria-label="The one before"
            disabled={hits.length === 0}
            onClick={() => step(-1)}
          >
            <Icon name="arrow-up" />
          </button>
          <button
            type="button"
            className="ib"
            title="The next one (Enter)"
            aria-label="The next one"
            disabled={hits.length === 0}
            onClick={() => step(1)}
          >
            <Icon name="arrow-down" />
          </button>
          <button
            type="button"
            className="ib"
            title="Close (Esc)"
            aria-label="Close the search"
            onClick={() => setFind(null)}
          >
            <Icon name="x" />
          </button>
        </search>
      )}
      <div
        className="pdf-host"
        ref={setHost}
        onScroll={scrolled}
        // biome-ignore lint/a11y/noNoninteractiveTabindex: the keys that scroll it
        tabIndex={0}
        role="document"
        aria-label={file}
      >
        <PdfPicker
          doc={doc.doc}
          sizes={sizes}
          tops={tops}
          left={left}
          scale={scale}
          first={first}
          last={last}
          whole={over === "paragraph"}
          host={host}
          style={{ height: tops[sizes.length], width: across }}
          asked={asked.map((t) => t.marks)}
          open={lit}
          onPick={pick}
          onAway={() => {
            setOpen(null);
            setShown([]);
          }}
          shown={shown}
        >
          {sizes.map((s, i) =>
            i < first || i > last ? null : (
              // biome-ignore lint/suspicious/noArrayIndexKey: the pages of a PDF
              <div key={i} className="pdf-slot" style={{ top: tops[i], left: left(s) }}>
                <PdfPage
                  doc={doc.doc}
                  n={i + 1}
                  size={s}
                  scale={scale}
                  pins={pinsOf(i + 1)}
                  words={find ?? ""}
                  hit={hits[hit]?.page === i + 1 ? hits[hit].i : -1}
                  onPin={openThread}
                  onLink={follow}
                />
              </div>
            ),
          )}
          {open && (
            <PdfTalk
              key={open.thread}
              spot={open}
              asked={current?.asked ?? []}
              state={talk}
              typed={typing.get(draft) ?? ""}
              onTyped={(text) => {
                typing.set(draft, text);
                typed((n) => n + 1);
              }}
              onAsk={ask}
              pdf={{ pages: sizes.length, show: (n, near) => void show(n, near) }}
              onNext={talk.next}
              onChat={talk.show}
              onClose={() => setOpen(null)}
              style={talkAt()}
            />
          )}
        </PdfPicker>
      </div>
      <div className="pdf-foot">
        {back === null ? (
          <p>Click to ask about it, or hold the button and drag over the words you mean.</p>
        ) : (
          <button type="button" onClick={goBack}>
            <Icon name="chevron-left" /> Back to page {Math.floor(back) + 1}
          </button>
        )}
        <fieldset className="seg" aria-label="What the mouse takes">
          {(["word", "paragraph"] as const).map((o) => (
            <label key={o}>
              <input type="radio" checked={over === o} onChange={() => setOver(o)} />
              {o === "word" ? "Word" : "Paragraph"}
            </label>
          ))}
        </fieldset>
      </div>
    </div>
  );
}
