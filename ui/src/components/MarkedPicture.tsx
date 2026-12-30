import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  type ReactNode,
  type RefObject,
  useEffect,
  useRef,
  useState,
} from "react";
import type { FigureVersion, FigureMark } from "../../../src/core/wire.ts";
import {
  type Look,
  type FigureNote,
  panned,
  type Size,
  type Spot,
  toBox,
  toSpot,
  WHOLE,
  zoomed,
} from "../canvas_view.ts";
import type { Sides } from "../chart_hit_test.ts";
import {
  begun,
  fontOf,
  grown,
  lineOf,
  type Pen,
  pathOf,
  shifted,
  slight,
} from "../picture_marks.ts";
import type { Box, Drawn } from "../mermaid.ts";

export const ZOOM_STEP = 1.4; // one press of a zoom button

const ARROWS: Record<string, { x: number; y: number }> = {
  ArrowLeft: { x: 60, y: 0 },
  ArrowRight: { x: -60, y: 0 },
  ArrowUp: { x: 0, y: 60 },
  ArrowDown: { x: 0, y: -60 },
};

/** What the human does to a picture by hand. */
export type StageEdit = {
  /** what is drawn with now; null: the pointer takes hold of what is there */
  pen: Pen | null;
  marks: readonly FigureMark[];
  /** the marks changed; one `group` is one thing to undo */
  onMarks: (marks: FigureMark[], group?: string) => void;
  /** the boxes and arrows of a flowchart; null: it is none */
  drawn: Pick<Drawn, "boxes" | "arrows"> | null;
  /** a part was clicked, by its name: `mark:<i>`, `box:<id>`, `arrow:<name>` */
  onPart: (part: string, sides: Sides) => void;
  /** the picked part, or the first of two boxes being joined */
  on: string | null;
  /** a click beside every part, in place of a note: a new box goes there; null: a note does */
  onSpot: (() => void) | null;
};

type Held = {
  x: number;
  y: number;
  moved: boolean;
  part: string | null;
  mark: FigureMark | null;
  from: Spot | null;
};

/** A picture in its box. It follows the mouse (drag, wheel) and the keys (arrows, + and -, 0 for all of it), and a click on
 *  it calls `onSpot`; a PDF or a page is a frame that scrolls by itself. `zoomOn`: the element whose `zoom` events (the
 *  buttons) this one answers, since only it knows its size. With `edit` a click takes the part it is on, a drag moves a mark,
 *  and a pen draws one. `why`: a diagram that could not be drawn. */
