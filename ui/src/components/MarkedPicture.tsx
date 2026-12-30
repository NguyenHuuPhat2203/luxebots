import {
  type CSSProperties,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
  type SyntheticEvent,
  useRef,
  useState,
  type HTMLAttributes,
} from "react";
import type { FigureMark, FigureVersion } from "../../../src/core/wire.ts";
import {
  type FigureNote,
  type Look,
  panned,
  type Size,
  type Spot,
  WHOLE,
  zoomed,
} from "../canvas_view.ts";
import type { Sides } from "../chart_hit_test.ts";
import type { Box, Drawn } from "../mermaid.ts";
import { fontOf, lineOf, type Pen, pathOf } from "../picture_marks.ts";
import { placed } from "../rendering.ts";
import {
  placeOf,
  type Preview,
  type SetLook,
  type Sizes,
  useFrameSize,
  useMarkGesture,
  useZoomEvents,
  type View,
} from "../useMarkedPicture.ts";

export const ZOOM_STEP = 1.4;

export type MarkEdit = {
  pen: Pen | null;
  marks: readonly FigureMark[];
  onMarks: (marks: FigureMark[], group?: string) => void;
  drawn: Pick<Drawn, "boxes" | "arrows"> | null;
  onPart: (part: string, sides: Sides) => void;
  on: string | null;
  onSpot: (() => void) | null;
};

const DEFAULT_IMAGE_SIZE: Size = { width: 300, height: 150 };
const NOTE_ID_PREFIX = "note-";
const UNSIZED_LONG_SIDE_PX = 2000;
const PAPER_COLOUR = "#fff";
const JPEG_QUALITY = 0.92;
const TEXT_LINE_HEIGHT = 1.3;
const TEXT_HALO_RATIO = 5;
const PART_CORNER_RADIUS = 5;

const naturalSizeOf = (image: HTMLImageElement): Size => ({
  width: image.naturalWidth || DEFAULT_IMAGE_SIZE.width,
  height: image.naturalHeight || DEFAULT_IMAGE_SIZE.height,
});

const PAN_KEYS: Record<string, { x: number; y: number }> = {
  ArrowLeft: { x: 60, y: 0 },
  ArrowRight: { x: -60, y: 0 },
  ArrowUp: { x: 0, y: 60 },
  ArrowDown: { x: 0, y: -60 },
};

function lookAfterKey(key: string, look: Look, sizes: Sizes): Look | null {
  const { picture, frame } = sizes;
  const delta = PAN_KEYS[key];
  if (delta) return panned(look, delta, picture, frame);
  if (key === "+" || key === "=") return zoomed(look, ZOOM_STEP, picture, frame);
  if (key === "-") return zoomed(look, 1 / ZOOM_STEP, picture, frame);
  return key === "0" ? WHOLE : null;
}

function zoomKeys(view: View, setLook: SetLook): (event: ReactKeyboardEvent) => void {
  return (event: ReactKeyboardEvent): void => {
    const { frame, picture, look } = view;
    if (!frame || !picture || event.target !== event.currentTarget) return;
    if (event.ctrlKey || event.metaKey || !lookAfterKey(event.key, look, { frame, picture }))
      return;
    setLook(
      (current: Look): Look => lookAfterKey(event.key, current, { frame, picture }) ?? current,
    );
    event.preventDefault();
  };
}

type FigureStageProps = {
  figure: FigureVersion;
  source: string | null;
  why?: string;
  look: Look;
  setLook: SetLook;
  notes: readonly FigureNote[];
  onSpot: ((spot: Spot) => void) | null;
  zoomOn: RefObject<HTMLDivElement | null> | null;
  edit?: MarkEdit;
  onFix?: (why: string) => void;
};

