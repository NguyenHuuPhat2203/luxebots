import type * as Pdfjs from "pdfjs-dist";
import type { PageViewport, PDFDocumentProxy, PDFPageProxy } from "pdfjs-dist";
import workerUrl from "pdfjs-dist/build/pdf.worker.min.mjs?url";
import type { Pic } from "./composer.ts";
import {
  type Box,
  drawingsOf,
  type Part,
  partsOf,
  type PdfTextRun,
  type Piece,
  piecesOf,
} from "./pdf_layout.ts";
import { lettersOf, type Word, wordsOf } from "./pdf_words.ts";

export type LoadedPdf = PDFDocumentProxy;
type PageReference = Parameters<LoadedPdf["getPageIndex"]>[0];

let loading: Promise<typeof Pdfjs> | null = null;
export function pdfjs(): Promise<typeof Pdfjs> {
  loading ??= import("pdfjs-dist").then((library) => {
    library.GlobalWorkerOptions.workerSrc = workerUrl;
    return library;
  });
  loading.catch(() => {
    loading = null;
  });
  return loading;
}

const PDFJS_ASSETS_URL = `${location.origin}/assets/pdfjs`;

export async function openPdf(
  url: string,
  ask: (answer: (password: string) => void, wrong: boolean) => void,
): Promise<{ doc: Promise<LoadedPdf>; stop: () => void }> {
  const library = await pdfjs();
  const task = library.getDocument({
    url,
    cMapUrl: `${PDFJS_ASSETS_URL}/cmaps/`,
    standardFontDataUrl: `${PDFJS_ASSETS_URL}/standard_fonts/`,
    wasmUrl: `${PDFJS_ASSETS_URL}/wasm/`,
    iccUrl: `${PDFJS_ASSETS_URL}/iccs/`,
  });
  task.onPassword = (answer: (password: string) => void, reason: number): void =>
    ask(answer, reason === library.PasswordResponses.INCORRECT_PASSWORD);
  return { doc: task.promise, stop: (): void => void task.destroy() };
}

export type PageLink = Box & { url: string | null; destination: string | unknown[] | null };
export type Reading = { pieces: Piece[]; parts: Part[]; words: Word[]; links: PageLink[] };

const readings = new WeakMap<LoadedPdf, Map<number, Promise<Reading>>>();

export function readPage(doc: LoadedPdf, pageNumber: number): Promise<Reading> {
  let pageReadings = readings.get(doc);
  if (!pageReadings) {
    pageReadings = new Map();
    readings.set(doc, pageReadings);
  }
  let reading = pageReadings.get(pageNumber);
  if (!reading) {
    reading = read(doc, pageNumber);
    pageReadings.set(pageNumber, reading);
    reading.catch(() => pageReadings.delete(pageNumber));
  }
  return reading;
}

type Annotation = {
  subtype?: string;
  url?: string;
  dest?: string | unknown[];
  rect: number[];
};

function linkOf(annotation: Annotation, view: PageViewport): PageLink | null {
  const { subtype, url, dest, rect } = annotation;
  if (subtype !== "Link" || !(url || dest)) return null;
  const [x0, y0] = view.convertToViewportPoint(rect[0], rect[1]);
  const [x1, y1] = view.convertToViewportPoint(rect[2], rect[3]);
  return {
    x: Math.min(x0, x1),
    y: Math.min(y0, y1),
    width: Math.abs(x1 - x0),
    height: Math.abs(y1 - y0),
    url: url ?? null,
    destination: dest ?? null,
  };
}

async function read(doc: LoadedPdf, pageNumber: number): Promise<Reading> {
  const [library, page] = await Promise.all([pdfjs(), doc.getPage(pageNumber)]);
  const view = page.getViewport({ scale: 1 });
  const [content, operators, annotations] = await Promise.all([
    page.getTextContent(),
    page.getOperatorList(),
    page.getAnnotations(),
  ]);
  const operatorNames = Object.fromEntries(
    Object.entries(library.OPS).map(([name, code]) => [code, name]),
  );
  const area = { x: 0, y: 0, width: view.width, height: view.height };
  const runs = content.items.filter((item): item is typeof item & PdfTextRun => "str" in item);
  const pieces = piecesOf(runs, view.transform);
  const steps = operators.fnArray.map((code, i) => ({
    name: operatorNames[code] ?? "",
    args: operators.argsArray[i],
  }));
  const drawings = drawingsOf(steps, view.transform, area, library.OPS.endPath);
  const links = annotations.flatMap((annotation: Annotation): PageLink[] => {
    const link = linkOf(annotation, view);
    return link ? [link] : [];
  });
  const parts = partsOf(pieces, drawings, area);
  return { pieces, parts, words: wordsOf(pieces, parts, lettersOf(steps)), links };
}

const isPageReference = (value: unknown): value is PageReference =>
  typeof value === "object" && value !== null && "num" in value && "gen" in value;

