export type Canvas2D = CanvasRenderingContext2D;

export const LABEL_FONT_FAMILY = "'Be Vietnam Pro', system-ui, sans-serif";
export const INK = "#27323f";

export type RoundRect = {
  readonly left: number;
  readonly top: number;
  readonly width: number;
  readonly height: number;
  readonly radius: number;
};

export type PlaceLabel = (box: {
  readonly left: number;
  readonly bottom: number;
  readonly width: number;
  readonly height: number;
}) => number;

export type Pill = {
  readonly centerX: number;
  readonly bottom: number;
  readonly text: string;
  readonly fontPx: number;
  readonly ink: string;
  readonly dotColor?: string;
};

export type SpeechBubble = {
  readonly tipX: number;
  readonly tipY: number;
  readonly text: string;
};

const PILL_PADDING_PX = 7;
const PILL_DOT_SPACE_PX = 11;
const PILL_GAP_PX = 3;
const BUBBLE_PADDING_PX = 22;
const BUBBLE_HEIGHT_PX = 27;
const BUBBLE_TAIL_PX = 6;

export function createCanvas(width: number, height: number): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

export function context2d(canvas: HTMLCanvasElement): Canvas2D {
  const context = canvas.getContext("2d");
  if (!context) throw new Error("no 2d context for this canvas");
  return context;
}

export function truncate(text: string, maxLength: number): string {
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

export function fillRoundRect(
  context: Canvas2D,
  { left, top, width, height, radius }: RoundRect,
  fill: string,
): void {
  context.fillStyle = fill;
  context.beginPath();
  context.roundRect(left, top, width, height, radius);
  context.fill();
}

export function drawPill(context: Canvas2D, placeLabel: PlaceLabel, pill: Pill): number {
  const { centerX, text, fontPx, ink, dotColor } = pill;
  context.font = `500 ${fontPx}px ${LABEL_FONT_FAMILY}`;
  const dotSpace = dotColor ? PILL_DOT_SPACE_PX : 0;
  const width = context.measureText(text).width + PILL_PADDING_PX * 2 + dotSpace;
  const height = fontPx + PILL_PADDING_PX;
  const left = centerX - width / 2;
  const bottom = placeLabel({ left, bottom: pill.bottom, width, height });
  const middle = bottom - height / 2;
  context.shadowColor = "rgba(30,50,70,.22)";
  context.shadowBlur = 5;
  context.shadowOffsetY = 1;
  const plate = { left, top: bottom - height, width, height, radius: height / 2 };
  fillRoundRect(context, plate, "rgba(255,255,255,.94)");
  context.shadowColor = "transparent";
  if (dotColor) {
    context.fillStyle = dotColor;
    context.beginPath();
    context.arc(left + PILL_PADDING_PX + 3, middle, 3.5, 0, Math.PI * 2);
    context.fill();
  }
  context.fillStyle = ink;
  context.textAlign = "left";
  context.textBaseline = "middle";
  context.fillText(text, left + PILL_PADDING_PX + dotSpace, middle + 0.5);
  return bottom - height - PILL_GAP_PX;
}

export function drawSpeechBubble(
  context: Canvas2D,
  placeLabel: PlaceLabel,
  { tipX, tipY, text }: SpeechBubble,
): void {
  context.font = `500 12px ${LABEL_FONT_FAMILY}`;
  const width = context.measureText(text).width + BUBBLE_PADDING_PX;
  const height = BUBBLE_HEIGHT_PX + BUBBLE_TAIL_PX;
  const left = tipX - width / 2;
  const bottom = placeLabel({ left, bottom: tipY, width, height });
  context.shadowColor = "rgba(30,50,70,.25)";
  context.shadowBlur = 8;
  context.shadowOffsetY = 2;
  const plate = { left, top: bottom - height, width, height: BUBBLE_HEIGHT_PX, radius: 11 };
  fillRoundRect(context, plate, "#fff");
  context.shadowColor = "transparent";
  context.beginPath();
  context.moveTo(tipX - BUBBLE_TAIL_PX, bottom - 7);
  context.lineTo(tipX + BUBBLE_TAIL_PX, bottom - 7);
  context.lineTo(tipX, bottom);
  context.fill();
  context.fillStyle = INK;
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.fillText(text, tipX, bottom - 19);
}
