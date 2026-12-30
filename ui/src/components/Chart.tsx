import { useEffect, useRef, useState } from "react";
import {
  areaOf,
  layoutWith,
  type Picked,
  type Pin,
  pointOf,
  type RawArea,
  type RawPoint,
  type ChartSpec,
} from "../chart.ts";
import { type Frame, legendAt, markMoved, marked, type Px } from "../chart_edits.ts";
import {
  type ChartPart,
  colourOf,
  type Drawn,
  frameAt,
  frameOf,
  type Hit,
  partAt,
  type Sides,
  sliceOf,
} from "../chart_hit_test.ts";
import type { Pen } from "../picture_marks.ts";
import { pictureOf, plotly, specAt } from "../plotly.ts";
import "../styles/data.css";

/** The chart at `url` (null: none is wanted), or why it cannot be shown. */
export function useSpec(
  url: string | null,
  kept: boolean,
): { spec: ChartSpec | null; why: string } {
  const [got, setGot] = useState<{ url: string; spec: ChartSpec | null; why: string } | null>(null);
  useEffect(() => {
    if (url === null) return;
    let left = false;
    specAt(url, kept).then(
      (spec) => left || setGot({ url, spec, why: "" }),
      (e: unknown) =>
        left || setGot({ url, spec: null, why: e instanceof Error ? e.message : String(e) }),
    );
    return () => {
      left = true;
    };
  }, [url, kept]);
  return got?.url === url ? got : { spec: null, why: "" };
}

/** Plotly names the axes of a point that was clicked, not of those in an area: this finds them (`x2` is `xaxis2`). */
function withAxes(el: Drawn, p: RawPoint): RawPoint {
  const axis = (id: unknown) =>
    typeof id === "string"
      ? (el._fullLayout?.[`${id[0]}axis${id.slice(1)}`] as RawPoint["xaxis"])
      : undefined;
  return {
    ...p,
    xaxis: p.xaxis ?? axis(p.fullData?.xaxis),
    yaxis: p.yaxis ?? axis(p.fullData?.yaxis),
  };
}

/** What the human does to a chart by hand. */
export type ChartEdit = {
  /** what is drawn with now; null: the pointer takes hold of what is there */
  pen: Pen | null;
  /** the chart changed; one `group` is one thing to undo */
  onSpec: (spec: ChartSpec, group: string) => void;
  /** a part was clicked */
  onPart: (part: ChartPart, sides: Sides) => void;
  /** a mark was drawn */
  onDrawn: () => void;
};

/** A chart drawn from its values, filling its box: scroll zooms it, a drag zooms into what it covers or (`tool` "select")
 *  picks the points in it, a click picks a point. `fit`: a new number shows all of it again. With `edit` a click takes the
 *  part it is on, a drag moves a mark or the legend, and a pen draws; Plotly draws all of it (`chartedit.ts`). */
