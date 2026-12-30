import { projectUrl } from "./api.ts";
import type { ChannelMessage, FigureVersion } from "../../src/core/wire.ts";
import { askText, type Intent, type MarkedSpot } from "./ask_text.ts";
import type { Picked } from "./chart.ts";

export type Stack = { key: string; versions: FigureVersion[]; last: FigureVersion };

export function stacks(figures: readonly FigureVersion[], chat: string | null): Stack[] {
  const byKey: Map<string, Stack> = new Map<string, Stack>();
  for (const figure of figures) {
    if (chat !== null && (figure.chat ?? chat) !== chat) continue;
    const key: string = `${figure.chat ?? ""}|${figure.figureKey}`;
    const stack: Stack | undefined = byKey.get(key);
    if (stack) stack.versions.unshift(figure);
    else byKey.set(key, { key, versions: [figure], last: figure });
  }
  return [...byKey.values()];
}

export const touchesCanvas = (message: ChannelMessage): boolean =>
  (message.type === "turn" && !message.running) ||
  message.type === "state" ||
  (message.type === "trace" &&
    message.kind === "tool_result" &&
    (message.tool === "show_figure" || message.tool === "browser_shot"));

export function shownBy(answer: string): string | null {
  const name: string | undefined = /\(([0-9a-f]+\.[a-z]+)\)$/.exec(answer.trim())?.[1];
  return name ? projectUrl(`/api/canvas/${name}`) : null;
}

export type Size = { width: number; height: number };
export type Spot = { x: number; y: number };
export type Look = { zoom: number; center: Spot };

export const WHOLE: Look = { zoom: 1, center: { x: 0.5, y: 0.5 } };
const MAX_ZOOM: number = 40;
const FIT_SHARE_OF_BOX: number = 0.94;
const clamp = (value: number, lowest: number, highest: number): number =>
  Math.min(highest, Math.max(lowest, value));

export const scaleOf = (picture: Size, box: Size, zoom: number): number =>
  Math.min(
    (box.width * FIT_SHARE_OF_BOX) / picture.width,
    (box.height * FIT_SHARE_OF_BOX) / picture.height,
  ) * zoom;

export function toBox(spot: Spot, look: Look, picture: Size, box: Size): { x: number; y: number } {
  const scale: number = scaleOf(picture, box, look.zoom);
  return {
    x: box.width / 2 + (spot.x - look.center.x) * picture.width * scale,
    y: box.height / 2 + (spot.y - look.center.y) * picture.height * scale,
  };
}

export function toSpot(
  pixel: { x: number; y: number },
  look: Look,
  picture: Size,
  box: Size,
): Spot | null {
  const scale: number = scaleOf(picture, box, look.zoom);
  const x: number = look.center.x + (pixel.x - box.width / 2) / (picture.width * scale);
  const y: number = look.center.y + (pixel.y - box.height / 2) / (picture.height * scale);
  return x >= 0 && x <= 1 && y >= 0 && y <= 1 ? { x, y } : null;
}

export function panned(look: Look, drag: { x: number; y: number }, picture: Size, box: Size): Look {
  const scale: number = scaleOf(picture, box, look.zoom);
  return {
    zoom: look.zoom,
    center: {
      x: clamp(look.center.x - drag.x / (picture.width * scale), 0, 1),
      y: clamp(look.center.y - drag.y / (picture.height * scale), 0, 1),
    },
  };
}

export function zoomed(
  look: Look,
  factor: number,
  picture: Size,
  box: Size,
  pixel: { x: number; y: number } = { x: box.width / 2, y: box.height / 2 },
): Look {
  const zoom: number = clamp(look.zoom * factor, 1, MAX_ZOOM);
  const scale: number = scaleOf(picture, box, look.zoom);
  const shiftShare: number = 1 - look.zoom / zoom;
  return {
    zoom,
    center: {
      x: clamp(
        look.center.x + ((pixel.x - box.width / 2) / (picture.width * scale)) * shiftShare,
        0,
        1,
      ),
      y: clamp(
        look.center.y + ((pixel.y - box.height / 2) / (picture.height * scale)) * shiftShare,
        0,
        1,
      ),
    },
  };
}

export type FigureNote = { id: string; spot: Spot | null; pick?: Picked; text: string };

const percent = (share: number): string => `${Math.round(share * 100)}%`;

function whereOf(note: FigureNote): string {
  if (note.pick) return note.pick.words;
  if (!note.spot) return "";
  return `${percent(note.spot.x)} from the left, ${percent(note.spot.y)} from the top`;
}

function subjectOf(figure: FigureVersion, version: number | null): string {
  if (version === null) return `the ${figure.kind === "pdf" ? "PDF" : "picture"} ${figure.file}`;
  return `the figure ${figure.file ?? `"${figure.title}"`}, version ${version}`;
}

function originOf(figure: FigureVersion): string {
  const made: string = [
    figure.script && `by ${figure.script}`,
    figure.data.length > 0 && `from ${figure.data.join(", ")}`,
  ]
    .filter(Boolean)
    .join(" ");
  return [
    made && `The figure was made ${made}.`,
    figure.hand !== null && "I changed this version by hand: keep my changes.",
  ]
    .filter(Boolean)
    .join("\n\n");
}

export function notesText(
  figure: FigureVersion,
  version: number | null,
  notes: readonly FigureNote[],
  intent: Intent = "change",
): string {
  const marks: MarkedSpot[] = notes.map(
    (note: FigureNote): MarkedSpot => ({ where: whereOf(note), text: note.text }),
  );
  return askText(intent, subjectOf(figure, version), marks, originOf(figure));
}
