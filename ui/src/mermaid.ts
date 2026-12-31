import type mermaidDefault from "mermaid";
import { useEffect, useState } from "react";
import { loadsFromElsewhere, MAX_DIAGRAM_CHARS } from "./mermaid_flowchart.ts";

type Mermaid = typeof mermaidDefault;
let loading: Promise<Mermaid> | null = null;

const SYSTEM_FONT: string = '"Segoe UI", system-ui, sans-serif';
const OWN_WIDTH: { useMaxWidth: boolean } = { useMaxWidth: false };
const SECURITY_LEVEL_SANITIZING: "strict" = "strict";
const MAX_DIAGRAM_EDGES: number = 2_000;

function initialized(library: Mermaid): Mermaid {
  library.initialize({
    startOnLoad: false,
    securityLevel: SECURITY_LEVEL_SANITIZING,
    suppressErrorRendering: true,
    htmlLabels: false,
    maxTextSize: MAX_DIAGRAM_CHARS,
    maxEdges: MAX_DIAGRAM_EDGES,
    fontFamily: SYSTEM_FONT,
    theme: "base",
    themeVariables: {
      fontFamily: SYSTEM_FONT,
      background: "#ffffff",
      primaryColor: "#f3efe6",
      primaryTextColor: "#1d1a16",
      primaryBorderColor: "#8b8374",
      secondaryColor: "#e4efe6",
      tertiaryColor: "#faf8f3",
      lineColor: "#57514a",
      textColor: "#1d1a16",
    },
    er: OWN_WIDTH,
    class: OWN_WIDTH,
    flowchart: OWN_WIDTH,
    sequence: OWN_WIDTH,
    state: OWN_WIDTH,
  });
  return library;
}

function mermaid(): Promise<Mermaid> {
  loading ??= import("mermaid").then(({ default: library }): Mermaid => initialized(library));
  loading.catch((): void => {
    loading = null;
  });
  return loading;
}

