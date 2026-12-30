import type { Dispatch, ReactNode, RefObject, SetStateAction } from "react";
import type { FigureVersion } from "../../../src/core/wire.ts";
import { type Look, WHOLE } from "../canvas_view.ts";
import type { ChartSpec } from "../chart.ts";
import { pictureOf } from "../plotly.ts";
import Icon from "./Icon.tsx";
import { ZOOM_STEP } from "./MarkedPicture.tsx";

export type FigureBarProps = {
  figure: FigureVersion;
  versionCount: number;
  isCanvas: boolean;
  spec: ChartSpec | null;
  src: string | null;
  isDirty: boolean;
  isSaveBlocked: boolean;
  zoom: number;
  setLook: Dispatch<SetStateAction<Look>>;
  onFit: () => void;
  root: RefObject<HTMLDivElement | null>;
  onSave: () => void;
  onRemove: () => void;
  views?: ReactNode;
};

type ZoomButtonsProps = Pick<FigureBarProps, "zoom" | "setLook" | "root">;

function ZoomButtons({ zoom, setLook, root }: ZoomButtonsProps): ReactNode {
  const zoomBy = (by: number) => (): void => {
    root.current?.dispatchEvent(new CustomEvent("zoom", { detail: by }));
  };
  return (
    <>
      <button
        type="button"
        className="icon-button"
        title="Zoom out"
        aria-label="Zoom out"
        disabled={zoom <= 1}
        onClick={zoomBy(1 / ZOOM_STEP)}
      >
        <Icon name="minus" />
      </button>
      <button
        type="button"
        className="ghost"
        title="Show all of it"
        onClick={(): void => setLook(WHOLE)}
      >
        Fit
      </button>
      <button
        type="button"
        className="icon-button"
        title="Zoom in"
        aria-label="Zoom in"
        onClick={zoomBy(ZOOM_STEP)}
      >
        <Icon name="plus" />
      </button>
    </>
  );
}

function downloadNameOf(figure: FigureVersion, isCanvas: boolean): string {
  if (figure.kind === "diagram") return `${figure.title}.svg`;
  if (!isCanvas) return figure.title;
  const extension = figure.url.slice(figure.url.lastIndexOf("."));
  return figure.title.replace(/\.\w{3,4}$/, "") + extension;
}

async function saveChartPicture(spec: ChartSpec, title: string): Promise<void> {
  const link = document.createElement("a");
  link.href = await pictureOf(spec);
  link.download = `${title}.png`;
  link.click();
}

type DownloadProps = Pick<FigureBarProps, "figure" | "isCanvas" | "spec" | "src">;

function Download({ figure, isCanvas, spec, src }: DownloadProps): ReactNode {
  if (figure.kind === "chart")
    return (
      <button
        type="button"
        className="icon-button"
        title="Save as a picture"
        aria-label="Save as a picture"
        disabled={!spec}
        onClick={(): void => {
          if (spec) void saveChartPicture(spec, figure.title);
        }}
      >
        <Icon name="download" />
      </button>
    );
  return (
    <a
      className="icon-button"
      href={figure.kind === "diagram" ? (src ?? figure.url) : figure.url}
      download={downloadNameOf(figure, isCanvas)}
      title="Save the file"
      aria-label="Save the file"
    >
      <Icon name="download" />
    </a>
  );
}

const toggleFullScreen = (root: RefObject<HTMLDivElement | null>): void => {
  void (document.fullscreenElement ? document.exitFullscreen() : root.current?.requestFullscreen());
};

export function FigureBar(props: FigureBarProps): ReactNode {
  const { figure, versionCount, isDirty, isSaveBlocked, onSave, onFit, onRemove, views } = props;
  const isPicture = figure.kind === "image" || figure.kind === "diagram";
  return (
    <div className="canvas-bar">
      <h2 title={figure.file ?? figure.title}>{figure.title}</h2>
      {isDirty && (
        <button
          type="button"
          className="primary"
          title="Keep what you changed; the versions before it stay"
          disabled={isSaveBlocked}
          onClick={onSave}
        >
          Save as v{versionCount + 1}
        </button>
      )}{" "}
      {isPicture && <ZoomButtons zoom={props.zoom} setLook={props.setLook} root={props.root} />}
      {figure.kind === "chart" && (
        <button type="button" className="ghost" title="Show all of it" onClick={onFit}>
          Fit
        </button>
      )}
      <button
        type="button"
        className="icon-button"
        title="Full screen (Esc leaves it)"
        aria-label="Full screen"
        onClick={(): void => toggleFullScreen(props.root)}
      >
        <Icon name="maximize" />
      </button>
      <Download figure={figure} isCanvas={props.isCanvas} spec={props.spec} src={props.src} />
      {figure.id !== null && (
        <button
          type="button"
          className="icon-button"
          title="Take it off the Canvas"
          aria-label="Take it off the Canvas"
          onClick={onRemove}
        >
          <Icon name="trash-2" />
        </button>
      )}
      {views}
    </div>
  );
}
