import {
  type KeyboardEvent as ReactKeyboardEvent,
  type PointerEvent as ReactPointerEvent,
  useEffect,
  useRef,
  useState,
} from "react";
import type { Figure } from "../../../src/core/wire.ts";
import { call } from "../api.ts";
import {
  type Look,
  type Note,
  notesText,
  panned,
  type Size,
  type Spot,
  type Stack,
  toBox,
  toSpot,
  WHOLE,
  zoomed,
} from "../canvas.ts";
import type { Draft, Pic } from "../compose.ts";
import Icon from "./Icon.tsx";

/** The notes written on each figure and not sent, by its address: kept while the page lives, for the tab picked again. */
const drafts = new Map<string, Note[]>();

const STEP = 1.4; // one press of a zoom button

/** One figure, filling the pane: its versions, another figure beside it (`Compare with`; both show the same part), and the
 *  notes the human writes on it. A click on the picture leaves a numbered note there; Send takes the notes, with the
 *  picture marked, to the agent as one message. */
export default function FigureView(p: {
  stack: Stack;
  /** the address of the version shown */
  shown: string;
  others: readonly Stack[];
  titles: Readonly<Record<string, string>>;
  onOpen: (url: string) => void;
  onRemoved: () => void;
  onSend: (draft: Draft) => void;
}) {
  const { versions } = p.stack;
  const at = versions.findLastIndex((v) => v.url === p.shown); // two versions of the same bytes have one address
  const f = versions[at];
  const [look, setLook] = useState<Look>(WHOLE);
  const [beside, setBeside] = useState("");
  const [notes, setNotes] = useState(() => drafts.get(f.url) ?? []);
  const [ofNotes, setOfNotes] = useState(f.url);
  if (ofNotes !== f.url) {
    setOfNotes(f.url); // another version: its own notes
    setNotes(drafts.get(f.url) ?? []);
  }
  // the newest version was on screen and a newer one came: it takes its place, unless a note is being written
  const newest = versions[versions.length - 1].url;
  const seen = useRef(newest);
  const { onOpen } = p;
  useEffect(() => {
    if (seen.current === f.url && newest !== f.url && notes.length === 0) onOpen(newest);
    seen.current = newest;
  }, [newest, f.url, notes.length, onOpen]);
  const [failed, setFailed] = useState("");
  const [sending, setSending] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const keep = (next: Note[]) => {
    drafts.set(f.url, next);
    setNotes(next);
  };
  const add = (spot: Spot | null) =>
    keep([...notes, { id: crypto.randomUUID(), at: spot, text: "" }]);
  const written = notes.filter((n) => n.text.trim() !== "");
  const send = async () => {
    setSending(true);
    try {
      const images = f.kind === "image" ? [await marked(f, written)] : [];
      keep([]);
      p.onSend({ text: notesText(f, at + 1, written), images });
    } catch {
      setFailed("The picture could not be drawn, so the notes were not sent.");
    } finally {
      setSending(false);
    }
  };
  const remove = async () => {
    if (!confirm("Take this version off the Canvas? The project's own file stays.")) return;
    const r = await call(`/api/canvas/${f.id}`, { method: "DELETE" });
    if (!r.ok) return setFailed(r.error);
    p.onOpen((versions[at - 1] ?? versions[at + 1])?.url ?? "");
    p.onRemoved();
  };
  const other = [p.stack, ...p.others].flatMap((s) => s.versions).find((v) => v.url === beside);
  const zoom = (by: number) => () =>
    root.current?.dispatchEvent(new CustomEvent("zoom", { detail: by }));
  const picture = f.kind === "image";
  return (
    <div className="canvas figure" ref={root}>
      <div className="cv-bar">
        <button
          type="button"
          className="ib"
          title="All figures"
          aria-label="All figures"
          onClick={() => p.onOpen("")}
        >
          <Icon name="chevron-left" />
        </button>
        <h2 title={f.file ?? f.title}>{f.title}</h2>
        {picture && (
          <>
            <button
              type="button"
              className="ib"
              title="Zoom out"
              aria-label="Zoom out"
              disabled={look.zoom <= 1}
              onClick={zoom(1 / STEP)}
            >
              <Icon name="minus" />
            </button>
            <button
              type="button"
              className="ghost"
              title="Show all of it"
              onClick={() => setLook(WHOLE)}
            >
              Fit
            </button>
            <button
              type="button"
              className="ib"
              title="Zoom in"
              aria-label="Zoom in"
              onClick={zoom(STEP)}
            >
              <Icon name="plus" />
            </button>
          </>
        )}
        <button
          type="button"
          className="ib"
          title="Full screen (Esc leaves it)"
          aria-label="Full screen"
          onClick={() =>
            void (document.fullscreenElement
              ? document.exitFullscreen()
              : root.current?.requestFullscreen())
          }
        >
          <Icon name="maximize" />
        </button>
        <a
          className="ib"
          href={f.url}
          download={`${f.title}${f.url.slice(f.url.lastIndexOf("."))}`}
          title="Save the file"
          aria-label="Save the file"
        >
          <Icon name="download" />
        </a>
        {f.id !== null && (
          <button
            type="button"
            className="ib"
            title="Take it off the Canvas"
            aria-label="Take it off the Canvas"
            onClick={() => void remove()}
          >
            <Icon name="trash-2" />
          </button>
        )}
      </div>
      <div className="cv-bar">
        {versions.length > 1 && (
          <fieldset className="seg" aria-label="Version">
            {versions.map((v, i) => (
              <label key={v.url + v.id}>
                <input
                  type="radio"
                  name="canvas-version"
                  checked={v === f}
                  onChange={() => p.onOpen(v.url)}
                />
                v{i + 1}
              </label>
            ))}
          </fieldset>
        )}
        <select
          aria-label="Compare with"
          value={other ? beside : ""}
          onChange={(e) => setBeside(e.target.value)}
        >
          <option value="">Compare with…</option>
          {versions.map(
            (v, i) =>
              v !== f && (
                <option key={v.url + v.id} value={v.url}>
                  Version {i + 1}
                </option>
              ),
          )}
          {p.others.map((s) => (
            <option key={s.key} value={s.last.url}>
              {[s.last.title, p.titles[s.last.chat ?? ""]].filter(Boolean).join(" · ")}
            </option>
          ))}
        </select>
      </div>
      <div className="cv-stages">
        <Stage f={f} look={look} setLook={setLook} notes={notes} onSpot={add} zoomOn={root} />
        {other && (
          <Stage f={other} look={look} setLook={setLook} notes={[]} onSpot={null} zoomOn={null} />
        )}
      </div>
      <div className="cv-notes">
        {notes.length === 0 ? (
          <p>
            {picture
              ? "Click the picture to leave a note there. Drag to move it, scroll to zoom."
              : "Write what to change, and send it to the agent."}
          </p>
        ) : (
          <ol>
            {notes.map((n, i) => (
              <li key={n.id}>
                <b className="cv-pin">{i + 1}</b>
                <textarea
                  id={`note-${n.id}`}
                  rows={1}
                  // biome-ignore lint/a11y/noAutofocus: the human just made this note, to write in it
                  autoFocus={n.text === ""}
                  aria-label={`Note ${i + 1}`}
                  placeholder="What should change here?"
                  value={n.text}
                  onChange={(e) =>
                    keep(notes.map((x) => (x === n ? { ...x, text: e.target.value } : x)))
                  }
                />
                <button
                  type="button"
                  className="ib"
                  title={`Delete note ${i + 1}`}
                  aria-label={`Delete note ${i + 1}`}
                  onClick={() => keep(notes.filter((x) => x !== n))}
                >
                  <Icon name="x" />
                </button>
              </li>
            ))}
          </ol>
        )}
        {failed && <p role="alert">{failed}</p>}
        <div className="cv-send">
          <button type="button" onClick={() => add(null)}>
            Add a note
          </button>
          {notes.length > 0 && (
            <button
              type="button"
              className="primary"
              disabled={written.length === 0 || sending}
              onClick={() => void send()}
            >
              Send to the agent
            </button>
          )}
        </div>
      </div>
    </div>
  );
}

