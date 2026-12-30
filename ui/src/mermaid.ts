// Mermaid, which draws the diagrams: large, so it is loaded with the first one.
import { useEffect, useState } from "react";

type Mermaid = typeof import("mermaid")["default"];
let loading: Promise<Mermaid> | null = null;

const FONT = '"Segoe UI", system-ui, sans-serif'; // a picture has the system's fonts only
const full = { useMaxWidth: false };

function mermaid(): Promise<Mermaid> {
  loading ??= import("mermaid").then(({ default: m }) => {
    m.initialize({
      startOnLoad: false,
      securityLevel: "strict",
      suppressErrorRendering: true, // it throws, instead of drawing a bomb
      htmlLabels: false, // a picture that holds HTML cannot be drawn on a canvas, where the notes' numbers go
      maxTextSize: 500_000,
      maxEdges: 2_000,
      fontFamily: FONT,
      theme: "base",
      themeVariables: {
        fontFamily: FONT,
        background: "#ffffff",
        primaryColor: "#f3efe6",
        primaryTextColor: "#1d1a16",
        primaryBorderColor: "#8b8374",
        secondaryColor: "#e4efe6",
        tertiaryColor: "#faf8f3",
        lineColor: "#57514a",
        textColor: "#1d1a16",
      },
      er: full,
      class: full,
      flowchart: full,
      sequence: full,
      state: full,
    });
    return m;
  });
  loading.catch(() => {
    loading = null; // the next diagram asks again
  });
  return loading;
}

