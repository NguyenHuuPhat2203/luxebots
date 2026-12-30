import type { FigureVersion } from "../../src/core/wire.ts";
import type { FigureNote } from "./canvas_view.ts";
import type { ChartSpec } from "./chart.ts";
import type { Pic } from "./composer.ts";
import { pictureOf } from "./plotly.ts";

const MAX_PICTURE_SIDE_PX = 1600;
const FALLBACK_SIZE = { width: 300, height: 150 };
const JPEG_QUALITY = 0.92;
const PIN_RADIUS_SHARE = 70;
const PIN_MIN_RADIUS_PX = 11;
const PIN_FONT_SHARE = 1.2;
const PIN_STROKE_DIVISOR = 6;
const PIN_FILL = "#ffcb47";
const PIN_INK = "#2a1e00";

const base64Of = (dataUrl: string): string => dataUrl.slice(dataUrl.indexOf(",") + 1);

async function decodedImage(src: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = src;
  await image.decode();
  return image;
}

function scaleFor(figure: FigureVersion, width: number, height: number): number {
  const fill = MAX_PICTURE_SIDE_PX / Math.max(width, height);
  const isVector = figure.kind === "diagram" || /\.svg(&|$)/i.test(figure.url);
  return isVector ? fill : Math.min(1, fill);
}

function drawPins(
  context: CanvasRenderingContext2D,
  size: { width: number; height: number },
  notes: readonly FigureNote[],
): void {
  const radius = Math.max(PIN_MIN_RADIUS_PX, Math.max(size.width, size.height) / PIN_RADIUS_SHARE);
  context.font = `700 ${radius * PIN_FONT_SHARE}px sans-serif`;
  context.textAlign = "center";
  context.textBaseline = "middle";
  notes.forEach((note, index) => {
    if (!note.at) return;
    const x = note.at.x * size.width;
    const y = note.at.y * size.height;
    context.beginPath();
    context.arc(x, y, radius, 0, 2 * Math.PI);
    context.fillStyle = PIN_FILL;
    context.fill();
    context.lineWidth = radius / PIN_STROKE_DIVISOR;
    context.strokeStyle = PIN_INK;
    context.stroke();
    context.fillStyle = PIN_INK;
    context.fillText(String(index + 1), x, y);
  });
}

type MarkedPictureRequest = {
  figure: FigureVersion;
  src: string;
  notes: readonly FigureNote[];
};

export async function markedPicture({ figure, src, notes }: MarkedPictureRequest): Promise<Pic> {
  const image = await decodedImage(src);
  const width = image.naturalWidth || FALLBACK_SIZE.width;
  const height = image.naturalHeight || FALLBACK_SIZE.height;
  const scale = scaleFor(figure, width, height);
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(width * scale);
  canvas.height = Math.round(height * scale);
  const context = canvas.getContext("2d");
  if (!context) throw new Error("no canvas");
  context.fillStyle = "#fff";
  context.fillRect(0, 0, canvas.width, canvas.height);
  context.drawImage(image, 0, 0, canvas.width, canvas.height);
  drawPins(context, canvas, notes);
  const url = canvas.toDataURL("image/jpeg", JPEG_QUALITY);
  return { mediaType: "image/jpeg", data: base64Of(url), name: figure.title };
}

type ChartPictureRequest = {
  figure: FigureVersion;
  spec: ChartSpec;
  notes: readonly FigureNote[];
};

export async function chartPicture({ figure, spec, notes }: ChartPictureRequest): Promise<Pic> {
  const url = await pictureOf(
    spec,
    "jpeg",
    notes.map((note) => note.pick?.pin ?? null),
  );
  return { mediaType: "image/jpeg", data: base64Of(url), name: figure.title };
}
