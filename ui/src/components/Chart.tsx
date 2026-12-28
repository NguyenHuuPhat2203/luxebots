import { useEffect, useRef, useState } from "react";
import {
  areaOf,
  layoutWith,
  type Picked,
  type Pin,
  pointOf,
  type RawArea,
  type RawPoint,
  type Spec,
} from "../chart.ts";
import { pictureOf, plotly, specAt } from "../plotly.ts";
import "../styles/data.css";

/** The chart at `url` (null: none is wanted), or why it cannot be shown. */
export function useSpec(url: string | null, kept: boolean): { spec: Spec | null; why: string } {
  const [got, setGot] = useState<{ url: string; spec: Spec | null; why: string } | null>(null);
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

/** What Plotly adds to the element it draws in. */
type Drawn = HTMLDivElement & {
  on?: (event: string, fn: (e: never) => void) => void;
  _fullLayout?: Record<string, RawPoint["xaxis"]>;
};

/** Plotly names the axes of a point that was clicked, not of those in an area: this finds them (`x2` is `xaxis2`). */
function withAxes(el: Drawn, p: RawPoint): RawPoint {
  const axis = (id: unknown) =>
    typeof id === "string" ? el._fullLayout?.[`${id[0]}axis${id.slice(1)}`] : undefined;
  return {
    ...p,
    xaxis: p.xaxis ?? axis(p.fullData?.xaxis),
    yaxis: p.yaxis ?? axis(p.fullData?.yaxis),
  };
}

/** A chart drawn from its values, filling its box: scroll zooms it, a drag zooms into what it covers or (`tool` "select")
 *  picks the points in it, a click picks a point. `fit`: a new number shows all of it again. */
export default function Chart(p: {
  title: string;
  spec: Spec;
  tool?: "zoom" | "select";
  pins?: readonly (Pin | null)[];
  fit?: number;
  onPick?: (picked: Picked) => void;
}) {
  const host = useRef<Drawn>(null);
  const [failed, setFailed] = useState(false);
  const { spec, tool = "zoom", pins, fit = 0 } = p;
  const draws = useRef(0);
  const pick = useRef(p.onPick);
  pick.current = p.onPick;
  const clicks = p.onPick !== undefined;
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
          uirevision: fit, // what the human zoomed to stays while this does
          selectionrevision: ++draws.current, // the points an area dimmed do not: its mark says where it is
        });
        // Plotly writes the selection into the traces: these are its own
        await P.react(el, spec.data.map((t) => ({ ...t })) as never, layout as never, {
          displayModeBar: false,
          displaylogo: false,
          responsive: false, // the observer below knows its box, the window does not
          scrollZoom: clicks, // inside a page that scrolls, the wheel is the page's
        });
        if (!first || left) return;
        el.on?.("plotly_click", (e: { points: RawPoint[] }) => {
          if (e.points[0]) pick.current?.(pointOf(e.points[0]));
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
  return (
    <div className="chart" role="img" aria-label={p.title}>
      <div ref={host} />
      {failed && <p role="alert">This chart could not be drawn.</p>}
    </div>
  );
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