/** Mermaid's SVG as an `<img>` needs it: with a size of its own. */
function asPicture(svg: string): string {
  const el = new DOMParser().parseFromString(svg, "text/html").querySelector("svg");
  const box = el?.getAttribute("viewBox")?.split(/[\s,]+/) ?? [];
  if (!el || box.length !== 4) throw new Error("Nothing was drawn.");
  el.setAttribute("width", box[2]);
  el.setAttribute("height", box[3]);
  el.style.maxWidth = "";
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(new XMLSerializer().serializeToString(el))}`;
}

/** A box of a flowchart by its name, or an arrow by the name Mermaid gives it, and where it is in the picture. */
export type Drawn = {
  src: string;
  boxes: DrawnBox[];
  arrows: { name: string; path: string; label: Box | null }[];
};
export type Box = { x: number; y: number; w: number; h: number };
export type DrawnBox = Box & { id: string };

/** Where the boxes and arrows of a flowchart are, in the pixels of its picture: laid out once, unseen. */
function partsOf(svg: string): Pick<Drawn, "boxes" | "arrows"> {
  const host = document.createElement("div");
  host.style.cssText = "position:fixed;left:0;top:0;visibility:hidden;pointer-events:none";
  host.innerHTML = svg; // Mermaid cleaned it (securityLevel strict)
  document.body.append(host);
  try {
    const el = host.querySelector("svg");
    if (!el) return { boxes: [], arrows: [] };
    const all = el.getBoundingClientRect();
    const box = (of: Element): Box => {
      const r = of.getBoundingClientRect();
      return { x: r.left - all.left, y: r.top - all.top, w: r.width, h: r.height };
    };
    const labels = new Map(
      Array.from(el.querySelectorAll(".edgeLabels [data-id]")).map((l) => [
        l.getAttribute("data-id"),
        l,
      ]),
    );
    return {
      boxes: Array.from(el.querySelectorAll("g.node[id]")).flatMap((n) => {
        const id = /flowchart-(.+)-\d+$/.exec(n.id)?.[1];
        return id ? [{ id, ...box(n) }] : [];
      }),
      arrows: Array.from(el.querySelectorAll<SVGPathElement>("path[data-id]")).flatMap((path) => {
        const name = path.getAttribute("data-id") ?? "";
        const m = path.getCTM();
        if (!m || !name.startsWith("L_")) return [];
        const long = path.getTotalLength();
        const n = Math.max(2, Math.ceil(long / 12));
        const at = Array.from({ length: n + 1 }, (_, i) => {
          const p = path.getPointAtLength((long * i) / n).matrixTransform(m);
          return `${p.x.toFixed(1)},${p.y.toFixed(1)}`;
        });
        const label = labels.get(name);
        return [{ name, path: `M${at.join("L")}`, label: label?.textContent ? box(label) : null }];
      }),
    };
  } finally {
    host.remove();
  }
}

let nextMermaidId = 0;
/** Mermaid's words as a picture (a data URL). Throws with its own words when it cannot read them. */
async function draw(source: string): Promise<Drawn> {
  const m = await mermaid();
  const { svg } = await m.render(`mermaid-${++nextMermaidId}`, source);
  return {
    src: asPicture(svg),
    ...(svg.includes("flowchart") ? partsOf(svg) : { boxes: [], arrows: [] }),
  };
}

const sources = new Map<string, Promise<string>>();
/** The words of the diagram at an address of the Canvas. They never change, being named by their bytes. */
function sourceAt(url: string): Promise<string> {
  const known = sources.get(url);
  if (known) return known;
  const asked = fetch(url).then((r) => {
    if (!r.ok) throw new Error("This diagram is no longer here.");
    return r.text();
  });
  sources.set(url, asked);
  asked.catch(() => sources.delete(url));
  return asked;
}

const kept = new Map<string, Promise<string>>();
function drawn(url: string): Promise<string> {
  const known = kept.get(url);
  if (known) return known;
  const asked = sourceAt(url)
    .then(draw)
    .then((d) => d.src);
  kept.set(url, asked);
  asked.catch(() => kept.delete(url));
  return asked;
}

const errorText = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** The words of the diagram at `url` (null: none is wanted); `why`: they are not to be had. */
export function useSource(url: string | null): { text: string | null; why: string } {
  const [got, setGot] = useState<{ url: string; text: string | null; why: string } | null>(null);
  useEffect(() => {
    if (url === null) return;
    let left = false;
    sourceAt(url).then(
      (text) => left || setGot({ url, text, why: "" }),
      (e: unknown) => left || setGot({ url, text: null, why: errorText(e) }),
    );
    return () => {
      left = true;
    };
  }, [url]);
  return got?.url === url ? got : { text: null, why: "" };
}

const REDRAW_DELAY_MS = 180; // ms after the last letter

/** The diagram of these words, which are being changed: the last one that could be drawn, and why the newest could not. */
export function useDrawing(source: string | null): {
  drawn: Drawn | null;
  of: string;
  why: string;
} {
  const [got, setGot] = useState<{ drawn: Drawn | null; of: string; why: string }>({
    drawn: null,
    of: "",
    why: "",
  });
  const first = got.drawn === null;
  useEffect(() => {
    if (source === null) return;
    let left = false;
    const wait = setTimeout(
      () =>
        draw(source).then(
          (d) => left || setGot({ drawn: d, of: source, why: "" }),
          (e: unknown) => left || setGot((was) => ({ ...was, why: errorText(e) })),
        ),
      first ? 0 : REDRAW_DELAY_MS,
    );
    return () => {
      left = true;
      clearTimeout(wait);
    };
  }, [source, first]);
  return got;
}

/** The diagram at `url` (null: none is wanted) as a picture; `why`: it could not be drawn. */
export function useDrawn(url: string | null): { src: string | null; why: string } {
  const [got, setGot] = useState<{ url: string; src: string | null; why: string } | null>(null);
  useEffect(() => {
    if (url === null) return;
    let left = false;
    drawn(url).then(
      (src) => left || setGot({ url, src, why: "" }),
      (e: unknown) => left || setGot({ url, src: null, why: errorText(e) }),
    );
    return () => {
      left = true;
    };
  }, [url]);
  return got?.url === url ? got : { src: null, why: "" };
}