export default function FigureStage(props: FigureStageProps): ReactNode {
  const { figure, source, why = "", look, setLook, notes, onSpot, zoomOn, edit, onFix } = props;
  const host = useRef<HTMLDivElement>(null);
  const frame = useFrameSize(host);
  const [picture, setPicture] = useState<Size | null>(null);
  const view: View = { look, frame, picture };
  const gesture = useMarkGesture({ host, view, setLook, edit, onSpot });
  useZoomEvents({ host, zoomOn, frame, picture, setLook });
  const isPicture = figure.kind === "image" || figure.kind === "diagram";
  if (!isPicture || source === null)
    return (
      <div className="cv-stage" ref={host}>
        <Undrawn figure={figure} why={why} onFix={onFix} />
      </div>
    );
  const corner = placeOf({ x: 0, y: 0 }, view);
  const far = placeOf({ x: 1, y: 1 }, view);
  const size = { ...corner, width: far.left - corner.left, height: far.top - corner.top };
  const { preview, ...pointerHandlers } = gesture;
  const keyboardGroup: HTMLAttributes<HTMLDivElement> = {
    ...pointerHandlers,
    role: "group",
    tabIndex: 0,
    "aria-label": `${figure.title}: arrows move it, plus and minus zoom, 0 shows all of it`,
    onKeyDown: zoomKeys(view, setLook),
  };
  return (
    <div
      {...keyboardGroup}
      className={onSpot ? "cv-stage noting" : "cv-stage"}
      ref={host}
      data-pen={edit?.pen ?? undefined}
    >
      <img
        src={source}
        alt={figure.title}
        draggable={false}
        style={size}
        onLoad={(event: SyntheticEvent<HTMLImageElement>): void =>
          setPicture(naturalSizeOf(event.currentTarget))
        }
      />
      {picture && edit && (
        <MarkLayer edit={edit} preview={preview} picture={picture} style={size} />
      )}
      {picture && <NotePins notes={notes} view={view} />}
    </div>
  );
}

type UndrawnProps = {
  figure: FigureVersion;
  why: string;
  onFix: ((why: string) => void) | undefined;
};

function Undrawn({ figure, why, onFix }: UndrawnProps): ReactNode {
  if (figure.kind !== "image" && figure.kind !== "diagram")
    return (
      <iframe
        title={figure.title}
        src={figure.url}
        sandbox={figure.kind === "page" ? "allow-scripts" : undefined}
        referrerPolicy="no-referrer"
      />
    );
  if (!why) return <p role="status">Drawing…</p>;
  return (
    <div className="cv-broken" role="alert">
      This diagram could not be drawn.
      <pre>{why}</pre>
      {onFix && (
        <button type="button" onClick={(): void => onFix(why)}>
          Ask the agent to correct it
        </button>
      )}
    </div>
  );
}

function NotePins({ notes, view }: { notes: readonly FigureNote[]; view: View }): ReactNode {
  return notes.map(
    (note: FigureNote, index: number): ReactNode =>
      note.at && (
        <button
          key={note.id}
          type="button"
          className="cv-pin"
          style={placeOf(note.at, view)}
          aria-label={`Go to note ${index + 1}`}
          onClick={(): void => document.getElementById(`${NOTE_ID_PREFIX}${note.id}`)?.focus()}
        >
          {index + 1}
        </button>
      ),
  );
}

const marksShown = (
  marks: readonly FigureMark[],
  preview: Preview | null,
): readonly FigureMark[] =>
  preview
    ? [...marks.slice(0, preview.index), preview.mark, ...marks.slice(preview.index + 1)]
    : marks;

type MarkLayerProps = {
  edit: MarkEdit;
  preview: Preview | null;
  picture: Size;
  style: CSSProperties;
};

function MarkLayer({ edit, preview, picture, style }: MarkLayerProps): ReactNode {
  return (
    <svg
      className="cv-over"
      viewBox={`0 0 ${picture.width} ${picture.height}`}
      style={style}
      aria-hidden="true"
    >
      {edit.drawn?.arrows.map(
        (arrow: Drawn["arrows"][number]): ReactNode => (
          <Part key={arrow.name} name={`arrow:${arrow.name}`} selected={edit.on}>
            <path className="near" d={arrow.path} />
            {arrow.label && <HitArea box={arrow.label} />}
          </Part>
        ),
      )}
      {edit.drawn?.boxes.map(
        (drawnBox: Drawn["boxes"][number]): ReactNode => (
          <Part key={drawnBox.id} name={`box:${drawnBox.id}`} selected={edit.on}>
            <HitArea box={drawnBox} />
          </Part>
        ),
      )}
      {placed(marksShown(edit.marks, preview)).map(
        ({ place, item }): ReactNode => (
          <Part key={place} name={`mark:${place}`} selected={edit.on}>
            <DrawnMark mark={item} picture={picture} />
          </Part>
        ),
      )}
    </svg>
  );
}

