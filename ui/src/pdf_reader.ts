// pdf.js, Mozilla's reader of PDFs: large, so it is loaded with the first one. It draws the pages and gives their words.
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { Pic } from "./composer.ts";
import {
  type Box,
  drawingsOf,
  type Part,
  partsOf,
  type Piece,
  piecesOf,
  type PdfTextRun,
} from "./pdf_layout.ts";
import { lettersOf, type Word, wordsOf } from "./pdf_words.ts";

type Pdfjs = typeof import("pdfjs-dist");
export type Doc = import("pdfjs-dist").PDFDocumentProxy;
type Page = import("pdfjs-dist").PDFPageProxy;
type Viewport = ReturnType<Page["getViewport"]>;

let loading: Promise<Pdfjs> | null = null;
export function pdfjs(): Promise<Pdfjs> {
  loading ??= import("pdfjs-dist").then((m) => {
    m.GlobalWorkerOptions.workerSrc = workerUrl;
    return m;
  });
  loading.catch(() => {
    loading = null; // the next PDF asks again
  });
  return loading;
}

const EXTRAS = `${location.origin}/assets/pdfjs`; // fonts and character maps a PDF may leave out (vite.config.ts puts them there)

/** The PDF at `url`. `ask` is called when it wants a password, and again when that was wrong; `stop` gives it up. */
export async function openPdf(
  url: string,
  ask: (answer: (password: string) => void, wrong: boolean) => void,
): Promise<{ doc: Promise<Doc>; stop: () => void }> {
  const lib = await pdfjs();
  const task = lib.getDocument({
    url,
    cMapUrl: `${EXTRAS}/cmaps/`,
    standardFontDataUrl: `${EXTRAS}/standard_fonts/`,
    wasmUrl: `${EXTRAS}/wasm/`,
    iccUrl: `${EXTRAS}/iccs/`,
  });
  task.onPassword = (answer: (password: string) => void, reason: number) =>
    ask(answer, reason === lib.PasswordResponses.INCORRECT_PASSWORD);
  return { doc: task.promise, stop: () => void task.destroy() };
}

/** A link of a page: to an address, or to a place in the PDF. */
export type PageLink = Box & { url: string | null; to: string | unknown[] | null };
/** What a page is made of. */
export type Reading = { pieces: Piece[]; parts: Part[]; words: Word[]; links: PageLink[] };

const readings = new WeakMap<Doc, Map<number, Promise<Reading>>>();

/** The words, parts and links of page `n` (from 1), worked out once. */
export function readPage(doc: Doc, n: number): Promise<Reading> {
  let of = readings.get(doc);
  if (!of) {
    of = new Map();
    readings.set(doc, of);
  }
  let reading = of.get(n);
  if (!reading) {
    reading = read(doc, n);
    of.set(n, reading);
    reading.catch(() => of.delete(n));
  }
  return reading;
}

async function read(doc: Doc, n: number): Promise<Reading> {
  const [lib, page] = await Promise.all([pdfjs(), doc.getPage(n)]);
  const view = page.getViewport({ scale: 1 });
  const [words, steps, notes] = await Promise.all([
    page.getTextContent(),
    page.getOperatorList(),
    page.getAnnotations(),
  ]);
  const names = Object.fromEntries(Object.entries(lib.OPS).map(([name, op]) => [op, name]));
  const all = { x: 0, y: 0, w: view.width, h: view.height };
  const pieces = piecesOf(
    words.items.filter((i): i is typeof i & PdfTextRun => "str" in i),
    view.transform,
  );
  const drawn = steps.fnArray.map((op, i) => ({
    name: names[op] ?? "",
    args: steps.argsArray[i],
  }));
  const drawings = drawingsOf(drawn, view.transform, all, lib.OPS.endPath);
  const links = notes.flatMap((a): PageLink[] => {
    if (a.subtype !== "Link" || !(a.url || a.dest)) return [];
    const [x0, y0] = view.convertToViewportPoint(a.rect[0], a.rect[1]);
    const [x1, y1] = view.convertToViewportPoint(a.rect[2], a.rect[3]);
    const box = {
      x: Math.min(x0, x1),
      y: Math.min(y0, y1),
      w: Math.abs(x1 - x0),
      h: Math.abs(y1 - y0),
    };
    return [{ ...box, url: a.url ?? null, to: a.dest ?? null }];
  });
  const parts = partsOf(pieces, drawings, all);
  return { pieces, parts, words: wordsOf(pieces, parts, lettersOf(drawn)), links };
}

