import { type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import type {
  FigureVersion,
  FigureEdit,
  FigureEdited,
  FigureMark,
} from "../../../src/core/wire.ts";
import { request, post } from "../api.ts";
import type { Intent } from "../ask_text.ts";
import { useOpenFile } from "../blocks/Frame.tsx";
import {
  type Look,
  type FigureNote,
  notesText,
  type Spot,
  type Stack,
  WHOLE,
} from "../canvas_view.ts";
import { type Picked, type Pin, type ChartSpec, selects } from "../chart.ts";
import { axisTitle, changesOf, markText, nameOf } from "../chart_edits.ts";
import type { ChartPart, Sides } from "../chart_hit_test.ts";
import type { Draft, Pic } from "../composer.ts";
import {
  added,
  edgeAt,
  edgesOf,
  type Flow,
  joined,
  readFlow,
  writeFlow,
} from "../mermaid_flowchart.ts";
import { PENS, type Pen } from "../picture_marks.ts";
import { useDrawing, useDrawn, useSource } from "../mermaid.ts";
import { pictureOf } from "../plotly.ts";
import { type Edited, useEdits } from "../useEdits.ts";
import AskNotes from "./AskNotes.tsx";
import Chart, { type ChartEdit, useSpec } from "./Chart.tsx";
import Icon, { type IconName } from "./Icon.tsx";
import PartBox from "./PartBox.tsx";
import {
  ChartPartControls,
  type FlowPart,
  FlowPartControls,
  MarkControls,
} from "./PartControls.tsx";
import Stage, { flatten, ZOOM_STEP, type StageEdit } from "./MarkedPicture.tsx";

/** The notes written on each figure and not sent, by its address: kept while the page lives, for the tab picked again. */
const drafts = new Map<string, FigureNote[]>();

const NO_MARKS: FigureMark[] = [];
const PEN_ICONS: Record<Pen, IconName> = {
  text: "type",
  arrow: "move-up-right",
  rect: "square",
  oval: "circle",
  pen: "pencil",
};
/** What the pointer does: draw, pick an area of a chart, add a box to a flowchart or join two. */
type Tool = Pen | "area" | "box" | "join";
const HINTS: Record<Tool, string> = {
  text: "Click where the words should be.",
  arrow: "Drag from where the arrow starts to what it points at.",
  rect: "Drag to draw a box.",
  oval: "Drag to draw an oval.",
  pen: "Hold the button and draw. Press the pencil again when you are done.",
  area: "Drag over the points you want to ask about.",
  box: "Click a box, and the new one comes after it. Click an empty spot for one by itself.",
  join: "Click the box the arrow starts from, then the one it leads to.",
};

/** A part that was clicked, and where it is. */
type Open = { at: Sides } & (
  | { k: "chart"; part: ChartPart }
  | { k: "flow"; part: FlowPart }
  | { k: "drawn"; i: number }
);

/** One figure, filling its tab: what it was made from, its versions, another figure beside it (`Compare with`; both pictures
 *  show the same part), and what the human does to it. A click on a part (a line of a chart, a box of a flowchart, a mark)
 *  opens `PartBox` beside it: change it there, or ask the agent about it. The tools draw. What is changed by hand is kept
 *  until it is saved as the next version. A click on the rest of a picture leaves a numbered note there; the notes go to the
 *  agent as one message, with the picture marked. The project's own pictures are shown with it too (`PictureFile`): one
 *  version, no other figures, nothing to change (`canvas` false). */
export default function FigureView(p: {
  stack: Stack;
  /** the address of the version shown */
  shown: string;
  others: readonly Stack[];
  titles: Readonly<Record<string, string>>;
  onOpen: (url: string) => void;
  /** it is one of the Canvas, not a file */
  canvas: boolean;
  /** the switch to the file's text, when it has one */
  views?: ReactNode;
  /** a version came or went */
  onChanged: () => void;
  onSend: (draft: Draft) => void;
}) {
  const { versions } = p.stack;
  const at = versions.findLastIndex((v) => v.url === p.shown); // two versions of the same bytes have one address
  const f = versions[at];
  const [look, setLook] = useState<Look>(WHOLE);
  const [beside, setBeside] = useState("");
  const noted = p.canvas ? f.url : p.stack.key; // a file written again keeps its notes
  const [notes, setNotes] = useState(() => drafts.get(noted) ?? []);
  const [ofNotes, setOfNotes] = useState(noted);
  const [tool, setTool] = useState<Tool | null>(null);
  const [open, setOpen] = useState<Open | null>(null);
  const [from, setFrom] = useState<string | null>(null); // the first of two boxes being joined
  const [asText, setAsText] = useState(false);
  if (ofNotes !== noted) {
    setOfNotes(noted); // another version: its own notes
    setNotes(drafts.get(noted) ?? []);
    setOpen(null);
    setFrom(null);
  }

  // what it holds, and what the human changed of it
  const chart = useSpec(f.kind === "chart" ? f.url : null, true);
  const source = useSource(f.kind === "diagram" ? f.url : null);
  const base: Edited | null =
    f.kind === "chart"
      ? chart.spec
      : f.kind === "diagram"
        ? source.text
        : (f.drawn?.marks ?? NO_MARKS);
  const edits = useEdits<Edited>(f.url, base);
  const { put, dirty } = edits;
  const hands = p.canvas && f.id !== null && f.kind !== "pdf" && f.kind !== "page";
  const lastSpec = useRef<ChartSpec | null>(null); // stays on the page until the next version is read
  if (f.kind === "chart" && edits.now) lastSpec.current = edits.now as ChartSpec;
  const spec = f.kind === "chart" ? lastSpec.current : null;
  const words = f.kind === "diagram" ? (edits.now as string | null) : null;
  const drawing = useDrawing(words);
  const flow = useMemo(() => (hands && words !== null ? readFlow(words) : null), [hands, words]);
  const marks = f.kind === "image" ? (edits.now as FigureMark[]) : NO_MARKS;
  const src = f.kind === "image" ? (f.drawn?.under ?? f.url) : (drawing.drawn?.src ?? null);

  // the newest version was on screen and a newer one came: it takes its place, unless something is being done to this one
  const newest = versions[versions.length - 1].url;
  const seen = useRef(newest);
  const { onOpen } = p;
  const busyHere = notes.length > 0 || dirty;
  useEffect(() => {
    if (seen.current === f.url && newest !== f.url && !busyHere) onOpen(newest);
    seen.current = newest;
  }, [newest, f.url, busyHere, onOpen]);

  const [failed, setFailed] = useState("");
  const [sending, setSending] = useState(false);
  const root = useRef<HTMLDivElement>(null);
  const keep = (next: FigureNote[]) => {
    drafts.set(noted, next);
    setNotes(next);
  };
  const add = (spot: Spot | null) =>
    keep([...notes, { id: crypto.randomUUID(), at: spot, text: "" }]);
  // the same point again takes its mark away, unless something is written on it
  const onPick = (pick: Picked) => {
    const has = notes.find((n) => n.pick?.words === pick.words);
    if (!has) keep([...notes, { id: crypto.randomUUID(), at: null, pick, text: "" }]);
    else if (has.text.trim() === "") keep(notes.filter((n) => n !== has));
  };
  const [fit, setFit] = useState(0);
  const pins = useMemo(() => notes.map((n) => n.pick?.pin ?? null), [notes]);
  const openFile = useOpenFile();

  /** The figure as it is changed, saved as its next version; null: it was not, and `failed` says why. */
  const save = async (): Promise<FigureEdited | null> => {
    const now = edits.now;
    if (now === null || base === null) return null;
    let body: FigureEdit;
    if (f.kind === "image") {
      const left = now as FigureMark[];
      body = {
        marks: left,
        ...(left.length > 0 ? { picture: await flatten(src ?? f.url, left) } : {}),
      };
    } else if (f.kind === "chart")
      body = { source: JSON.stringify(now), said: changesOf(base as ChartSpec, now as ChartSpec) };
    else body = { source: now as string };
    const r = await post<FigureEdited>(`/api/canvas/${f.id}`, body);
    if (!r.ok) {
      setFailed(`It was not saved: ${r.error}`);
      return null;
    }
    drafts.set(r.body.figure.url, notes);
    drafts.delete(f.url);
    edits.drop();
    p.onChanged();
    p.onOpen(r.body.figure.url);
    return r.body;
  };
  const onSave = async () => {
    setOpen(null);
    setSending(true);
    setFailed("");
    try {
      await save();
    } catch {
      setFailed("It was not saved: the picture could not be drawn.");
    } finally {
      setSending(false);
    }
  };
  /** Sends notes to the agent, with the figure as it is on the page: what was changed is saved first, so both see the same. */
  const send = async (intent: Intent, sent: readonly FigureNote[]) => {
    setOpen(null);
    setSending(true);
    setFailed("");
    try {
      const on = dirty ? await save() : { figure: f, version: at + 1 };
      if (!on) return;
      const g = on.figure;
      const picture = g.kind === "image" ? g.url : src;
      const images =
        picture !== null
          ? [await marked(g, picture, sent)]
          : spec
            ? [await drawn(g, spec, sent)]
            : [];
      const left = notes.filter((n) => !sent.includes(n));
      drafts.set(p.canvas ? g.url : noted, left);
      setNotes(left);
      p.onSend({ text: notesText(g, p.canvas ? on.version : null, sent, intent), images });
    } catch {
      setFailed("The picture could not be drawn, so the notes were not sent.");
    } finally {
      setSending(false);
    }
  };
  const remove = async () => {
    if (!confirm("Take this version off the Canvas? The project's own file stays.")) return;
    const r = await request(`/api/canvas/${f.id}`, { method: "DELETE" });
    if (!r.ok) return setFailed(r.error);
    edits.drop();
    p.onOpen((versions[at - 1] ?? versions[at + 1])?.url ?? "");
    p.onChanged();
  };

  // the keys that go on while a figure is changed; a field keeps its own
  const keys = useRef((_: KeyboardEvent) => {});
  keys.current = (e) => {
    if (
      (e.target as Element | null)?.closest?.("input, textarea, [contenteditable], .monaco-editor")
    )
      return;
    const key = e.key.toLowerCase();
    if (e.key === "Escape" && tool && !open) {
      setTool(null);
      setFrom(null);
    } else if ((e.ctrlKey || e.metaKey) && (key === "z" || key === "y")) {
      setOpen(null);
      (key === "y" || e.shiftKey ? edits.redo : edits.undo)?.();
    } else if ((e.key === "Delete" || e.key === "Backspace") && open)
      root.current?.querySelector<HTMLButtonElement>(".part-delete")?.click();
    else return;
    e.preventDefault();
  };
  useEffect(() => {
    if (!hands) return;
    const on = (e: KeyboardEvent) => keys.current(e);
    document.addEventListener("keydown", on, true);
    return () => document.removeEventListener("keydown", on, true);
  }, [hands]);

  const pick = (t: Tool) => () => {
    setOpen(null);
    setFrom(null);
    setTool(tool === t ? null : t);
  };
  const putFlow = useCallback((next: Flow, group?: string) => put(writeFlow(next), group), [put]);
  const chartEdit: ChartEdit | undefined =
    hands && base !== null && tool !== "area"
      ? {
          pen: tool !== null && tool in PENS ? (tool as Pen) : null,
          onSpec: put,
          onPart: (part, sides) => setOpen({ k: "chart", part, at: sides }),
          onDrawn: () => tool !== "pen" && setTool(null),
        }
      : undefined;
  const arrows = drawing.drawn?.arrows;
  const inFlow = flow !== null && drawing.of === words; // the picture is of these words
  const stageEdit: StageEdit | undefined = hands
    ? {
        pen: f.kind === "image" && tool !== null && tool in PENS ? (tool as Pen) : null,
        marks,
        onMarks: (next, group) => {
          put(next, group);
          if (tool !== "pen") setTool(null);
        },
        drawn: inFlow ? drawing.drawn : null,
        on:
          from !== null
            ? `box:${from}`
            : open?.k === "drawn"
              ? `mark:${open.i}`
              : open?.k === "flow"
                ? nameOfPart(open.part, flow, arrows)
                : null,
        onPart: (name, sides) => {
          const [kind, id] = [name.slice(0, name.indexOf(":")), name.slice(name.indexOf(":") + 1)];
          if (kind === "mark") return setOpen({ k: "drawn", i: Number(id), at: sides });
          if (!flow || !arrows) return;
          if (kind === "arrow") {
            const i =
              edgeAt(
                flow,
                arrows.map((a) => a.name),
              )[arrows.findIndex((a) => a.name === id)] ?? -1;
            if (i >= 0 && tool === null) setOpen({ k: "flow", part: { k: "edge", i }, at: sides });
            return;
          }
          if (tool === "box") return newBox(id, sides);
          if (tool !== "join") return setOpen({ k: "flow", part: { k: "node", id }, at: sides });
          if (from === null) return setFrom(id);
          if (from !== id) putFlow(joined(flow, from, id));
          setFrom(null);
          setTool(null);
        },
        onSpot:
          tool === "box"
            ? () =>
                newBox(
                  null,
                  root.current?.querySelector(".cv-stage")?.getBoundingClientRect() ??
                    new DOMRect(),
                )
            : null,
      }
    : undefined;
  const newBox = (after: string | null, sides: Sides) => {
    if (!flow) return;
    const { flow: next, id } = added(flow, after, "New step");
    putFlow(next, `node ${id}`);
    setTool(null);
    setOpen({ k: "flow", part: { k: "node", id }, at: sides });
  };

  /** What is picked, in words: for the human, for the agent, and where it is in the picture. */
  const picked = (o: Open): { label: string; words: string; pin: Pin | null; at: Spot | null } => {
    if (o.k === "chart") {
      const { part } = o;
      if (part.k === "trace") {
        if (part.point) return { ...part.point, at: null };
        const name = part.slice?.name ?? (spec ? nameOf(spec, part.i) : "") ?? "";
        const what = part.slice ? "the slice" : "the series";
        return {
          label: name || `Series ${part.i + 1}`,
          words: `${what} "${name || part.i}"`,
          pin: null,
          at: null,
        };
      }
      if (part.k === "title") return { label: "Title", words: "its title", pin: null, at: null };
      if (part.k === "axis") {
        const name = spec ? axisTitle(spec, part.axis) : "";
        const which = `${part.axis.replace("axis", "").toUpperCase()} axis`;
        return {
          label: which,
          words: `the ${which.toLowerCase()}${name && ` "${name}"`}`,
          pin: null,
          at: null,
        };
      }
      const text = spec ? markText(spec, part.mark).trim() : "";
      return {
        label: "Drawn on it",
        words: `what is drawn there${text && `: "${text}"`}`,
        pin: null,
        at: null,
      };
    }
    const spot = spotOf(root.current, o.at);
    if (o.k === "drawn") {
      const m = marks[o.i];
      return {
        label: "Drawn on it",
        words: `what I drew there${m?.k === "text" ? `: "${m.t}"` : ""}`,
        pin: null,
        at: spot,
      };
    }
    const box = (id: string) => flow?.nodes.get(id)?.text ?? id;
    if (o.part.k === "node")
      return { label: "Box", words: `the box "${box(o.part.id)}"`, pin: null, at: spot };
    const e = flow ? edgesOf(flow)[o.part.i] : undefined;
    return {
      label: "Arrow",
      words: e ? `the arrow from "${box(e.from)}" to "${box(e.to)}"` : "an arrow",
      pin: null,
      at: spot,
    };
  };
  const onAsk = (o: Open) => (text: string, now: boolean) => {
    const { at: spot, ...what } = picked(o);
    const note: FigureNote = { id: crypto.randomUUID(), at: spot, pick: what, text };
    setOpen(null);
    if (now) void send("change", [note]);
    else keep([...notes, note]);
  };

  const other = [p.stack, ...p.others].flatMap((s) => s.versions).find((v) => v.url === beside);
  const zoom = (by: number) => () =>
    root.current?.dispatchEvent(new CustomEvent("zoom", { detail: by }));
  const picture = f.kind === "image" || f.kind === "diagram";
  const savePicture = async () => {
    if (!spec) return;
    const a = document.createElement("a");
    a.href = await pictureOf(spec);
    a.download = `${f.title}.png`;
    a.click();
  };
  const made = (file: string) =>
    openFile && !/^(\/|[a-z]:)/i.test(file) ? (
      <button key={file} type="button" title={`Open ${file}`} onClick={() => openFile({ file })}>
        {file}
      </button>
    ) : (
      <span key={file}>{file}</span>
    );
  const press = (t: Tool, icon: IconName, title: string) => (
    <button
      key={t}
      type="button"
      className="ib"
      title={title}
      aria-label={title}
      aria-pressed={tool === t}
      onClick={pick(t)}
    >
      <Icon name={icon} />
    </button>
  );
  const doIt = (icon: IconName, title: string, does: (() => void) | null) => (
    <button
      type="button"
      className="ib"
      title={title}
      aria-label={title}
      disabled={does === null}
      onClick={() => {
        setOpen(null);
        does?.();
      }}
    >
      <Icon name={icon} />
    </button>
  );
  const goneOpen = () => setOpen(null);
  return (
    <div className="canvas figure" ref={root}>
      <div className="cv-bar">
        <h2 title={f.file ?? f.title}>{f.title}</h2>
        {dirty && (
          <button
            type="button"
            className="primary"
            title="Keep what you changed; the versions before it stay"
            disabled={sending || (f.kind === "diagram" && drawing.why !== "")}
            onClick={() => void onSave()}
          >
            Save as v{versions.length + 1}
          </button>
        )}{" "}
        {picture && (
          <>
            <button
              type="button"
              className="ib"
              title="Zoom out"
              aria-label="Zoom out"
              disabled={look.zoom <= 1}
              onClick={zoom(1 / ZOOM_STEP)}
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
              onClick={zoom(ZOOM_STEP)}
            >
              <Icon name="plus" />
            </button>
          </>
        )}
        {f.kind === "chart" && (
          <button
            type="button"
            className="ghost"
            title="Show all of it"
            onClick={() => setFit(fit + 1)}
          >
            Fit
          </button>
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
        {f.kind === "chart" ? (
          <button
            type="button"
            className="ib"
            title="Save as a picture"
            aria-label="Save as a picture"
            disabled={!spec}
            onClick={() => void savePicture()}
          >
            <Icon name="download" />
          </button>
        ) : (
          <a
            className="ib"
            href={f.kind === "diagram" ? (src ?? f.url) : f.url}
            download={
              f.kind === "diagram"
                ? `${f.title}.svg`
                : p.canvas
                  ? f.title.replace(/\.\w{3,4}$/, "") + f.url.slice(f.url.lastIndexOf("."))
                  : f.title
            }
            title="Save the file"
            aria-label="Save the file"
          >
            <Icon name="download" />
          </a>
        )}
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
        {p.views}
      </div>
      {p.canvas && (
        <div className="cv-bar">
          {(hands || (spec && selects(spec))) && (
            <div className="cv-tools" role="toolbar" aria-label="Tools">
              {hands &&
                f.kind !== "diagram" &&
                (Object.keys(PENS) as Pen[]).map((t) => press(t, PEN_ICONS[t], PENS[t]))}
              {spec &&
                selects(spec) &&
                press("area", "square-dashed-mouse-pointer", "Pick the points of an area")}
              {flow && press("box", "square-plus", "Add a box")}
              {flow && press("join", "spline", "Join two boxes with an arrow")}
              {hands && f.kind === "diagram" && (
                <button
                  type="button"
                  className="ib"
                  title="Change it as text"
                  aria-label="Change it as text"
                  aria-pressed={asText}
                  onClick={() => {
                    setOpen(null);
                    setAsText(!asText);
                  }}
                >
                  <Icon name="code-xml" />
                </button>
              )}
              {(edits.undo || edits.redo) && (
                <>
                  <i />
                  {doIt("undo-2", "Undo (Ctrl+Z)", edits.undo)}
                  {doIt("redo-2", "Redo (Ctrl+Y)", edits.redo)}
                </>
              )}
            </div>
          )}
          {versions.length > 1 && (
            <fieldset className="seg" aria-label="Version">
              {versions.map((v, i) => (
                <label key={v.url + v.id} title={v.hand === null ? undefined : "Changed by you"}>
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
          {(versions.length > 1 || p.others.length > 0) && (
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
          )}
        </div>
      )}
      {(f.script || f.data.length > 0) && (
        <p className="cv-made">
          {f.script && <>Made by {made(f.script)}</>}
          {f.data.length > 0 && <>{f.script ? " from " : "Made from "}</>}
          {f.data.flatMap((d, i) => (i === 0 ? [made(d)] : [", ", made(d)]))}
        </p>
      )}
      <div className="cv-stages">
        {asText && words !== null && (
          <div className="cv-words">
            <textarea
              aria-label="The diagram as text"
              spellCheck={false}
              value={words}
              onChange={(e) => put(e.target.value, "text")}
            />
            {drawing.why && <pre role="alert">{drawing.why}</pre>}
          </div>
        )}
        {f.kind === "chart" ? (
          <ChartStage
            f={f}
            spec={spec}
            why={chart.why}
            tool={tool === "area" ? "select" : "zoom"}
            pins={pins}
            fit={fit}
            onPick={onPick}
            edit={chartEdit}
          />
        ) : (
          <Stage
            f={f}
            src={src}
            why={drawing.why || source.why}
            look={look}
            setLook={setLook}
            notes={notes}
            onSpot={add}
            zoomOn={root}
            edit={stageEdit}
            onFix={(why) =>
              p.onSend({
                text:
                  'The diagram "' +
                  f.title +
                  '" could not be drawn. Correct it and show it again under the same title.\n\n' +
                  why,
                images: [],
              })
            }
          />
        )}
        {other && <Beside f={other} look={look} setLook={setLook} />}
        {open && (
          <PartBox label={picked(open).label} at={open.at} onClose={goneOpen} onAsk={onAsk(open)}>
            {open.k === "chart" ? (
              spec && <ChartPartControls spec={spec} part={open.part} put={put} onDone={goneOpen} />
            ) : open.k === "drawn" ? (
              <MarkControls marks={marks} i={open.i} put={put} onDone={goneOpen} />
            ) : (
              flow && (
                <FlowPartControls
                  key={JSON.stringify(open.part)}
                  flow={flow}
                  part={open.part}
                  put={putFlow}
                  onNew={(id) => setOpen({ ...open, part: { k: "node", id } })}
                  onDone={goneOpen}
                />
              )
            )}
          </PartBox>
        )}
      </div>
      <AskNotes
        notes={notes.map((n) => ({
          id: n.id,
          label: n.pick?.label ?? "",
          placed: n.at !== null || n.pick !== undefined,
          text: n.text,
        }))}
        hint={hintFor(tool, f, hands, flow !== null)}
        failed={failed}
        busy={
          sending ||
          (f.kind === "chart" && !spec) ||
          (f.kind === "diagram" && (!src || (dirty && drawing.why !== "")))
        }
        whole
        onText={(id, text) => keep(notes.map((n) => (n.id === id ? { ...n, text } : n)))}
        onDrop={(id) => keep(notes.filter((n) => n.id !== id))}
        onAdd={() => add(null)}
        onAsk={(intent, ids) =>
          void send(
            intent,
            notes.filter((n) => ids.includes(n.id)),
          )
        }
      />
    </div>
  );
}

function hintFor(tool: Tool | null, f: FigureVersion, hands: boolean, flow: boolean): string {
  if (tool) return HINTS[tool];
  if (f.kind === "chart")
    return hands
      ? "Click a line, an axis or a title to change it or to ask about it. Drag the legend and what you drew to move them."
      : "Click a point or a slice to ask about it. Explain asks about the whole chart.";
  if (f.kind === "pdf" || f.kind === "page") return "Ask about it, or write what to change.";
  const spot =
    "Click the picture to ask about a spot or leave a note there. Drag to move it, scroll to zoom.";
  return flow
    ? "Click a box or an arrow to change it or to ask about it. Drag to move the picture, scroll to zoom."
    : spot;
}

function nameOfPart(
  part: FlowPart,
  flow: Flow | null,
  arrows: readonly { name: string }[] | undefined,
): string | null {
  if (part.k === "node") return `box:${part.id}`;
  if (!flow || !arrows) return null;
  const at = edgeAt(
    flow,
    arrows.map((a) => a.name),
  ).indexOf(part.i);
  return at < 0 ? null : `arrow:${arrows[at].name}`;
}

/** The middle of `at` as a place in the picture that is shown. */
function spotOf(root: Element | null, at: Sides): Spot | null {
  const r = root?.querySelector(".cv-stage > img")?.getBoundingClientRect();
  if (!r || r.width === 0) return null;
  const share = (v: number) => Math.min(1, Math.max(0, v));
  return {
    x: share(((at.left + at.right) / 2 - r.left) / r.width),
    y: share(((at.top + at.bottom) / 2 - r.top) / r.height),
  };
}

/** The figure to compare with. */
function Beside(p: { f: FigureVersion; look: Look; setLook: (fn: (l: Look) => Look) => void }) {
  const { f } = p;
  const chart = useSpec(f.kind === "chart" ? f.url : null, true);
  const diagram = useDrawn(f.kind === "diagram" ? f.url : null);
  if (f.kind === "chart") return <ChartStage f={f} spec={chart.spec} why={chart.why} tool="zoom" />;
  return (
    <Stage
      f={f}
      src={f.kind === "image" ? f.url : diagram.src}
      why={diagram.why}
      look={p.look}
      setLook={p.setLook}
      notes={[]}
      onSpot={null}
      zoomOn={null}
    />
  );
}

/** A chart in its box, or why it is not there. */
function ChartStage(p: {
  f: FigureVersion;
  spec: ChartSpec | null;
  why: string;
  tool: "zoom" | "select";
  pins?: readonly (Pin | null)[];
  fit?: number;
  onPick?: (picked: Picked) => void;
  edit?: ChartEdit;
}) {
  const { f, spec, why, ...rest } = p;
  return (
    <div className="cv-stage of-chart">
      {spec ? (
        <Chart title={f.title} spec={spec} {...rest} />
      ) : (
        <p role="status">{why || "Loading…"}</p>
      )}
    </div>
  );
}

const SIDE = 1600; // the longest side of the marked picture, in pixels

/** The picture of `f`, which is at `src`, with a numbered dot where each note stands, as the message carries it. */
async function marked(f: FigureVersion, src: string, notes: readonly FigureNote[]): Promise<Pic> {
  const img = new Image();
  img.src = src;
  await img.decode();
  const w = img.naturalWidth || 300;
  const h = img.naturalHeight || 150;
  const k =
    f.kind === "diagram" || /\.svg(&|$)/i.test(f.url)
      ? SIDE / Math.max(w, h)
      : Math.min(1, SIDE / Math.max(w, h));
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
  return { mediaType: "image/jpeg", data: url.slice(url.indexOf(",") + 1), name: f.title };
}

/** The chart of `f` as a picture with the notes' numbers on it, as the message carries it. */
async function drawn(
  f: FigureVersion,
  spec: ChartSpec,
  notes: readonly FigureNote[],
): Promise<Pic> {
  const url = await pictureOf(
    spec,
    "jpeg",
    notes.map((n) => n.pick?.pin ?? null),
  );
  return { mediaType: "image/jpeg", data: url.slice(url.indexOf(",") + 1), name: f.title };
}