const ARROWS: Record<string, { x: number; y: number }> = {
  ArrowLeft: { x: 60, y: 0 },
  ArrowRight: { x: -60, y: 0 },
  ArrowUp: { x: 0, y: 60 },
  ArrowDown: { x: 0, y: -60 },
};

/** The figure in its box. A picture follows the mouse (drag, wheel) and the keys (arrows, + and -, 0 for all of it), and a
 *  click on it calls `onSpot`; a PDF or a page is a frame that scrolls by itself. `zoomOn`: the element whose `zoom`
 *  events (the buttons) this one answers, since only it knows its size. */
function Stage(p: {
  f: Figure;
  look: Look;
  setLook: (fn: (l: Look) => Look) => void;
  notes: readonly Note[];
  onSpot: ((s: Spot) => void) | null;
  zoomOn: React.RefObject<HTMLDivElement | null> | null;
}) {
  const { f, look, setLook, zoomOn } = p;
  const host = useRef<HTMLDivElement>(null);
  const [box, setBox] = useState<Size | null>(null);
  const [pic, setPic] = useState<Size | null>(null);
  const drag = useRef<{ x: number; y: number; moved: boolean } | null>(null);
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
  if (f.kind !== "image")
    return (
      <div className="cv-stage" ref={host}>
        <iframe
          title={f.title}
          src={f.url}
          sandbox={f.kind === "page" ? "allow-scripts" : undefined}
          referrerPolicy="no-referrer"
        />
      </div>
    );
  const down = (e: ReactPointerEvent<HTMLDivElement>) => {
    if (e.button !== 0 || (e.target as Element).closest("button")) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    drag.current = { x: e.clientX, y: e.clientY, moved: false };
  };
  const move = (e: ReactPointerEvent) => {
    const d = drag.current;
    if (!d || !box || !pic) return;
    const by = { x: e.clientX - d.x, y: e.clientY - d.y };
    if (!d.moved && Math.hypot(by.x, by.y) < 4) return; // a click with an unsteady hand
    drag.current = { x: e.clientX, y: e.clientY, moved: true };
    setLook((l) => panned(l, by, pic, box));
  };
  const up = (e: ReactPointerEvent) => {
    const d = drag.current;
    drag.current = null;
    if (!d || d.moved || !box || !pic) return;
    const spot = toSpot(inBox(e), look, pic, box);
    if (spot) p.onSpot?.(spot);
  };
  const key = (e: ReactKeyboardEvent) => {
    if (!box || !pic || e.target !== e.currentTarget || e.ctrlKey || e.metaKey) return;
    const by = ARROWS[e.key];
    if (by) setLook((l) => panned(l, by, pic, box));
    else if (e.key === "+" || e.key === "=") setLook((l) => zoomed(l, STEP, pic, box));
    else if (e.key === "-") setLook((l) => zoomed(l, 1 / STEP, pic, box));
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
  return (
    // biome-ignore lint/a11y/useSemanticElements: a picture that is moved with the arrow keys, no form's group
    <div
      className={p.onSpot ? "cv-stage noting" : "cv-stage"}
      ref={host}
      role="group"
      // biome-ignore lint/a11y/noNoninteractiveTabindex: the keys that move and zoom the picture
      tabIndex={0}
      aria-label={`${f.title}: arrows move it, plus and minus zoom, 0 shows all of it`}
      onPointerDown={down}
      onPointerMove={move}
      onPointerUp={up}
      onPointerCancel={() => {
        drag.current = null;
      }}
      onKeyDown={key}
    >
      <img
        src={f.url}
        alt={f.title}
        draggable={false}
        style={{ ...corner, width: far.left - corner.left, height: far.top - corner.top }}
        onLoad={(e) =>
          setPic({
            w: e.currentTarget.naturalWidth || 300, // an SVG that says no size
            h: e.currentTarget.naturalHeight || 150,
          })
        }
      />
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

const SIDE = 1600; // the longest side of the marked picture, in pixels

/** The picture of `f` with a numbered dot where each note stands, as the message carries it. */
async function marked(f: Figure, notes: readonly Note[]): Promise<Pic> {
  const img = new Image();
  img.src = f.url;
  await img.decode();
  const w = img.naturalWidth || 300;
  const h = img.naturalHeight || 150;
  const k = f.url.endsWith(".svg") ? SIDE / Math.max(w, h) : Math.min(1, SIDE / Math.max(w, h));
  const c = document.createElement("canvas");
  c.width = Math.round(w * k);
  c.height = Math.round(h * k);
  const g = c.getContext("2d");
  if (!g) throw new Error("no canvas");
  g.fillStyle = "#fff"; // a transparent picture is read on white, as the pane shows it
  g.fillRect(0, 0, c.width, c.height);
  g.drawImage(img, 0, 0, c.width, c.height);
  const r = Math.max(11, Math.max(c.width, c.height) / 70);
  g.font = `700 ${r * 1.2}px sans-serif`;
  g.textAlign = "center";
  g.textBaseline = "middle";
  notes.forEach((n, i) => {
    if (!n.at) return;
    const [x, y] = [n.at.x * c.width, n.at.y * c.height];
    g.beginPath();
    g.arc(x, y, r, 0, 2 * Math.PI);
    g.fillStyle = "#ffcb47";
    g.fill();
    g.lineWidth = r / 6;
    g.strokeStyle = "#2a1e00";
    g.stroke();
    g.fillStyle = "#2a1e00";
    g.fillText(String(i + 1), x, y);
  });
  const url = c.toDataURL("image/jpeg", 0.92);
  return { media_type: "image/jpeg", data: url.slice(url.indexOf(",") + 1), name: f.title };
}
