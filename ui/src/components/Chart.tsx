import { type ReactNode, type RefObject, useEffect, useRef, useState } from "react";
import { Latest } from "../api.ts";
import type { ChartSpec, Picked, Pin } from "../chart.ts";
import { type ChartDrawing, type ChartEdit, drawChart } from "../chart_drawing.ts";
import { ChartHandEditing } from "../chart_hand_editing.ts";
import type { Drawn } from "../chart_hit_test.ts";
import { pictureOf, plotly, type SpecSource, specAt } from "../plotly.ts";
import "../styles/data.css";

export type { ChartEdit };

type SpecLoad = { spec: ChartSpec | null; why: string };

export function useChartSpec(url: string | null, { isFromCanvas }: SpecSource): SpecLoad {
  const [loaded, setLoaded] = useState<(SpecLoad & { url: string }) | null>(null);
  const latest = useRef(new Latest());
  useEffect(() => {
    if (url === null) return;
    const isLive = latest.current.start();
    specAt(url, { isFromCanvas }).then(
      (spec) => isLive() && setLoaded({ url, spec, why: "" }),
      (error: unknown) =>
        isLive() &&
        setLoaded({ url, spec: null, why: error instanceof Error ? error.message : String(error) }),
    );
  }, [url, isFromCanvas]);
  return loaded?.url === url ? loaded : { spec: null, why: "" };
}

type ChartProps = {
  title: string;
  spec: ChartSpec;
  tool?: "zoom" | "select";
  pins?: readonly (Pin | null)[];
  fit?: number;
  onPick?: (picked: Picked) => void;
  edit?: ChartEdit;
};

type DrawnChart = {
  element: RefObject<Drawn | null>;
  outline: RefObject<HTMLElement | null>;
  hasFailed: boolean;
};

function usePlotDrawing({
  spec,
  tool = "zoom",
  pins,
  fit = 0,
  onPick,
  edit,
}: ChartProps): DrawnChart {
  const element = useRef<Drawn>(null);
  const outline = useRef<HTMLElement>(null);
  const [hasFailed, setFailed] = useState(false);
  const drawCount = useRef(0);
  const latest = useRef(new Latest());
  const onPickRef = useRef(onPick);
  onPickRef.current = onPick;
  const picksPoints = onPick !== undefined;
  const editRef = useRef(edit);
  editRef.current = edit;
  const specRef = useRef(spec);
  specRef.current = spec;
  useEffect(() => {
    const plot = element.current;
    if (!plot) return;
    const isLive = latest.current.start();
    const drawing: ChartDrawing = {
      spec,
      pins,
      tool,
      fit,
      drawCount: ++drawCount.current,
      picksPoints,
    };
    const handlers = { onPick: onPickRef, edit: editRef };
    drawChart({ element: plot, drawing, handlers, isLive }).catch(
      () => isLive() && setFailed(true),
    );
    return () => void latest.current.start();
  }, [spec, pins, tool, fit, picksPoints]);
  useEffect(() => followBoxSize(element.current), []);
  const isEditable = edit !== undefined;
  useEffect(() => {
    const plot = element.current;
    const box = plot?.parentElement;
    if (!isEditable || !plot || !box) return;
    const dependencies = { element: plot, box, outline, spec: specRef, edit: editRef };
    return new ChartHandEditing(dependencies).listen();
  }, [isEditable]);
  return { element, outline, hasFailed };
}

function followBoxSize(plot: Drawn | null): (() => void) | undefined {
  if (!plot) return;
  const observer = new ResizeObserver(() => {
    if (plot.on && plot.clientWidth > 0)
      void plotly().then((library) => library.Plots.resize(plot));
  });
  observer.observe(plot);
  return () => {
    observer.disconnect();
    void plotly().then((library) => library.purge(plot));
  };
}

export default function Chart(props: ChartProps): ReactNode {
  const { element, outline, hasFailed } = usePlotDrawing(props);
  const { title, edit } = props;
  return (
    <div className="chart" role="img" aria-label={title} data-pen={edit?.pen ?? undefined}>
      <div ref={element} />
      {edit !== undefined && <i ref={outline} className="chart-over" hidden />}
      {hasFailed && <p role="alert">This chart could not be drawn.</p>}
    </div>
  );
}

function ignoreUndrawable(): void {}

export function ChartPicture({ url }: { url: string }): ReactNode {
  const { spec } = useChartSpec(url, { isFromCanvas: true });
  const [source, setSource] = useState("");
  const latest = useRef(new Latest());
  useEffect(() => {
    if (!spec) return;
    const isLive = latest.current.start();
    pictureOf(spec).then((picture) => isLive() && setSource(picture), ignoreUndrawable);
  }, [spec]);
  return source ? <img src={source} alt="" /> : <i className="chart-wait" />;
}