/** Where a link inside the PDF leads: its page (from 1) and how far down it, in points. */
export async function placeOf(
  doc: Doc,
  to: string | unknown[],
): Promise<{ page: number; y: number } | null> {
  const dest = typeof to === "string" ? await doc.getDestination(to) : to;
  if (!dest) return null;
  const [ref, kind, ...at] = dest as [unknown, { name: string }, ...unknown[]];
  const index = typeof ref === "number" ? ref : await doc.getPageIndex(ref as never);
  const top = kind?.name === "XYZ" ? at[1] : /^FitB?H$/.test(kind?.name) ? at[0] : null;
  if (typeof top !== "number") return { page: index + 1, y: 0 };
  const view = (await doc.getPage(index + 1)).getViewport({ scale: 1 });
  return { page: index + 1, y: Math.max(0, view.convertToViewportPoint(0, top)[1]) };
}

const MOST_PIXELS = 24_000_000;

/** Draws a part of the page on a new canvas, `scale` pixels to a point. `stop` gives up a drawing not finished. */
function draw(
  page: Page,
  box: Box,
  wanted: number,
): { canvas: HTMLCanvasElement; done: Promise<void>; stop: () => void } {
  const scale = Math.min(wanted, Math.sqrt(MOST_PIXELS / (box.w * box.h)));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(box.w * scale));
  canvas.height = Math.max(1, Math.round(box.h * scale));
  const viewport = page.getViewport({ scale, offsetX: -box.x * scale, offsetY: -box.y * scale });
  const task = page.render({ canvas, viewport });
  return { canvas, done: task.promise, stop: () => task.cancel() };
}

export type Drawing = { stop: () => void };

/** Page `n` drawn into `host` at `scale` with its words over it, to be selected; what was there stays until then. */
export function drawPage(
  doc: Doc,
  n: number,
  scale: number,
  host: HTMLElement,
  words: HTMLElement,
): Drawing {
  let stop = () => {};
  let left = false;
  const go = async () => {
    const [lib, page] = await Promise.all([pdfjs(), doc.getPage(n)]);
    if (left) return;
    const viewport: Viewport = page.getViewport({ scale });
    const all = page.getViewport({ scale: 1 });
    const pic = draw(page, { x: 0, y: 0, w: all.width, h: all.height }, scale * devicePixelRatio);
    stop = pic.stop;
    await pic.done;
    if (left) return;
    host.replaceChildren(pic.canvas);
    words.replaceChildren();
    const layer = new lib.TextLayer({
      textContentSource: await page.getTextContent(),
      container: words,
      viewport,
    });
    if (left) return;
    stop = () => layer.cancel();
    await layer.render();
  };
  go().catch((e: unknown) => {
    if (!left) console.error(e); // a page that cannot be drawn leaves the others alone
  });
  return {
    stop: () => {
      left = true;
      stop();
    },
  };
}

const SIDE = 1600; // the longest side of the picture a question carries, in pixels

/** A part of page `n` as a message carries it. */
export async function pictureOf(doc: Doc, n: number, box: Box, name: string): Promise<Pic> {
  const page = await doc.getPage(n);
  const edge = 4;
  const all = page.getViewport({ scale: 1 });
  const x = Math.max(0, box.x - edge);
  const y = Math.max(0, box.y - edge);
  const w = Math.min(all.width, box.x + box.w + edge) - x;
  const h = Math.min(all.height, box.y + box.h + edge) - y;
  const pic = draw(page, { x, y, w, h }, Math.min(3, SIDE / Math.max(w, h)));
  await pic.done;
  const url = pic.canvas.toDataURL("image/jpeg", 0.9);
  return { mediaType: "image/jpeg", data: url.slice(url.indexOf(",") + 1), name };
}