type PartProps = { name: string; selected: string | null; children: ReactNode };

function Part({ name, selected, children }: PartProps): ReactNode {
  return (
    <g data-part={name} data-on={selected === name || undefined}>
      {children}
    </g>
  );
}

function HitArea({ box }: { box: Box }): ReactNode {
  return (
    <rect
      className="veil"
      x={box.x}
      y={box.y}
      width={box.w}
      height={box.h}
      rx={PART_CORNER_RADIUS}
    />
  );
}

type TextMark = Extract<FigureMark, { k: "text" }>;

function DrawnText({ mark, picture }: { mark: TextMark; picture: Size }): ReactNode {
  const font = fontOf(picture);
  return (
    <text
      x={mark.x * picture.width}
      y={mark.y * picture.height}
      fill={mark.c}
      fontSize={font}
      strokeWidth={font / TEXT_HALO_RATIO}
    >
      {placed(mark.t.split("\n")).map(
        ({ place, item }, index: number): ReactNode => (
          <tspan
            key={place}
            x={mark.x * picture.width}
            dy={index === 0 ? 0 : font * TEXT_LINE_HEIGHT}
          >
            {item || " "}
          </tspan>
        ),
      )}
    </text>
  );
}

function DrawnMark({ mark, picture }: { mark: FigureMark; picture: Size }): ReactNode {
  if (mark.k === "text") return <DrawnText mark={mark} picture={picture} />;
  const path = pathOf(mark, picture);
  return (
    <>
      <path className="near" d={path} />
      <path d={path} stroke={mark.c} strokeWidth={lineOf(picture)} />
    </>
  );
}

function flattenedSize(image: HTMLImageElement, source: string): Size {
  const natural = naturalSizeOf(image);
  const scale = /\.svg(&|$)/i.test(source)
    ? UNSIZED_LONG_SIDE_PX / Math.max(natural.width, natural.height)
    : 1;
  return { width: Math.round(natural.width * scale), height: Math.round(natural.height * scale) };
}

function paintText(context: CanvasRenderingContext2D, mark: TextMark, size: Size): void {
  const font = fontOf(size);
  mark.t.split("\n").forEach((line: string, index: number): void => {
    const x = mark.x * size.width;
    const y = mark.y * size.height + index * font * TEXT_LINE_HEIGHT;
    context.lineWidth = font / TEXT_HALO_RATIO;
    context.strokeStyle = PAPER_COLOUR;
    context.strokeText(line, x, y);
    context.fillStyle = mark.c;
    context.fillText(line, x, y);
  });
}

function paintMarks(
  context: CanvasRenderingContext2D,
  marks: readonly FigureMark[],
  size: Size,
): void {
  context.lineJoin = "round";
  context.lineCap = "round";
  context.font = `600 ${fontOf(size)}px "Segoe UI", system-ui, sans-serif`;
  for (const mark of marks) {
    context.lineWidth = lineOf(size);
    context.strokeStyle = mark.c;
    if (mark.k === "text") paintText(context, mark, size);
    else context.stroke(new Path2D(pathOf(mark, size)));
  }
}

export async function flattenMarks(
  src: string,
  marks: readonly FigureMark[],
): Promise<{ mediaType: "image/png" | "image/jpeg"; data: string }> {
  const image = new Image();
  image.src = src;
  await image.decode();
  const size = flattenedSize(image, src);
  const canvas = document.createElement("canvas");
  Object.assign(canvas, { width: size.width, height: size.height });
  const context = canvas.getContext("2d");
  if (!context) throw new Error("no canvas");
  context.fillStyle = PAPER_COLOUR;
  context.fillRect(0, 0, size.width, size.height);
  context.drawImage(image, 0, 0, size.width, size.height);
  paintMarks(context, marks, size);
  const mediaType = /\.jpe?g(&|$)/i.test(src) ? "image/jpeg" : "image/png";
  const url = canvas.toDataURL(mediaType, JPEG_QUALITY);
  return { mediaType, data: url.slice(url.indexOf(",") + 1) };
}
