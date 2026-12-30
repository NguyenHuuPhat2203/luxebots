import type { FigureMark } from "../../src/core/wire.ts";
import type { Size } from "./canvas_view.ts";
import {
  fontOf,
  lineOf,
  pathOf,
  TEXT_HALO_RATIO,
  TEXT_LINE_HEIGHT,
  type TextMark,
} from "./picture_marks.ts";

const DEFAULT_IMAGE_SIZE: Size = { width: 300, height: 150 };
const UNSIZED_LONG_SIDE_PX = 2000;
const PAPER_COLOUR = "#fff";
const JPEG_QUALITY = 0.92;

export const naturalSizeOf = (image: HTMLImageElement): Size => ({
  width: image.naturalWidth || DEFAULT_IMAGE_SIZE.width,
  height: image.naturalHeight || DEFAULT_IMAGE_SIZE.height,
});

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