export default function Chart(p: {
  title: string;
  spec: ChartSpec;
  tool?: "zoom" | "select";
  pins?: readonly (Pin | null)[];
  fit?: number;
  onPick?: (picked: Picked) => void;
  edit?: ChartEdit;
}) {
  const host = useRef<Drawn>(null);
  const over = useRef<HTMLElement>(null);
  const [failed, setFailed] = useState(false);
  const { spec, tool = "zoom", pins, fit = 0 } = p;
  const draws = useRef(0);
  const pick = useRef(p.onPick);
  pick.current = p.onPick;
  const clicks = p.onPick !== undefined;
  const edit = useRef(p.edit);
  edit.current = p.edit;
  const shown = useRef(spec);
  shown.current = spec;
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    let left = false;
    plotly()
      .then(async (P) => {
        if (left) return;
        const first = el.on === undefined;
        const layout = layoutWith(spec, pins, {
          autosize: true,
          width: undefined,
          height: undefined,
          dragmode: tool,
          uirevision: `fit ${fit}`, // what the human zoomed to stays while this does (0 would be none)
          datarevision: ++draws.current, // else Plotly forgets the ends it chose for an axis when only a title changed
          selectionrevision: draws.current, // the points an area dimmed do not: its mark says where it is
          // an axis whose ends were set by hand shows them, wherever it was zoomed to
          ...Object.fromEntries(
            Object.entries(spec.layout ?? {}).flatMap(([key, axis]) => {
              const range =
                /^[xy]axis\d*$/.test(key) && (axis as { range?: unknown } | null)?.range;
              // a copy: Plotly writes into the range when it is zoomed
              return range
                ? [[key, { ...structuredClone(axis as object), uirevision: `fit ${fit} ${range}` }]]
                : [];
            }),
          ),
        });
        // Plotly writes the selection into the traces: these are its own
        await P.react(el, spec.data.map((t) => ({ ...t })) as never, layout as never, {
          displayModeBar: false,
          displaylogo: false,
          showTips: false, // a bubble over the whole page
          responsive: false, // the observer below knows its box, the window does not
          scrollZoom: clicks, // inside a page that scrolls, the wheel is the page's
        });
        if (!first || left) return;
        el.on?.("plotly_click", (e: { points: RawPoint[]; event?: MouseEvent }) => {
          const point = e.points[0];
          if (!point) return;
          const picked = pointOf(point);
          if (!edit.current || !e.event) return pick.current?.(picked);
          const { curveNumber: i, pointNumber: n } = point;
          const slice =
            point.fullData?.type === "pie" && typeof n === "number"
              ? sliceOf(el, i, n, point.label)
              : null;
          const colour = slice ? slice.colours[slice.n] : colourOf(el, i);
          const { clientX: x, clientY: y } = e.event;
          const sides = { left: x - 8, right: x + 8, top: y - 8, bottom: y + 8 };
          edit.current.onPart({ k: "trace", i, colour, point: picked, slice }, sides);
        });
        el.on?.("plotly_selected", (e: RawArea | undefined) => {
          const area = areaOf(e && { ...e, points: e.points.map((x) => withAxes(el, x)) });
          if (area) pick.current?.(area);
        });
      })
      .catch(() => left || setFailed(true));
    return () => {
      left = true;
    };
  }, [spec, pins, tool, fit, clicks]);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const ro = new ResizeObserver(() => {
      if (el.on && el.clientWidth > 0) void plotly().then((P) => P.Plots.resize(el));
    });
    ro.observe(el);
    return () => {
      ro.disconnect();
      void plotly().then((P) => P.purge(el));
    };
  }, []);
  const edits = p.edit !== undefined;
  useEffect(() => {
    const el = host.current;
    const box = el?.parentElement;
    if (!edits || !el || !box) return;
    return holdOf(el, box, over, shown, edit);
  }, [edits]);
  return (
    <div className="chart" role="img" aria-label={p.title} data-pen={p.edit?.pen ?? undefined}>
      <div ref={host} />
      {edits && <i ref={over} className="chart-over" hidden />}
      {failed && <p role="alert">This chart could not be drawn.</p>}
    </div>
  );
}

let holds = 0;

/** The pointer over a chart that is changed by hand: heard before Plotly, which gets what is left (its points, its zoom).
 *  -> the stop. */
