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

const kept = new Map<string, Promise<string>>();
let ids = 0;

/** The diagram at an address of the Canvas as a picture (a data URL). It never changes, being named by its bytes. Throws with Mermaid's words when it cannot be read. */
function drawn(url: string): Promise<string> {
  const known = kept.get(url);
  if (known) return known;
  const asked = (async () => {
    const r = await fetch(url);
    if (!r.ok) throw new Error("This diagram is no longer here.");
    const [source, m] = await Promise.all([r.text(), mermaid()]);
    const { svg } = await m.render(`mermaid-${++ids}`, source);
    return asPicture(svg);
  })();
  kept.set(url, asked);
  asked.catch(() => kept.delete(url));
  return asked;
}

/** The diagram at `url` (null: none is wanted) as a picture; `why`: it could not be drawn. */
export function useDrawn(url: string | null): { src: string | null; why: string } {
  const [got, setGot] = useState<{ url: string; src: string | null; why: string } | null>(null);
  useEffect(() => {
    if (url === null) return;
    let left = false;
    drawn(url).then(
      (src) => left || setGot({ url, src, why: "" }),
      (e: unknown) =>
        left || setGot({ url, src: null, why: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      left = true;
    };
  }, [url]);
  return got?.url === url ? got : { src: null, why: "" };
}