function pageIndexOf(doc: LoadedPdf, reference: unknown): number | Promise<number> {
  if (typeof reference === "number") return reference;
  if (!isPageReference(reference)) throw new Error("the link names no page");
  return doc.getPageIndex(reference);
}

type Destination = [reference: unknown, kind: { name: string }, ...numbers: unknown[]];

function topOf([, kind, ...numbers]: Destination): unknown {
  if (kind?.name === "XYZ") return numbers[1];
  return /^FitB?H$/.test(kind?.name) ? numbers[0] : null;
}

export async function placeOf(
  doc: LoadedPdf,
  target: string | unknown[],
): Promise<{ page: number; y: number } | null> {
  const destination = typeof target === "string" ? await doc.getDestination(target) : target;
  if (!destination) return null;
  const [reference] = destination;
  const index = await pageIndexOf(doc, reference);
  const top = topOf(destination as Destination);
  if (typeof top !== "number") return { page: index + 1, y: 0 };
  const view = (await doc.getPage(index + 1)).getViewport({ scale: 1 });
  return { page: index + 1, y: Math.max(0, view.convertToViewportPoint(0, top)[1]) };
}

const MAX_CANVAS_PIXELS = 24_000_000;

type CanvasDrawing = { canvas: HTMLCanvasElement; done: Promise<void>; stop: () => void };

function draw(page: PDFPageProxy, box: Box, wantedScale: number): CanvasDrawing {
  const scale = Math.min(wantedScale, Math.sqrt(MAX_CANVAS_PIXELS / (box.width * box.height)));
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, Math.round(box.width * scale));
  canvas.height = Math.max(1, Math.round(box.height * scale));
  const viewport = page.getViewport({ scale, offsetX: -box.x * scale, offsetY: -box.y * scale });
  const task = page.render({ canvas, viewport });
  return { canvas, done: task.promise, stop: (): void => task.cancel() };
}

export type Drawing = { stop: () => void };

type PageTarget = {
  doc: LoadedPdf;
  pageNumber: number;
  scale: number;
  host: HTMLElement;
  words: HTMLElement;
};

class PageDrawing implements Drawing {
  private isStopped = false;
  private cancel: () => void = () => {};
  private readonly target: PageTarget;

  constructor(target: PageTarget) {
    this.target = target;
    this.run().catch((error: unknown) => {
      if (!this.isStopped) console.error(error);
    });
  }

  stop(): void {
    this.isStopped = true;
    this.cancel();
  }

  private async run(): Promise<void> {
    const { doc, pageNumber, scale, host, words } = this.target;
    const [library, page] = await Promise.all([pdfjs(), doc.getPage(pageNumber)]);
    if (this.isStopped) return;
    const viewport = page.getViewport({ scale });
    const whole = page.getViewport({ scale: 1 });
    const area = { x: 0, y: 0, width: whole.width, height: whole.height };
    const picture = draw(page, area, scale * devicePixelRatio);
    this.cancel = picture.stop;
    await picture.done;
    if (this.isStopped) return;
    host.replaceChildren(picture.canvas);
    words.replaceChildren();
    const layer = new library.TextLayer({
      textContentSource: await page.getTextContent(),
      container: words,
      viewport,
    });
    if (this.isStopped) return;
    this.cancel = (): void => layer.cancel();
    await layer.render();
  }
}

export function drawPage(
  doc: LoadedPdf,
  pageNumber: number,
  scale: number,
  host: HTMLElement,
  words: HTMLElement,
): Drawing {
  return new PageDrawing({ doc, pageNumber, scale, host, words });
}

const QUESTION_PICTURE_MAX_PX = 1600;
const QUESTION_PICTURE_MARGIN_PT = 4;
const QUESTION_PICTURE_MAX_SCALE = 3;
const JPEG_QUALITY = 0.9;

export async function pictureOf(
  doc: LoadedPdf,
  pageNumber: number,
  box: Box,
  name: string,
): Promise<Pic> {
  const page = await doc.getPage(pageNumber);
  const whole = page.getViewport({ scale: 1 });
  const x = Math.max(0, box.x - QUESTION_PICTURE_MARGIN_PT);
  const y = Math.max(0, box.y - QUESTION_PICTURE_MARGIN_PT);
  const width = Math.min(whole.width, box.x + box.width + QUESTION_PICTURE_MARGIN_PT) - x;
  const height = Math.min(whole.height, box.y + box.height + QUESTION_PICTURE_MARGIN_PT) - y;
  const scale = Math.min(
    QUESTION_PICTURE_MAX_SCALE,
    QUESTION_PICTURE_MAX_PX / Math.max(width, height),
  );
  const picture = draw(page, { x, y, width, height }, scale);
  await picture.done;
  const url = picture.canvas.toDataURL("image/jpeg", JPEG_QUALITY);
  return { mediaType: "image/jpeg", data: url.slice(url.indexOf(",") + 1), name };
}