function holdOf(
  el: Drawn,
  box: HTMLElement,
  over: { current: HTMLElement | null },
  shown: { current: ChartSpec },
  edit: { current: ChartEdit | undefined },
): () => void {
  type Hold = {
    from: Px;
    spec: ChartSpec;
    hit: Hit | null;
    pen: Pen | null;
    line: Px[];
    frame: Frame | null;
    group: string;
    moved: boolean;
    start?: Px;
  };
  let hold: Hold | null = null;
  let due = 0;
  const at = (e: PointerEvent): Px => ({ x: e.clientX, y: e.clientY });
  const inside = (p: Px): Px => {
    const r = el.getBoundingClientRect();
    return { x: p.x - r.left, y: p.y - r.top };
  };
  const cornerOf = (what: string): Px | null => {
    const r = el.querySelector(what)?.getBoundingClientRect();
    return r ? inside({ x: r.left, y: r.top }) : null;
  };
  const veil = (hit: Hit | null) => {
    const i = over.current;
    if (!i) return;
    box.toggleAttribute("data-hit", hit !== null);
    i.hidden = hit?.part == null || hit.part.k === "mark";
    if (i.hidden || !hit) return;
    const [a, b] = [
      inside({ x: hit.sides.left, y: hit.sides.top }),
      inside({ x: hit.sides.right, y: hit.sides.bottom }),
    ];
    Object.assign(i.style, {
      left: `${a.x - 5}px`,
      top: `${a.y - 3}px`,
      width: `${b.x - a.x + 10}px`,
      height: `${b.y - a.y + 6}px`,
    });
  };
  const down = (e: PointerEvent) => {
    const now = edit.current;
    if (e.button !== 0 || !now) return;
    const hit = now.pen ? null : partAt(el, shown.current, at(e));
    if (!now.pen && !hit) return; // Plotly's
    e.stopPropagation();
    e.preventDefault(); // no mousedown follows, so Plotly hears nothing of it
    (document.activeElement as HTMLElement | null)?.blur();
    box.setPointerCapture(e.pointerId);
    const from = inside(at(e));
    const mark = hit?.part?.k === "mark" ? hit.part.mark : null;
    const frame = now.pen ? frameAt(el, from) : mark ? frameOf(el, mark) : null;
    hold = {
      from,
      spec: shown.current,
      hit,
      pen: now.pen,
      line: [from],
      frame,
      group: `hold ${++holds}`,
      moved: false,
    };
  };
  const change = (h: Hold) => {
    const p = h.line[h.line.length - 1];
    const d = { x: p.x - h.from.x, y: p.y - h.from.y };
    const to = (s: ChartSpec) => edit.current?.onSpec(s, h.group);
    if (h.pen) return h.frame && to(marked(h.spec, h.pen, h.line, h.frame).spec);
    if (h.hit?.moves === "legend") {
      const l = el._fullLayout?._size;
      h.start ??= cornerOf(".legend") ?? h.from;
      const r = h.start;
      return l && to(legendAt(h.spec, (r.x + d.x - l.l) / l.w, 1 - (r.y + d.y - l.t) / l.h));
    }
    if (h.hit?.part?.k === "mark" && h.frame) to(markMoved(h.spec, h.hit.part.mark, d, h.frame));
  };
  const move = (e: PointerEvent) => {
    const h = hold;
    if (!h)
      return veil(e.buttons === 0 && !edit.current?.pen ? partAt(el, shown.current, at(e)) : null);
    const p = inside(at(e));
    if (!h.moved && Math.hypot(p.x - h.from.x, p.y - h.from.y) < (h.pen ? 6 : 4)) return;
    h.moved = true;
    if (h.pen === "text") return;
    if (h.pen === "pen") h.line.push(p);
    else h.line = [h.from, p];
    due ||= requestAnimationFrame(() => {
      due = 0;
      change(h);
    });
  };
  const up = (e: PointerEvent) => {
    const h = hold;
    hold = null;
    const now = edit.current;
    if (!h || !now) return;
    if (due) {
      cancelAnimationFrame(due);
      due = 0;
      change(h); // where it was let go
    }
    if (h.pen === "text" && h.frame) {
      const { spec, mark } = marked(h.spec, "text", [h.from], h.frame);
      now.onSpec(spec, h.group);
      now.onPart(
        { k: "mark", mark },
        { left: e.clientX, right: e.clientX + 40, top: e.clientY - 10, bottom: e.clientY + 10 },
      );
    }
    if (h.pen) return h.moved || h.pen === "text" ? now.onDrawn() : undefined;
    if (!h.moved && h.hit?.part) now.onPart(h.hit.part, h.hit.sides);
  };
  const stop = () => {
    hold = null;
  };
  const leave = () => veil(null);
  box.addEventListener("pointerdown", down, true);
  box.addEventListener("pointermove", move, true);
  box.addEventListener("pointerup", up, true);
  box.addEventListener("pointercancel", stop);
  box.addEventListener("pointerleave", leave);
  return () => {
    cancelAnimationFrame(due);
    box.removeEventListener("pointerdown", down, true);
    box.removeEventListener("pointermove", move, true);
    box.removeEventListener("pointerup", up, true);
    box.removeEventListener("pointercancel", stop);
    box.removeEventListener("pointerleave", leave);
  };
}

/** A chart of the Canvas as a picture, for a tile or the chat; until it is drawn, or when it cannot be, nothing. */
export function ChartPicture({ url }: { url: string }) {
  const { spec } = useSpec(url, true);
  const [src, setSrc] = useState("");
  useEffect(() => {
    if (!spec) return;
    let left = false;
    pictureOf(spec).then(
      (s) => left || setSrc(s),
      () => {}, // opened, it says why
    );
    return () => {
      left = true;
    };
  }, [spec]);
  return src ? <img src={src} alt="" /> : <i className="chart-wait" />;
}
