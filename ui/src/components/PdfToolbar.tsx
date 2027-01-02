import type {
  FocusEvent as ReactFocusEvent,
  KeyboardEvent as ReactKeyboardEvent,
  ReactNode,
  RefObject,
} from "react";
import { fileAt } from "../useFileText.ts";
import type { PdfViewport } from "../usePdfViewport.ts";
import Icon from "./Icon.tsx";

const ZOOM_STEP: number = 1.25;

type PdfToolbarProps = {
  chat: string;
  file: string;
  pageCount: number;
  viewport: PdfViewport;
  zoom: number | null;
  setZoom: (zoom: number | null) => void;
  isSearching: boolean;
  toggleSearch: () => void;
  root: RefObject<HTMLDivElement | null>;
};

type PageFieldProps = { pageCount: number; viewport: PdfViewport };

function PageField({ pageCount, viewport }: PageFieldProps): ReactNode {
  const page = viewport.shown.page;
  return (
    <label className="pdf-page-number">
      <input
        key={page}
        defaultValue={page + 1}
        inputMode="numeric"
        aria-label="Page"
        onFocus={(event: ReactFocusEvent<HTMLInputElement>): void => event.target.select()}
        onKeyDown={(event: ReactKeyboardEvent<HTMLInputElement>): void => {
          if (event.key !== "Enter") return;
          const wanted = Math.round(Number(event.currentTarget.value));
          if (wanted >= 1 && wanted <= pageCount) viewport.scrollToPage({ page: wanted });
        }}
      />
      of {pageCount}
    </label>
  );
}

type ZoomButtonsProps = Pick<PdfToolbarProps, "viewport" | "zoom" | "setZoom">;

function ZoomButtons({ viewport, zoom, setZoom }: ZoomButtonsProps): ReactNode {
  return (
    <>
      <button
        type="button"
        className="icon-button"
        title="Zoom out"
        aria-label="Zoom out"
        onClick={(): void => viewport.zoomBy(1 / ZOOM_STEP)}
      >
        <Icon name="minus" />
      </button>
      <button
        type="button"
        className="ghost"
        title="As wide as there is room"
        onClick={(): void => setZoom(null)}
      >
        {zoom === null ? "Fit" : `${Math.round(viewport.scale * 100)}%`}
      </button>
      <button
        type="button"
        className="icon-button"
        title="Zoom in"
        aria-label="Zoom in"
        onClick={(): void => viewport.zoomBy(ZOOM_STEP)}
      >
        <Icon name="plus" />
      </button>
    </>
  );
}

export default function PdfToolbar(props: PdfToolbarProps): ReactNode {
  const { chat, file, pageCount, viewport, isSearching, toggleSearch, root } = props;
  const name = file.slice(file.lastIndexOf("/") + 1);
  const toggleFullScreen = (): void =>
    void (document.fullscreenElement
      ? document.exitFullscreen()
      : root.current?.requestFullscreen());
  return (
    <div className="canvas-bar">
      <h2 title={file}>{name}</h2>
      <PageField pageCount={pageCount} viewport={viewport} />
      <ZoomButtons viewport={viewport} zoom={props.zoom} setZoom={props.setZoom} />
      <button
        type="button"
        className="icon-button"
        title="Find in the PDF (Ctrl+F)"
        aria-label="Find in the PDF"
        aria-pressed={isSearching}
        onClick={toggleSearch}
      >
        <Icon name="search" />
      </button>
      <button
        type="button"
        className="icon-button"
        title="Full screen (Esc leaves it)"
        aria-label="Full screen"
        onClick={toggleFullScreen}
      >
        <Icon name="maximize" />
      </button>
      <a
        className="icon-button"
        href={fileAt("picture", chat, file)}
        download={name}
        title="Save the file"
        aria-label="Save the file"
      >
        <Icon name="download" />
      </a>
    </div>
  );
}