export default function Stage(p: {
  f: FigureVersion;
  /** the picture; null: it is not drawn yet, or it is none */
  src: string | null;
  why?: string;
  look: Look;
  setLook: (fn: (l: Look) => Look) => void;
  notes: readonly FigureNote[];
  onSpot: ((s: Spot) => void) | null;
  zoomOn: RefObject<HTMLDivElement | null> | null;
  edit?: StageEdit;
  /** asks the agent to correct a diagram that could not be drawn */
  onFix?: (why: string) => void;
}) {
  const { f, src, why = "", look, setLook, zoomOn, edit } = p;
  const host = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<Size | null>(null);
  const [pic, setPic] = useState<Size | null>(null);
  const drag = useRef<Held | null>(null);
  // the mark being drawn or moved, before it is let go
  const [held, setHeld] = useState<{ i: number; mark: FigureMark } | null>(null);
  useEffect(() => {
    const el = host.current;
    if (!el) return;
    const ro = new ResizeObserver(() => setBox({ w: el.clientWidth, h: el.clientHeight }));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const inBox = (e: { clientX: number; clientY: number }) => {
    const r = host.current?.getBoundingClientRect();
    return { x: e.clientX - (r?.left ?? 0), y: e.clientY - (r?.top ?? 0) };
  };
  useEffect(() => {
    const el = host.current;
    const on = zoomOn?.current;
    if (!el || !box || !pic) return;
    const wheel = (e: WheelEvent) => {
      e.preventDefault(); // the pane does not scroll under it
      const r = el.getBoundingClientRect();
      const at = { x: e.clientX - r.left, y: e.clientY - r.top };
      setLook((l) => zoomed(l, Math.exp(-e.deltaY * 0.0015), pic, box, at));
    };
    const button = (e: Event) =>
      setLook((l) => zoomed(l, (e as CustomEvent<number>).detail, pic, box));
    el.addEventListener("wheel", wheel, { passive: false });
    on?.addEventListener("zoom", button);
    return () => {
      el.removeEventListener("wheel", wheel);
      on?.removeEventListener("zoom", button);
    };
  }, [box, pic, setLook, zoomOn]);
  const picture = f.kind === "image" || f.kind === "diagram";
  if (!picture || src === null)
    return (
      <div className="cv-stage" ref={host}>
        {!picture ? (
          <iframe
            title={f.title}
            src={f.url}
            sandbox={f.kind === "page" ? "allow-scripts" : undefined}
            referrerPolicy="no-referrer"
          />
        ) : why ? (
          <div className="cv-broken" role="alert">
            This diagram could not be drawn.
            <pre>{why}</pre>
            {p.onFix && (
              <button type="button" onClick={() => p.onFix?.(why)}>
                Ask the agent to correct it
              </button>
            )}
          </div>
        ) : (
          <p role="status">Drawing…</p>
        )}
      </div>
    );
  /** The point of the picture under the mouse, also beside it. */
  const spotAt = (e: { clientX: number; clientY: number }): Spot => {
    const [o, x] = [place({ x: 0, y: 0 }), place({ x: 1, y: 1 })];
    const at = inBox(e);
    return { x: (at.x - o.left) / (x.left - o.left), y: (at.y - o.top) / (x.top - o.top) };
  };
  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    const on = e.target as Element;
    if (e.button !== 0 || on.closest("button")) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const from = edit && box && pic ? spotAt(e) : null;
    const pen = edit?.pen ?? null;
    const part = pen ? null : (on.closest("[data-part]")?.getAttribute("data-part") ?? null);
    const mark = pen && from ? begun(pen, from) : null;
    drag.current = { x: e.clientX, y: e.clientY, moved: false, part, mark, from };
  };
  const move = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d || !box || !pic) return;
    const by = { x: e.clientX - d.x, y: e.clientY - d.y };
    if (!d.moved && Math.hypot(by.x, by.y) < 4) return; // a click with an unsteady hand
    d.moved = true;
    if (edit && d.mark) {
      d.mark = grown(d.mark, spotAt(e));
      return setHeld({ i: edit.marks.length, mark: d.mark });
    }
    if (edit && d.from && d.part?.startsWith("mark:")) {
      const i = Number(d.part.slice(5));
      const to = spotAt(e);
      return setHeld({ i, mark: shifted(edit.marks[i], to.x - d.from.x, to.y - d.from.y) });
    }
    drag.current = { ...d, x: e.clientX, y: e.clientY };
    setLook((l) => panned(l, by, pic, box));
  };
  const up = (e: ReactPointerEvent) => {
    const d = drag.current;
    drag.current = null;
    setHeld(null);
    if (!d || !box || !pic) return;
    if (edit && d.mark) {
      if (slight(d.mark, pic)) return;
      const i = edit.marks.length;
      edit.onMarks([...edit.marks, d.mark], `drawn ${i}`);
      const at = {
        left: e.clientX,
        right: e.clientX + 40,
        top: e.clientY - 12,
        bottom: e.clientY + 12,
      };
      if (d.mark.k === "text") edit.onPart(`mark:${i}`, at);
      return;
    }
    if (d.moved) {
      if (edit && held && d.part?.startsWith("mark:"))
        edit.onMarks(edit.marks.with(held.i, held.mark));
      return;
    }
    if (edit && d.part) {
      const el = host.current?.querySelector(`[data-part="${CSS.escape(d.part)}"]`);
      return edit.onPart(d.part, el?.getBoundingClientRect() ?? new DOMRect(e.clientX, e.clientY));
    }
    const spot = toSpot(inBox(e), look, pic, box);
    if (spot) edit?.onSpot ? edit.onSpot() : p.onSpot?.(spot);
  };
  const key = (e: ReactKeyboardEvent) => {
    if (!box || !pic || e.target !== e.currentTarget || e.ctrlKey || e.metaKey) return;
    const by = ARROWS[e.key];
    if (by) setLook((l) => panned(l, by, pic, box));
    else if (e.key === "+" || e.key === "=") setLook((l) => zoomed(l, ZOOM_STEP, pic, box));
    else if (e.key === "-") setLook((l) => zoomed(l, 1 / ZOOM_STEP, pic, box));
    else if (e.key === "0") setLook(() => WHOLE);
    else return;
    e.preventDefault();
  };
  const place = (s: Spot) => {
    const at = box && pic ? toBox(s, look, pic, box) : { x: 0, y: 0 };
    return { left: at.x, top: at.y };
  };
  const corner = place({ x: 0, y: 0 });
  const far = place({ x: 1, y: 1 });
  const size = { ...corner, width: far.left - corner.left, height: far.top - corner.top };
  const marks = edit
    ? held
      ? [...edit.marks.slice(0, held.i), held.mark, ...edit.marks.slice(held.i + 1)]
      : edit.marks
    : [];
  return (
    // biome-ignore lint/a11y/useSemanticElements: a picture that is moved with the arrow keys, no form's group
    <div
      className={p.onSpot ? "cv-stage noting" : "cv-stage"}
      ref={host}
      data-pen={edit?.pen ?? undefined}
      role="group"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the keys that move and zoom the picture
      tabIndex={0}
      aria-label={`${f.title}: arrows move it, plus and minus zoom, 0 shows all of it`}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={() => {
        drag.current = null;
        setHeld(null);
      }}
      onKeyDown={key}
    >
      <img
        src={src}
        alt={f.title}
        draggable={false}
        style={size}
        onLoad={(e) =>
          setPic({
            w: e.currentTarget.naturalWidth || 300, // an SVG that says no size
            h: e.currentTarget.naturalHeight || 150,
          })
        }
      />
      {pic && edit && (
        <svg className="cv-over" viewBox={`0 0 ${pic.w} ${pic.h}`} style={size} aria-hidden="true">
          {edit.drawn?.arrows.map((a) => (
            <Part key={a.name} name={`arrow:${a.name}`} on={edit.on}>
              <path className="near" d={a.path} />
              {a.label && <Veil box={a.label} />}
            </Part>
          ))}
          {edit.drawn?.boxes.map((b) => (
            <Part key={b.id} name={`box:${b.id}`} on={edit.on}>
              <Veil box={b} />
            </Part>
          ))}
          {marks.map((m, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a mark has no name but its place
            <Part key={i} name={`mark:${i}`} on={edit.on}>
              <Mark m={m} pic={pic} />
            </Part>
          ))}
        </svg>
      )}
      {pic &&
        p.notes.map(
          (n, i) =>
            n.at && (
              <button
                key={n.id}
                type="button"
                className="cv-pin"
                style={place(n.at)}
                aria-label={`Go to note ${i + 1}`}
                onClick={() => document.getElementById(`note-${n.id}`)?.focus()}
              >
                {i + 1}
              </button>
            ),
        )}
    </div>
  );
}

