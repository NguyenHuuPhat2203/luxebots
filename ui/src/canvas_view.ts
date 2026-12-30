// What the Canvas pane shows and how a figure is zoomed: pure, no React and no DOM, so node checks it (tests/ui/canvas_view.test.ts).
import type { ChannelMessage, FigureVersion } from "../../src/core/wire.ts";
import { askText, type Intent } from "./ask_text.ts";
import type { Picked } from "./chart.ts";

/** The versions of one figure, the oldest first. */
export type Stack = { key: string; versions: FigureVersion[]; last: FigureVersion };

/** The figures (newest first, as the server lists them) as stacks, the one that changed last first. `chat` null: every
 *  chat's; a figure of no chat (its feature has none) is shown in each. */
export function stacks(figures: readonly FigureVersion[], chat: string | null): Stack[] {
  const out = new Map<string, Stack>();
  for (const f of figures) {
    if (chat !== null && (f.chat ?? chat) !== chat) continue;
    const key = `${f.chat ?? ""}|${f.of}`;
    const s = out.get(key);
    if (s) s.versions.unshift(f);
    else out.set(key, { key, versions: [f], last: f });
  }
  return [...out.values()];
}

/** Whether `m` may have put a figure on the Canvas: a turn ended (its pictures are taken then), a feature moved on, or a tool
 *  showed one or took a screenshot. */
export const touchesCanvas = (m: ChannelMessage): boolean =>
  (m.type === "turn" && !m.running) ||
  m.type === "state" ||
  (m.type === "trace" &&
    m.kind === "tool_result" &&
    (m.tool === "show_figure" || m.tool === "browser_shot"));

/** The address of the figure a `show_figure` call answered with, or null: it was refused, or its answer is of another build. */
export function shownBy(answer: string): string | null {
  const name = /\(([0-9a-f]+\.[a-z]+)\)$/.exec(answer.trim())?.[1];
  return name ? `/api/canvas/${name}` : null;
}

export type Size = { w: number; h: number };
/** A point of a picture, as shares of its width and height, so it stands at the same place at every zoom and in every size. */
export type Spot = { x: number; y: number };
/** What of a picture is seen: `zoom` over the size that fits its box, and the point in the middle of the box. Two pictures
 *  with one view show the same part, whatever their sizes. */
export type Look = { zoom: number; at: Spot };

export const WHOLE: Look = { zoom: 1, at: { x: 0.5, y: 0.5 } };
const MAX_ZOOM = 40;
const clamp = (n: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, n));

/** Screen pixels per pixel of the picture: `zoom` 1 is the whole picture inside the box, with a margin. */
export const scaleOf = (pic: Size, box: Size, zoom: number) =>
  Math.min((box.w * 0.94) / pic.w, (box.h * 0.94) / pic.h) * zoom;

/** Where the point `s` of the picture is in the box, in pixels. */
export function toBox(s: Spot, look: Look, pic: Size, box: Size): { x: number; y: number } {
  const k = scaleOf(pic, box, look.zoom);
  return {
    x: box.w / 2 + (s.x - look.at.x) * pic.w * k,
    y: box.h / 2 + (s.y - look.at.y) * pic.h * k,
  };
}

/** The point of the picture under the pixel `p` of the box; null: beside the picture. */
export function toSpot(p: { x: number; y: number }, look: Look, pic: Size, box: Size): Spot | null {
  const k = scaleOf(pic, box, look.zoom);
  const x = look.at.x + (p.x - box.w / 2) / (pic.w * k);
  const y = look.at.y + (p.y - box.h / 2) / (pic.h * k);
  return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? { x, y } : null;
}

/** `look` moved so the picture follows a drag of `d` pixels; its middle never leaves the picture. */
export function panned(look: Look, d: { x: number; y: number }, pic: Size, box: Size): Look {
  const k = scaleOf(pic, box, look.zoom);
  return {
    zoom: look.zoom,
    at: {
      x: clamp(look.at.x - d.x / (pic.w * k), 0, 1),
      y: clamp(look.at.y - d.y / (pic.h * k), 0, 1),
    },
  };
}

/** `look` zoomed by `by`, the point of the picture under the pixel `p` staying there (none: the middle). */
export function zoomed(
  look: Look,
  by: number,
  pic: Size,
  box: Size,
  p = { x: box.w / 2, y: box.h / 2 },
): Look {
  const zoom = clamp(look.zoom * by, 1, MAX_ZOOM);
  const k = scaleOf(pic, box, look.zoom);
  const part = 1 - look.zoom / zoom; // how far the middle moves towards the point
  return {
    zoom,
    at: {
      x: clamp(look.at.x + ((p.x - box.w / 2) / (pic.w * k)) * part, 0, 1),
      y: clamp(look.at.y + ((p.y - box.h / 2) / (pic.h * k)) * part, 0, 1),
    },
  };
}

/** What the human wrote on a figure: at a point of the picture, on what they picked in a chart, or (neither) about the whole of it. */
export type FigureNote = { id: string; at: Spot | null; pick?: Picked; text: string };

const percent = (n: number) => `${Math.round(n * 100)}%`;

/** What the notes on `f` ask, as a message to its agent, with what the figure was made from; the marked picture goes with it,
 *  a number where each note stands. `version` null: a picture or a PDF of the project, opened as a file. */
export function notesText(
  f: FigureVersion,
  version: number | null,
  notes: readonly FigureNote[],
  intent: Intent = "change",
): string {
  const marks = notes.map((n) => ({
    where:
      n.pick?.words ??
      (n.at ? `${percent(n.at.x)} from the left, ${percent(n.at.y)} from the top` : ""),
    text: n.text,
  }));
  const made = [f.script && `by ${f.script}`, f.data.length > 0 && `from ${f.data.join(", ")}`]
    .filter(Boolean)
    .join(" ");
  return askText(
    intent,
    version === null
      ? `the ${f.kind === "pdf" ? "PDF" : "picture"} ${f.file}`
      : `the figure ${f.file ?? `"${f.title}"`}, version ${version}`,
    marks,
    [
      made && `The figure was made ${made}.`,
      // what it was is told by show_figure, when the agent draws over it
      f.hand !== null && "I changed this version by hand: keep my changes.",
    ]
      .filter(Boolean)
      .join("\n\n"),
  );
}