function asPicture(svg: string): string {
  const element: SVGSVGElement | null = new DOMParser()
    .parseFromString(svg, "text/html")
    .querySelector("svg");
  const viewBox: string[] = element?.getAttribute("viewBox")?.split(/[\s,]+/) ?? [];
  if (!element || viewBox.length !== 4) throw new Error("Nothing was drawn.");
  element.setAttribute("width", viewBox[2]);
  element.setAttribute("height", viewBox[3]);
  element.style.maxWidth = "";
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(element))}`;
}

export type Drawn = {
  src: string;
  boxes: DrawnBox[];
  arrows: DrawnArrow[];
};
type DrawnArrow = { name: string; path: string; label: Box | null };
export type Box = { x: number; y: number; width: number; height: number };
export type DrawnBox = Box & { id: string };

const ARROW_STEP_PX: number = 12;

function boxWithin(element: Element, origin: DOMRect): Box {
  const rect: DOMRect = element.getBoundingClientRect();
  return {
    x: rect.left - origin.left,
    y: rect.top - origin.top,
    width: rect.width,
    height: rect.height,
  };
}

function boxesOf(svg: SVGSVGElement, origin: DOMRect): DrawnBox[] {
  return Array.from(svg.querySelectorAll("g.node[id]")).flatMap((node): DrawnBox[] => {
    const id: string | undefined = /flowchart-(.+)-\d+$/.exec(node.id)?.[1];
    return id ? [{ id, ...boxWithin(node, origin) }] : [];
  });
}

function sampledPath(path: SVGPathElement, matrix: DOMMatrix): string {
  const length: number = path.getTotalLength();
  const steps: number = Math.max(2, Math.ceil(length / ARROW_STEP_PX));
  const points: string[] = Array.from({ length: steps + 1 }, (_, index): string => {
    const point: DOMPoint = path.getPointAtLength((length * index) / steps).matrixTransform(matrix);
    return `${point.x.toFixed(1)},${point.y.toFixed(1)}`;
  });
  return `M${points.join("L")}`;
}

function arrowsOf(svg: SVGSVGElement, origin: DOMRect): DrawnArrow[] {
  const labels: Map<string | null, Element> = new Map(
    Array.from(svg.querySelectorAll(".edgeLabels [data-id]")).map((label) => [
      label.getAttribute("data-id"),
      label,
    ]),
  );
  return Array.from(svg.querySelectorAll<SVGPathElement>("path[data-id]")).flatMap(
    (path): DrawnArrow[] => {
      const name: string = path.getAttribute("data-id") ?? "";
      const matrix: DOMMatrix | null = path.getCTM();
      if (!matrix || !name.startsWith("L_")) return [];
      const label: Element | undefined = labels.get(name);
      return [
        {
          name,
          path: sampledPath(path, matrix),
          label: label?.textContent ? boxWithin(label, origin) : null,
        },
      ];
    },
  );
}

type Parts = Pick<Drawn, "boxes" | "arrows">;
const NO_PARTS: Parts = { boxes: [], arrows: [] };

function partsOf(sanitizedSvg: string): Parts {
  const host: HTMLDivElement = document.createElement("div");
  host.style.cssText = "position:fixed;left:0;top:0;visibility:hidden;pointer-events:none";
  host.innerHTML = sanitizedSvg;
  document.body.append(host);
  try {
    const svg: SVGSVGElement | null = host.querySelector("svg");
    if (!svg) return NO_PARTS;
    const origin: DOMRect = svg.getBoundingClientRect();
    return { boxes: boxesOf(svg, origin), arrows: arrowsOf(svg, origin) };
  } finally {
    host.remove();
  }
}

let nextMermaidId: number = 0;
async function draw(source: string): Promise<Drawn> {
  if (source.length > MAX_DIAGRAM_CHARS) {
    throw new Error("This diagram is too long to draw.");
  }
  if (loadsFromElsewhere(source)) {
    throw new Error("This diagram names a picture to load, so it is not drawn.");
  }
  const library: Mermaid = await mermaid();
  const { svg } = await library.render(`mermaid-${++nextMermaidId}`, source);
  return { src: asPicture(svg), ...(svg.includes("flowchart") ? partsOf(svg) : NO_PARTS) };
}

const MAX_CACHED_DIAGRAMS: number = 100;
type PromiseCache = Map<string, Promise<string>>;

function cached(cache: PromiseCache, url: string, make: () => Promise<string>): Promise<string> {
  const known: Promise<string> | undefined = cache.get(url);
  if (known) return known;
  const asked: Promise<string> = make();
  cache.set(url, asked);
  if (cache.size > MAX_CACHED_DIAGRAMS) cache.delete(cache.keys().next().value ?? url);
  asked.catch(() => cache.delete(url));
  return asked;
}

async function fetchSource(url: string): Promise<string> {
  const response: Response = await fetch(url);
  if (!response.ok) throw new Error("This diagram is no longer here.");
  return response.text();
}

const sourceByUrl: PromiseCache = new Map();
const sourceAt = (url: string): Promise<string> => cached(sourceByUrl, url, () => fetchSource(url));

const pictureByUrl: PromiseCache = new Map();
const pictureAt = (url: string): Promise<string> =>
  cached(pictureByUrl, url, async () => (await draw(await sourceAt(url))).src);

const errorText = (error: unknown): string =>
  error instanceof Error ? error.message : String(error);

type Loaded<T> = { url: string; value: T | null; why: string };

function useByUrl(
  url: string | null,
  load: (url: string) => Promise<string>,
): Loaded<string> | null {
  const [got, setGot] = useState<Loaded<string> | null>(null);
  useEffect((): (() => void) | undefined => {
    if (url === null) return undefined;
    let left: boolean = false;
    load(url).then(
      (value) => left || setGot({ url, value, why: "" }),
      (error: unknown) => left || setGot({ url, value: null, why: errorText(error) }),
    );
    return (): void => {
      left = true;
    };
  }, [url, load]);
  return got?.url === url ? got : null;
}

export function useSource(url: string | null): { text: string | null; why: string } {
  const got: Loaded<string> | null = useByUrl(url, sourceAt);
  return { text: got?.value ?? null, why: got?.why ?? "" };
}

export function useDrawn(url: string | null): { src: string | null; why: string } {
  const got: Loaded<string> | null = useByUrl(url, pictureAt);
  return { src: got?.value ?? null, why: got?.why ?? "" };
}

const REDRAW_DELAY_MS: number = 180;

type Drawing = { drawn: Drawn | null; source: string; why: string };

export function useDrawing(source: string | null): Drawing {
  const [got, setGot] = useState<Drawing>({ drawn: null, source: "", why: "" });
  const first: boolean = got.drawn === null;
  useEffect((): (() => void) | undefined => {
    if (source === null) return undefined;
    let left: boolean = false;
    const wait: ReturnType<typeof setTimeout> = setTimeout(
      () =>
        draw(source).then(
          (drawn) => left || setGot({ drawn, source, why: "" }),
          (error: unknown) => left || setGot((was) => ({ ...was, why: errorText(error) })),
        ),
      first ? 0 : REDRAW_DELAY_MS,
    );
    return (): void => {
      left = true;
      clearTimeout(wait);
    };
  }, [source, first]);
  return got;
}
