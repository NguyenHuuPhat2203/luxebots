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
import {
  fontOf,
  lineOf,
  type Pen,
  pathOf,
  TEXT_HALO_RATIO,
  TEXT_LINE_HEIGHT,
  type TextMark,
} from "../picture_marks.ts";
import { naturalSizeOf } from "../mark_painting.ts";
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

const NOTE_ID_PREFIX = "note-";
const PART_CORNER_RADIUS = 5;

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
      <div className="canvas-stage" ref={host}>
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
      className={onSpot ? "canvas-stage noting" : "canvas-stage"}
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
    <div className="canvas-broken" role="alert">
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
          className="canvas-pin"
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
      className="canvas-overlay"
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