const Part = (p: { name: string; on: string | null; children: ReactNode }) => (
  <g data-part={p.name} data-on={p.on === p.name || undefined}>
    {p.children}
  </g>
);
const Veil = ({ box }: { box: Box }) => (
  <rect className="veil" x={box.x} y={box.y} width={box.w} height={box.h} rx={5} />
);

/** A mark as it is drawn into the picture when it is saved (`flatten`). */
function Mark({ m, pic }: { m: FigureMark; pic: Size }) {
  const wide = lineOf(pic);
  if (m.k === "text") {
    const font = fontOf(pic);
    return (
      <text x={m.x * pic.w} y={m.y * pic.h} fill={m.c} fontSize={font} strokeWidth={font / 5}>
        {m.t.split("\n").map((line, i) => (
          // biome-ignore lint/suspicious/noArrayIndexKey: the lines of one text
          <tspan key={i} x={m.x * pic.w} dy={i === 0 ? 0 : font * 1.3}>
            {line || " "}
          </tspan>
        ))}
      </text>
    );
  }
  const d = pathOf(m, pic);
  return (
    <>
      <path className="near" d={d} />
      <path d={d} stroke={m.c} strokeWidth={wide} />
    </>
  );
}

const LONG = 2000; // the longest side of a drawing without a size of its own, in pixels

/** The picture at `src` with `marks` drawn into it, in its own size; a photo stays a JPEG. */
export async function flatten(
  src: string,
  marks: readonly FigureMark[],
): Promise<{ mediaType: "image/png" | "image/jpeg"; data: string }> {
  const img = new Image();
  img.src = src;
  await img.decode();
  const own = { w: img.naturalWidth || 300, h: img.naturalHeight || 150 };
  const k = /\.svg(&|$)/i.test(src) ? LONG / Math.max(own.w, own.h) : 1;
  const c = document.createElement("canvas");
  const s = { w: Math.round(own.w * k), h: Math.round(own.h * k) };
  Object.assign(c, { width: s.w, height: s.h });
  const g = c.getContext("2d");
  if (!g) throw new Error("no canvas");
  g.fillStyle = "#fff"; // a transparent picture is read on white, as the page shows it
  g.fillRect(0, 0, s.w, s.h);
  g.drawImage(img, 0, 0, s.w, s.h);
  g.lineJoin = "round";
  g.lineCap = "round";
  const font = fontOf(s);
  g.font = `600 ${font}px "Segoe UI", system-ui, sans-serif`;
  for (const m of marks) {
    g.lineWidth = lineOf(s);
    g.strokeStyle = m.c;
    if (m.k !== "text") {
      g.stroke(new Path2D(pathOf(m, s)));
      continue;
    }
    m.t.split("\n").forEach((line, i) => {
      const [x, y] = [m.x * s.w, m.y * s.h + i * font * 1.3];
      g.lineWidth = font / 5;
      g.strokeStyle = "#fff";
      g.strokeText(line, x, y);
      g.fillStyle = m.c;
      g.fillText(line, x, y);
    });
  }
  const type = /\.jpe?g(&|$)/i.test(src) ? "image/jpeg" : "image/png";
  const url = c.toDataURL(type, 0.92);
  return { mediaType: type, data: url.slice(url.indexOf(",") + 1) };
}
