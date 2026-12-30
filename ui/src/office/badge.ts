import { context2d } from "./canvas.ts";
import type { Icon } from "./director.ts";

type IconStyle = { readonly file: string; readonly colorVariable: string };

const ICON_STYLE: Record<Icon, IconStyle> = {
  wait: { file: "hand", colorVariable: "--accent-ink" },
  error: { file: "x", colorVariable: "--danger" },
  think: { file: "ellipsis", colorVariable: "--muted" },
  done: { file: "check", colorVariable: "--success" },
};
const FALLBACK_INK = "#c9a45a";
const FALLBACK_SURFACE = "#14151a";
const GLYPH_INSET_SHARE = 0.22;
const GLYPH_SIZE_SHARE = 0.56;
const iconSvgCache = new Map<string, Promise<string>>();

function iconSvg(file: string): Promise<string> {
  let svg = iconSvgCache.get(file);
  if (!svg) {
    svg = fetch(`/assets/icons/${file}.svg`).then((response) => response.text());
    iconSvgCache.set(file, svg);
  }
  return svg;
}

function cssVariable(name: string): string {
  return getComputedStyle(document.documentElement).getPropertyValue(name).trim();
}

export async function drawIcon(canvas: HTMLCanvasElement, icon: Icon): Promise<void> {
  const { file, colorVariable } = ICON_STYLE[icon];
  const ink = cssVariable(colorVariable) || FALLBACK_INK;
  const image = new Image();
  const source = (await iconSvg(file)).replace(/currentColor/g, ink);
  image.src = `data:image/svg+xml;charset=utf-8,${encodeURIComponent(source)}`;
  await image.decode();
  const size = canvas.width;
  const context = context2d(canvas);
  context.clearRect(0, 0, size, size);
  context.fillStyle = cssVariable("--surface") || FALLBACK_SURFACE;
  context.strokeStyle = ink;
  context.lineWidth = size / 20;
  context.beginPath();
  context.arc(size / 2, size / 2, size / 2 - size / 16, 0, Math.PI * 2);
  context.fill();
  context.stroke();
  const inset = size * GLYPH_INSET_SHARE;
  context.drawImage(image, inset, inset, size * GLYPH_SIZE_SHARE, size * GLYPH_SIZE_SHARE);
}
